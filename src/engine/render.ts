import { cameraStart } from '../shared/recording/types'
import {
  EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource,
  VideoSampleSink, type InputVideoTrack, type StreamTargetChunk, type VideoSample
} from 'mediabunny'
import { makeTimelineMap } from '../shared/audio/silence'
import { INPUT_FORMATS } from './formats'
import type { EngineBridge, RenderRequest } from '../shared/engineApi'
import { browserKit } from '../shared/render/browserKit'
import { loadBackdrop } from '../shared/render/backdropImage'
import { loadCaptionFont } from '../shared/render/captionFont'
import { composeScene, drawScene, type Picture, type SceneFrame, type SceneKit } from '../shared/render/scene'
import { planScene, sceneAt } from '../shared/render/scenePlan'
import { openOverlays, type OpenOverlays, type OverlayReader } from './overlays'
import { KEY_SEC, MOST_IN_A_ROW, planSegments, shareOut } from '../shared/render/segments'
import { closeEncoders, takeEncoders, type LaneEncoder } from './encoders'
import { looksSame } from '../shared/render/unchanged'

export const CANCELLED = 'Export cancelled'
const PROGRESS_MS = 400
/** the picture is seldom: taking one makes the graphics card stop everything else */
const PEEK_MS = 1200
/** width of the picture that shows how the export is coming along */
const PEEK_WIDTH = 640
/** frames an encoder may have waiting; more only costs memory */
const QUEUE = 4
/** a picture that does not change is repeated after this time */
const LONGEST_SEC = 0.5
let cancelled = false

export async function cancelRender(): Promise<void> {
  cancelled = true
}

export interface Source {
  track: InputVideoTrack
  width: number
  height: number
  /** decode on the graphics card; Chromium would decode small videos on the processor, and then has to move every picture over */
  hardware: boolean
  dispose(): void
}

