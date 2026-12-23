import {
  ALL_FORMATS, CanvasSource, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource, VideoSampleSink,
  type StreamTargetChunk, type VideoSample
} from 'mediabunny'
import { makeTimelineMap } from '../shared/audio/silence'
import type { EngineBridge, RenderRequest } from '../shared/engineApi'
import { browserKit } from '../shared/render/browserKit'
import { loadBackdrop } from '../shared/render/backdropImage'
import { loadCaptionFont } from '../shared/render/captionFont'
import { drawScene, type Picture } from '../shared/render/scene'
import { planScene, sceneAt, videoBitrate } from '../shared/render/scenePlan'

export const CANCELLED = 'Export cancelled'
const PROGRESS_MS = 400
/** width of the picture that shows how the export is coming along */
const PEEK_WIDTH = 640
let cancelled = false

export async function cancelRender(): Promise<void> {
  cancelled = true
}

interface Track {
  width: number
  height: number
  frames: AsyncGenerator<VideoSample | null>
  dispose(): void
}

async function openTrack(url: string, times: Iterable<number>): Promise<Track> {
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) })
  const track = await input.getPrimaryVideoTrack()
  if (!track) {
    input.dispose()
    throw new Error('the recorded video contains no picture')
  }
  return {
    width: await track.getDisplayWidth(),
    height: await track.getDisplayHeight(),
    frames: new VideoSampleSink(track).samplesAtTimestamps(times),
    dispose: () => input.dispose()
  }
}

/**
 * Draw and encode the picture of a finished video. Decoding, drawing and
 * encoding all stay inside Chromium and therefore on the graphics card where
 * there is one; no uncompressed frame ever leaves this process. The main
 * process adds the sound afterwards.
 */
export async function render(bridge: EngineBridge, req: RenderRequest): Promise<{ frames: number }> {
  cancelled = false
  await loadCaptionFont()
  const { meta, media, out, fps } = req
  const duration = meta.manifest.durationSec
  const timeline = req.cuts.length > 0 ? makeTimelineMap(req.cuts, duration) : null
  const total = Math.max(1, Math.round((timeline?.durationNew ?? duration) * fps))
  const sourceTime = (j: number): number => (timeline ? timeline.toOld(j / fps) : j / fps)
  function* times(offset: number): Generator<number> {
    // aim at the middle of the frame, so rounding cannot select the one before
    for (let j = 0; j < total; j++) yield Math.max(0, sourceTime(j) - offset + 0.25 / fps)
  }

  const showWebcam = media.webcam !== null && (meta.project.webcamBubble?.enabled ?? true)
  const opened: Track[] = []
  let output: Output | null = null
  try {
    const screen = await openTrack(media.video, times(0))
    opened.push(screen)
    const webcam = showWebcam ? await openTrack(media.webcam!, times(meta.manifest.webcamOffsetSec ?? 0)) : null
    if (webcam) opened.push(webcam)

    const plan = planScene(meta, { out, aspect: req.aspect, webcam })
    const canvas = new OffscreenCanvas(out.width, out.height)
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('canvas is not available')
    const kit = browserKit()

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(
        new WritableStream<StreamTargetChunk>({ write: (c) => bridge.write({ position: c.position }, c.data) }),
        { chunked: true, chunkSize: 4 * 1024 * 1024 }
      )
    })
    const encoder = new CanvasSource(canvas, {
      codec: 'avc',
      bitrate: videoBitrate(out.width, out.height, fps),
      keyFrameInterval: 2,
      hardwareAcceleration: req.software ? 'prefer-software' : 'no-preference'
    })
    output.addVideoTrack(encoder, { frameRate: fps })
    await output.start()

    // Keeps the current picture in a canvas. Converting a video frame's colors is
    // the slowest step without a graphics card, so it happens once per recorded
    // frame, however often that frame is drawn. It also holds on to the last
    // picture, for when a track ends before the recording.
    const follow = (track: Track) => {
      const still = new OffscreenCanvas(track.width, track.height)
      const stillCtx = still.getContext('2d', { alpha: false })
      if (!stillCtx) throw new Error('canvas is not available')
      let shown: number | null = null
      const picture: Picture = {
        width: track.width,
        height: track.height,
        draw: (c, ...rect) => c.drawImage(still, ...rect)
      }
      return {
        picture,
        async next(): Promise<void> {
          const { value } = await track.frames.next()
          if (!value) return
          if (value.timestamp !== shown) value.draw(stillCtx, 0, 0, track.width, track.height)
          shown = value.timestamp
          value.close()
        },
        ready: () => shown !== null
      }
    }
    const screenFrames = follow(screen)
    const webcamFrames = webcam ? follow(webcam) : null
    const { folder } = media
    const image = meta.project.background.image
    const backdrop = image && meta.project.background.backdrop === 'image' ? await loadBackdrop(folder, image) : null
    const peek = new OffscreenCanvas(PEEK_WIDTH, Math.max(2, Math.round((PEEK_WIDTH * out.height) / out.width)))
    const peekCtx = peek.getContext('2d', { alpha: false })
    let peeking = false
    const report = (done: number): void => {
      bridge.progress(done, total)
      if (peeking || !peekCtx) return
      peeking = true
      peekCtx.drawImage(canvas, 0, 0, peek.width, peek.height)
      // made on the side: the export never waits for it
      void peek
        .convertToBlob({ type: 'image/jpeg', quality: 0.75 })
        .then(async (b) => bridge.progress(done, total, new Uint8Array(await b.arrayBuffer())))
        .catch(() => undefined)
        .finally(() => (peeking = false))
    }
    let reported = -Infinity
    for (let j = 0; j < total; j++) {
      if (cancelled) throw new Error(CANCELLED)
      await Promise.all([screenFrames.next(), webcamFrames?.next()])
      const face = webcamFrames?.ready() ? webcamFrames.picture : null
      drawScene(ctx, kit, sceneAt(plan, sourceTime(j), screenFrames.picture, face, backdrop))
      await encoder.add(j / fps, 1 / fps) // waits when the encoder falls behind
      const now = performance.now()
      if (now - reported > PROGRESS_MS || j === total - 1) {
        reported = now
        report(j + 1)
      }
    }
    await output.finalize()
    return { frames: total }
  } catch (e) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => undefined)
    throw e
  } finally {
    for (const t of opened) {
      await t.frames.return(undefined).catch(() => undefined)
      t.dispose()
    }
  }
}