export async function openSource(url: string, software: boolean): Promise<Source> {
  const memGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  // UrlSource defaults to a 64 MiB cache per video track; local zoomies-media:// files only need 4-8 MiB
  const maxCacheSize = memGb !== undefined && memGb <= 4 ? 4 * 1024 * 1024 : 8 * 1024 * 1024
  const input = new Input({
    formats: INPUT_FORMATS,
    source: new UrlSource(url, { maxCacheSize, parallelism: 1, requestInit: { cache: 'no-store' } })
  })
  const track = await input.getPrimaryVideoTrack()
  if (!track) {
    input.dispose()
    throw new Error('the recorded video contains no picture')
  }
  const config = await track.getDecoderConfig()
  const hardware = !software && config !== null &&
    ((await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-hardware' }).catch(() => null))?.supported ?? false)
  return { track, width: await track.getDisplayWidth(), height: await track.getDisplayHeight(), hardware, dispose: () => input.dispose() }
}

/** Where the recording has complete pictures, which is where decoding can start. */
async function keyTimes(track: InputVideoTrack): Promise<number[]> {
  const sink = new EncodedPacketSink(track)
  const times: number[] = []
  for (let p = await sink.getFirstPacket({ metadataOnly: true }); p; p = await sink.getNextKeyPacket(p, { metadataOnly: true })) times.push(p.timestamp)
  return times
}

/**
 * The picture of a track at one moment after another. Holds on to the last one,
 * for when a track ends before the recording. Using a video frame means
 * converting its colors every time, so one that is needed again is kept as a
 * canvas; the camera always is, because its rounded shape is drawn faster from one.
 */
export function follow(source: Source, times: Iterable<number>, keepAll = false, keyPrefix = 's') {
  const frames = new VideoSampleSink(source.track, source.hardware ? { hardwareAcceleration: 'prefer-hardware' } : {}).samplesAtTimestamps(times)
  let shown: VideoSample | null = null
  let still: { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D; of: number | null } | null = null
  /** moment of the picture that was drawn last */
  let drawn: number | null = null
  let lastTex: { sample: VideoSample; tex: NonNullable<ReturnType<NonNullable<Picture['texture']>>> } | null = null
  const kept = (): OffscreenCanvas | null => {
    if (!shown) return null
    if (!still) {
      const canvas = new OffscreenCanvas(source.width, source.height)
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) throw new Error('canvas is not available')
      still = { canvas, ctx, of: null }
    }
    if (still.of !== shown.timestamp) {
      shown.draw(still.ctx, 0, 0, source.width, source.height)
      still.of = shown.timestamp
    }
    return still.canvas
  }
  const picture: Picture = {
    width: source.width,
    height: source.height,
    ...(keepAll ? { image: kept } : {}),
    texture: () => {
      if (!shown) return null
      if (lastTex && lastTex.sample === shown) return lastTex.tex
      const sample = shown
      const tex = {
        width: source.width, height: source.height, key: `${keyPrefix}:${sample.timestamp}`,
        send: (take: (image: TexImageSource) => void) => {
          const frame = sample.toVideoFrame()
          take(frame)
          frame.close()
        }
      }
      lastTex = { sample, tex }
      return tex
    },
    draw: (c, ...rect) => {
      if (!shown) return
      if (keepAll || drawn === shown.timestamp) c.drawImage(kept()!, ...rect)
      else shown.draw(c, ...rect)
      drawn = shown.timestamp
    }
  }
  return {
    picture,
    async next(): Promise<void> {
      const { value } = await frames.next()
      if (!value) return
      // VFR screen and 30fps webcam in 60fps export yield duplicate samples for unchanged frames:
      // keep the active sample and texture closure instead of churning GPU/JS objects.
      if (shown && value.timestamp === shown.timestamp) {
        value.close()
        return
      }
      shown?.close()
      shown = value
    },
    ready: () => shown !== null,
    /** which recorded picture this is */
    timestamp: () => shown?.timestamp ?? null,
    async close(): Promise<void> {
      shown?.close()
      shown = null
      if (still) {
        still.canvas.width = 0
        still.canvas.height = 0
        still = null
      }
      await frames.return(undefined).catch(() => undefined)
    }
  }
}

/**
 * Draw and encode the picture of a finished video. Decoding, drawing and
 * encoding all stay inside Chromium and therefore on the graphics card where
 * there is one; no uncompressed frame ever leaves this process. The main
 * process adds the sound afterwards.
 *
 * One encoder in Chromium uses only a small part of what a graphics card can
 * do. So the video is split into parts of a few seconds, several "lanes" make
 * them side by side, and the parts are written in their order.
 *
 * A picture that looks like the one before is not drawn or encoded again: the
 * earlier one is simply shown for longer. Editing programs that count pictures
 * instead of reading their times lose the sound that way, so for them (`steady`)
 * it is written again, still without drawing it.
 */
export async function render(bridge: EngineBridge, req: RenderRequest): Promise<{ frames: number }> {
  cancelled = false
  await loadCaptionFont()
  const { meta, media, out, fps } = req
  const duration = meta.manifest.durationSec
  const timeline = req.cuts.length + req.speeds.length > 0 ? makeTimelineMap(req.cuts, duration, req.speeds) : null
  const total = Math.max(1, Math.round((timeline?.durationNew ?? duration) * fps))
  const sourceTime = (j: number): number => (timeline ? timeline.toOld(j / fps) : j / fps)
  // aim at the middle of the frame, so rounding cannot select the one before
  const aim = (j: number): number => sourceTime(j) + 0.25 / fps

  const showWebcam = media.webcam !== null && (meta.project.webcamBubble?.enabled ?? true)
  const opened: Source[] = []
  let encoders: LaneEncoder[] = []
  let output: Output | null = null
  let kit: SceneKit | null = null
  let onTop: OpenOverlays | null = null
  /** the first thing that went wrong stops every lane */
  let failed: Error | null = null
  const check = (): void => {
    if (cancelled) throw new Error(CANCELLED)
    if (failed) throw failed
  }
  let peek: OffscreenCanvas | null = null
  try {
    const { folder } = media
    const image = meta.project.background.image
    const screenPromise = openSource(media.video, req.software).then((s) => {
      opened.push(s)
      return s
    })
    const webcamPromise = showWebcam
      ? openSource(media.webcam!, req.software).then((w) => {
          opened.push(w)
          return w
        })
      : Promise.resolve(null)
    const encodersPromise = takeEncoders({ ...out, fps, software: req.software }).then((e) => {
      encoders = e
      return e
    })
    const backdropPromise = image && meta.project.background.backdrop === 'image' ? loadBackdrop(folder, image) : Promise.resolve(null)
    const keysPromise = screenPromise.then((s) => keyTimes(s.track))
    const [screen, webcam, keys, , backdrop] = await Promise.all([screenPromise, webcamPromise, keysPromise, encodersPromise, backdropPromise])
    const segments = planSegments(total, fps, keys, aim)
    check()
    const lanes = Math.min(segments.length, encoders.length)

    const plan = planScene(meta, { out, aspect: req.aspect, webcam, timeline })
    onTop = await openOverlays(plan, folder, req.software)
    const memGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    const lowMem = memGb !== undefined && memGb <= 4
    const queueLimit = lowMem ? 2 : QUEUE
    kit = browserKit(req.software, { poolSlots: Math.max(2, lanes + 1), cacheBare: false }) // drawing one frame is never interrupted, so all lanes can share its helper canvases

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(
        new WritableStream<StreamTargetChunk>({ write: (c) => bridge.write({ position: c.position }, c.data) }),
        { chunked: true, chunkSize: (lowMem ? 1 : 4) * 1024 * 1024 }
      )
    })
    const video = new EncodedVideoPacketSource('avc')
    output.addVideoTrack(video, { frameRate: fps })
    await output.start()

    // ---------- finished parts, written in order ----------
    interface Part {
      packets: EncodedPacket[]
      cursor: number
      written: number
      /** how many pictures the part has, once that is known */
      size: number | null
    }
    const parts = segments.map((): Part => ({ packets: [], cursor: 0, written: 0, size: null }))
    let writing = 0
    let wake: Array<() => void> = []
    const header: EncodedVideoChunkMetadata = { decoderConfig: encoders[0]!.header! }
    let flushing = false
    let flushAgain = false
    let flushDone: Promise<void> = Promise.resolve()
    const runFlush = async (): Promise<void> => {
      try {
        while (flushAgain) {
          flushAgain = false
          while (writing < segments.length) {
            const part = parts[writing]!
            while (part.cursor < part.packets.length) {
              const p = part.packets[part.cursor]!
              part.packets[part.cursor++] = undefined!
              await video.add(p, header)
              part.written++
            }
            if (part.cursor > 0 && part.cursor === part.packets.length) {
              part.packets.length = 0
              part.cursor = 0
            }
            if (part.written !== part.size) break
            writing++
            const waiters = wake
            wake = []
            for (const w of waiters) w()
          }
        }
      } catch (e) {
        fail(e)
      } finally {
        flushing = false
      }
    }
    const scheduleFlush = (): void => {
      flushAgain = true
      if (!flushing) {
        flushing = true
        flushDone = runFlush()
      }
    }
    let stop!: (e: Error) => void
    const broken = new Promise<never>((_, reject) => (stop = reject))
    broken.catch(() => undefined)
    const fail = (e: unknown): void => {
      failed ??= e instanceof Error ? e : new Error(String(e))
      stop(failed)
      wake.forEach((w) => w())
      wake = []
    }

    // ---------- how it is coming along ----------
    peek = new OffscreenCanvas(PEEK_WIDTH, Math.max(2, Math.round((PEEK_WIDTH * out.height) / out.width)))
    const peekCtx = peek.getContext('2d', { alpha: false })
    let peeking = false
    let done = 0
    let reported = -Infinity
    let peeked = -Infinity
    const report = (canvas: HTMLCanvasElement | OffscreenCanvas | null, showing: boolean): void => {
      done++
      const now = performance.now()
      if (now - reported > PROGRESS_MS || done === total) {
        reported = now
        bridge.progress(done, total)
      }
      // the picture follows the part that is written next, or it would jump back and forth
      if (!canvas || !showing || peeking || !peek || !peekCtx || now - peeked < PEEK_MS) return
      peeked = now
      peeking = true
      peekCtx.drawImage(canvas, 0, 0, peek.width, peek.height)
      // made on the side: the export never waits for it
      void peek
        .convertToBlob({ type: 'image/jpeg', quality: 0.75 })
        .then(async (b) => bridge.progress(done, total, new Uint8Array(await b.arrayBuffer())))
        .catch(() => undefined)
        .finally(() => (peeking = false))
    }

    // finished parts wait in memory until it is their turn
    const ahead = lowMem ? Math.max(2, lanes * 2) : (MOST_IN_A_ROW + 1) * lanes
    const keyEvery = Math.round(KEY_SEC * fps)
    // some players and editing programs dislike pictures that stay for long
    const longest = Math.round(LONGEST_SEC * fps)
    const nextParts = shareOut(segments.length, lanes)
    const lane = async (first: number): Promise<void> => {
      const mine: Array<{ start: number; end: number; i: number }> = []
      /** the parts of this lane, taken when they are needed: decoders ask first, as they work ahead */
      function* parted(): Generator<(typeof mine)[number]> {
        for (let k = 0; ; k++) {
          if (k === mine.length) {
            const more = nextParts()
            if (!more) return
            for (let i = more.from; i < more.to; i++) mine.push({ ...segments[i]!, i })
          }
          yield mine[k]!
        }
      }
      function* times(offset: number): Generator<number> {
        for (const s of parted()) for (let j = s.start; j < s.end; j++) yield Math.max(0, aim(j) - offset)
      }
      // Lazily created only if a frame falls back to the 2D canvas path (e.g. software mode or magnifying glass)
      const fallback: { canvas: OffscreenCanvas | null; ctx: OffscreenCanvasRenderingContext2D | null } = { canvas: null, ctx: null }
      const ensureFallback = (): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } => {
        if (!fallback.canvas || !fallback.ctx) {
          fallback.canvas = new OffscreenCanvas(out.width, out.height)
          fallback.ctx = fallback.canvas.getContext('2d', { alpha: false })
          if (!fallback.ctx) throw new Error('canvas is not available')
        }
        return { canvas: fallback.canvas, ctx: fallback.ctx }
      }
      let lastPartIdx = 0
      const partOf = (j: number): number => {
        if (lastPartIdx < mine.length && j >= mine[lastPartIdx]!.start && j < mine[lastPartIdx]!.end) return mine[lastPartIdx]!.i
        let lo = 0
        let hi = mine.length - 1
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (j < mine[mid]!.end) hi = mid
          else lo = mid + 1
        }
        lastPartIdx = lo
        return mine[lo]!.i
      }
      const { encoder } = encoders[first]!
      encoders[first]!.onError = fail
      encoders[first]!.onOutput = (chunk) => {
        parts[partOf(Math.round((chunk.timestamp * fps) / 1e6))]!.packets.push(EncodedPacket.fromEncodedChunk(chunk))
        scheduleFlush()
      }
      const useGpuCompose = !req.software && kit!.optics !== null
      const screenFrames = follow(screen, times(0), false, 's')
      // With single-pass WebGL2 compositing, webcam frames upload straight from VideoFrame to GPU texture
      // with zero intermediate 1080p 2D canvas copy.
      const webcamFrames = webcam ? follow(webcam, times(cameraStart(meta.manifest, meta.project)), !useGpuCompose, 'w') : null
      let tops: OverlayReader | null = null
      const hasOverlays = plan.overlays.length > 0
      const noTop = () => null
      /** the picture that was drawn last, for writing it again */
      let again: VideoFrame | null = null
      try {
        for (const s of parted()) {
          if (s.i >= writing + ahead) {
            await encoder.flush() // it may be holding back frames that others wait for
            while (s.i >= writing + ahead) {
              check()
              await new Promise<void>((r) => wake.push(r))
            }
          }
          let last: { scene: SceneFrame; screen: number | null; webcam: number | null; tops: string; j: number } | null = null
          if (hasOverlays) {
            await tops?.close()
            tops = onTop!.read(Array.from({ length: s.end - s.start }, (_, i) => sourceTime(s.start + i)))
          }
          let size = 0
          let key = -Infinity
          const encode = async (frame: VideoFrame, j: number): Promise<void> => {
            size++
            const isKey = j - key >= keyEvery
            if (isKey) key = j
            encoder.encode(frame, { keyFrame: isKey })
            while (encoder.encodeQueueSize >= queueLimit) {
              check()
              await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }))
            }
          }
          const timing = (j: number): { timestamp: number; duration: number } => ({ timestamp: Math.round((j * 1e6) / fps), duration: Math.round(1e6 / fps) })
          for (let j = s.start; j < s.end; j++) {
            check()
            const t = sourceTime(j)
            if (tops) await Promise.all([screenFrames.next(), webcamFrames?.next(), tops.next(t)])
            else if (webcamFrames) await Promise.all([screenFrames.next(), webcamFrames.next()])
            else await screenFrames.next()
            const face = webcamFrames?.ready() ? webcamFrames.picture : null
            const scene = sceneAt(plan, t, screenFrames.picture, face, backdrop, tops ? tops.picture : noTop)
            const now = { scene, screen: screenFrames.timestamp(), webcam: webcamFrames?.timestamp() ?? null, tops: tops ? tops.timestamps() : '', j }
            // the very last picture is always there, so that the video has its full length
            const repeats = last !== null && j < total - 1 && j - last.j < longest &&
              last.screen === now.screen && last.webcam === now.webcam && last.tops === now.tops && looksSame(last.scene, scene)
            if (repeats) {
              if (again) {
                const frame = new VideoFrame(again, timing(j))
                await encode(frame, j).finally(() => frame.close())
              }
              report(null, s.i === writing)
              continue
            }
            last = now
            let surface = composeScene(kit!, scene)
            if (!surface) {
              const fb = ensureFallback()
              drawScene(fb.ctx, kit!, scene)
              surface = fb.canvas
            }
            const frame = new VideoFrame(surface, { ...timing(j), alpha: 'discard' })
            // before anything waits: other lanes draw on the same surfaces
            report(surface, s.i === writing)
            again?.close()
            again = req.steady ? frame : null
            await encode(frame, j).finally(() => { if (!req.steady) frame.close() })
          }
          parts[s.i]!.size = size
          scheduleFlush()
        }
        await encoder.flush()
      } finally {
        again?.close()
        if (fallback.canvas) {
          fallback.canvas.width = 0
          fallback.canvas.height = 0
        }
        await Promise.all([screenFrames.close(), webcamFrames?.close(), tops?.close()])
      }
    }
    // an encoder that breaks down stops answering, so its lane would wait forever
    await Promise.race([Promise.all(Array.from({ length: lanes }, (_, i) => lane(i).catch(fail))), broken])
    while (flushing) await flushDone
    check()
    if (writing !== segments.length) throw new Error('the encoder did not return every picture')
    await output.finalize()
    return { frames: total }
  } catch (e) {
    if (output && output.state !== 'finalized') await output.cancel().catch(() => undefined)
    throw cancelled ? new Error(CANCELLED) : (failed ?? e)
  } finally {
    if (peek) {
      peek.width = 0
      peek.height = 0
    }
    closeEncoders(encoders)
    kit?.dispose()
    onTop?.dispose()
    for (const s of opened) s.dispose()
  }
}
