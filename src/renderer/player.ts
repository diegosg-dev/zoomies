import { buildTimelineMap, floatToInt16, segmentsToSchedule, type TimelineMap } from '../shared/audio/silence'
import { captionStateAt } from '../shared/captions/captions'
import type { RecordingLoad } from '../shared/ipc'
import { effectiveCameraPath, effectiveZoomSegments } from '../shared/planner/projectEdits'
import { bubbleAt, defaultWebcamBubbleOptions, planWebcamBubble, type BubblePath } from '../shared/planner/webcamBubble'
import type { RecordingMeta } from '../shared/recording/io'
import type { ProjectFile } from '../shared/recording/types'
import { cursorStateAt, defaultCursorOptions } from '../shared/render/cursor'
import {
  defaultRenderStyle,
  defaultSpring,
  renderFrame,
  type FrameInput,
  type RenderOptions,
  type RenderStyle,
  type WebcamOverlay
} from '../shared/render/frameRenderer'
import { styleFromProject } from '../shared/render/style'

/**
 * Live preview player for the review screen. All decisions (camera path,
 * silence-cut timeline, style, cursor) come from the same pure shared
 * functions export uses; this module only moves pixels and clocks:
 * the recorded video plays in a hidden <video> element, each animation frame
 * is drawn through the shared renderFrame at reduced resolution, and audio
 * tracks are scheduled on the WebAudio clock with the same cut map.
 */

export interface PreviewPlayerOptions {
  canvas: HTMLCanvasElement
  load: RecordingLoad
  project: ProjectFile
  onTime?: (tNew: number, durationNew: number) => void
  onPlayingChange?: (playing: boolean) => void
  onMeta?: (info: { durationNew: number; timeSavedSec: number }) => void
  onError?: (message: string) => void
}

export interface PreviewPlayer {
  play(): Promise<void>
  pause(): void
  seek(tNew: number): void
  setProject(project: ProjectFile): void
  destroy(): void
  readonly durationNew: number
  readonly timeSavedSec: number
}

const even = (n: number): number => 2 * Math.round(n / 2)

export async function createPreviewPlayer(opts: PreviewPlayerOptions): Promise<PreviewPlayer> {
  const { canvas, load, onError } = opts
  const meta: RecordingMeta = load.meta
  const screen = { width: meta.manifest.screen.width, height: meta.manifest.screen.height }
  const durationSec = meta.manifest.durationSec
  const events = meta.events.events

  // ---- output + input sizes (preview renders below full res for speed) ----
  const maxOutW = Math.max(320, Math.min(640, canvas.parentElement?.clientWidth ?? 640))
  const outW = even(maxOutW)
  const outH = even((outW * screen.height) / screen.width)
  canvas.width = outW
  canvas.height = outH
  const inW = even(Math.min(screen.width, 512))
  const inH = even((inW * screen.height) / screen.width)

  const outCtx = canvas.getContext('2d')
  if (!outCtx) throw new Error('canvas 2d unavailable')
  const outImage = outCtx.createImageData(outW, outH)
  const outFrame = { width: outW, height: outH, data: outImage.data }

  const inCanvas = document.createElement('canvas')
  inCanvas.width = inW
  inCanvas.height = inH
  const inCtx = inCanvas.getContext('2d', { willReadFrequently: true })
  if (!inCtx) throw new Error('canvas 2d unavailable')

  // ---- audio: decode tracks, build the same cut timeline export uses ----
  const audioCtx = new AudioContext()
  const buffers: AudioBuffer[] = []
  let timeline: TimelineMap | null = null
  const decodeTrack = async (url: string | null): Promise<AudioBuffer | null> => {
    if (!url) return null
    const res = await fetch(url)
    if (!res.ok) throw new Error(`audio fetch failed (${res.status})`)
    const buf = await audioCtx.decodeAudioData(await res.arrayBuffer())
    return buf
  }
  try {
    const mic = await decodeTrack(load.media.micAudio)
    if (mic) buffers.push(mic)
    const sys = await decodeTrack(load.media.systemAudio)
    if (sys) buffers.push(sys)
    const detect = buffers[0]
    if (detect && opts.project.cutSilences !== false) {
      // mix down to mono floats, then run the shared pure detector
      const len = detect.length
      const mono = new Float32Array(len)
      for (let c = 0; c < detect.numberOfChannels; c++) {
        const data = detect.getChannelData(c)
        for (let i = 0; i < len; i++) mono[i]! += data[i]! / detect.numberOfChannels
      }
      timeline = buildTimelineMap(floatToInt16(mono), detect.sampleRate, durationSec, { fps: 30 })
    }
  } catch {
    // preview still works without audio/cuts; export remains the reference
    timeline = null
    buffers.length = 0
  }
  const durationNew = timeline ? timeline.durationNew : durationSec
  const timeSavedSec = timeline ? timeline.timeSaved : 0
  opts.onMeta?.({ durationNew, timeSavedSec })

  // ---- camera path + style: the same pure functions export uses ----
  let project = opts.project
  let path = effectiveCameraPath({ ...meta, project })
  let style: RenderStyle = { ...defaultRenderStyle(), ...styleFromProject(project) }
  const renderOpts: RenderOptions = {
    screen,
    out: { width: outW, height: outH },
    style,
    spring: defaultSpring()
  }

  // ---- webcam bubble (milestone 8): a second hidden video element whose
  // frames go through the same renderFrame with a bubble rect planned from
  // the same effective camera path (content-fraction coords, so preview
  // matches export) ----
  const webcamEnabled = project.webcamBubble?.enabled ?? true
  let webcamVideo: HTMLVideoElement | null = null
  let webcamCtx: CanvasRenderingContext2D | null = null
  let webcamInW = 256
  let webcamInH = 192
  let bubblePath: BubblePath | null = null

  const planBubble = (): void => {
    if (!webcamVideo || !webcamEnabled || webcamVideo.videoWidth === 0) {
      bubblePath = null
      return
    }
    const scale = outW / screen.width
    const cx0 = Math.round(style.paddingPx * scale)
    const cy0 = Math.round(style.paddingPx * scale)
    const contentAspect = (outW - 2 * cx0) / (outH - 2 * cy0)
    const webcamAspect = webcamVideo.videoWidth / webcamVideo.videoHeight
    bubblePath = planWebcamBubble(
      path,
      effectiveZoomSegments({ ...meta, project }),
      defaultWebcamBubbleOptions(screen, durationSec, contentAspect, webcamAspect)
    )
  }

  // ---- hidden video element as the frame source ----
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.crossOrigin = 'anonymous'
  video.preload = 'auto'
  video.src = load.media.video
  await new Promise<void>((res, rej) => {
    const ok = (): void => {
      cleanup()
      res()
    }
    const fail = (): void => {
      cleanup()
      rej(new Error('could not load the recording video for preview'))
    }
    const cleanup = (): void => {
      video.removeEventListener('loadeddata', ok)
      video.removeEventListener('error', fail)
    }
    video.addEventListener('loadeddata', ok)
    video.addEventListener('error', fail)
    // already loaded from cache
    if (video.readyState >= 2) ok()
  }).catch((err: unknown) => {
    onError?.(err instanceof Error ? err.message : String(err))
    throw err
  })

  // webcam element (optional; preview still works without it)
  if (webcamEnabled && load.media.webcam) {
    try {
      const wv = document.createElement('video')
      wv.muted = true
      wv.playsInline = true
      wv.crossOrigin = 'anonymous'
      wv.preload = 'auto'
      wv.src = load.media.webcam
      await new Promise<void>((res, rej) => {
        const ok = (): void => {
          cleanup()
          res()
        }
        const fail = (): void => {
          cleanup()
          rej(new Error('could not load the webcam track for preview'))
        }
        const cleanup = (): void => {
          wv.removeEventListener('loadeddata', ok)
          wv.removeEventListener('error', fail)
        }
        wv.addEventListener('loadeddata', ok)
        wv.addEventListener('error', fail)
        if (wv.readyState >= 2) ok()
      })
      webcamInH = even(Math.round((webcamInW * wv.videoHeight) / Math.max(1, wv.videoWidth)))
      const wc = document.createElement('canvas')
      wc.width = webcamInW
      wc.height = webcamInH
      webcamCtx = wc.getContext('2d', { willReadFrequently: true })
      webcamVideo = wv
      planBubble()
    } catch {
      webcamVideo = null
      webcamCtx = null
      bubblePath = null
    }
  }

  // ---- transport state ----
  let playing = false
  let pausedAt = 0 // new-timeline seconds
  let startOffset = 0
  let startClock = 0
  let rafId = 0
  let sources: AudioBufferSourceNode[] = []
  let destroyed = false

  const clock = (): number =>
    audioCtx.state === 'running' ? audioCtx.currentTime : performance.now() / 1000
  const toOld = (tNew: number): number => (timeline ? timeline.toOld(tNew) : tNew)
  const currentTNew = (): number =>
    playing ? Math.min(durationNew, startOffset + (clock() - startClock)) : pausedAt

  const stopSources = (): void => {
    for (const s of sources) {
      try {
        s.stop()
      } catch {
        // already stopped
      }
    }
    sources = []
  }

  const scheduleAudio = (fromTNew: number): void => {
    stopSources()
    if (buffers.length === 0 || audioCtx.state !== 'running') return
    const t0 = audioCtx.currentTime
    for (const seg of segmentsToSchedule(timeline, durationSec, fromTNew)) {
      for (const buffer of buffers) {
        const src = audioCtx.createBufferSource()
        src.buffer = buffer
        src.connect(audioCtx.destination)
        src.start(t0 + seg.atSec, seg.offsetSec, seg.durationSec)
        sources.push(src)
      }
    }
  }

  const renderAt = (tOld: number): void => {
    if (destroyed || video.readyState < 2 || video.videoWidth === 0) return
    inCtx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, inW, inH)
    const img = inCtx.getImageData(0, 0, inW, inH)
    const input: FrameInput = {
      width: inW,
      height: inH,
      data: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength)
    }
    const cursor = cursorStateAt(events, tOld, defaultCursorOptions())
    // captions are timed on the original timeline, same clock as tOld
    const caption = captionStateAt(project.captions, tOld)
    let webcam: WebcamOverlay | null = null
    if (webcamVideo && webcamCtx && bubblePath && webcamVideo.readyState >= 2 && webcamVideo.videoWidth > 0) {
      webcamCtx.drawImage(webcamVideo, 0, 0, webcamVideo.videoWidth, webcamVideo.videoHeight, 0, 0, webcamInW, webcamInH)
      const wimg = webcamCtx.getImageData(0, 0, webcamInW, webcamInH)
      webcam = {
        input: {
          width: webcamInW,
          height: webcamInH,
          data: new Uint8Array(wimg.data.buffer, wimg.data.byteOffset, wimg.data.byteLength)
        },
        rect: bubbleAt(bubblePath, tOld)
      }
    }
    renderFrame(input, path, tOld, cursor, renderOpts, outFrame, caption, webcam)
    outCtx.putImageData(outImage, 0, 0)
  }

  const renderCurrent = (): void => renderAt(toOld(currentTNew()))

  const tick = (): void => {
    if (!playing || destroyed) return
    const tNew = currentTNew()
    if (tNew >= durationNew) {
      pausedAt = durationNew
      playing = false
      stopSources()
      video.pause()
      opts.onPlayingChange?.(false)
      renderCurrent()
      opts.onTime?.(durationNew, durationNew)
      return
    }
    const tOld = toOld(tNew)
    // keep the video element on the (cut) timeline; correct drift and cuts
    if (video.paused) void video.play().catch(() => undefined)
    if (Math.abs(video.currentTime - tOld) > 0.15) video.currentTime = tOld
    if (webcamVideo) {
      if (webcamVideo.paused) void webcamVideo.play().catch(() => undefined)
      if (Math.abs(webcamVideo.currentTime - tOld) > 0.15) webcamVideo.currentTime = tOld
    }
    renderAt(tOld)
    opts.onTime?.(tNew, durationNew)
    rafId = requestAnimationFrame(tick)
  }

  // render one frame when a seek settles while paused
  video.addEventListener('seeked', () => {
    if (!playing) renderCurrent()
  })

  const player: PreviewPlayer = {
    get durationNew() {
      return durationNew
    },
    get timeSavedSec() {
      return timeSavedSec
    },
    async play() {
      if (playing || destroyed) return
      if (pausedAt >= durationNew) pausedAt = 0
      try {
        await audioCtx.resume()
      } catch {
        // clock falls back to performance.now()
      }
      startOffset = pausedAt
      startClock = clock()
      scheduleAudio(pausedAt)
      video.currentTime = toOld(pausedAt)
      void video.play().catch(() => undefined)
      if (webcamVideo) {
        webcamVideo.currentTime = toOld(pausedAt)
        void webcamVideo.play().catch(() => undefined)
      }
      playing = true
      opts.onPlayingChange?.(true)
      rafId = requestAnimationFrame(tick)
    },
    pause() {
      if (!playing) return
      pausedAt = currentTNew()
      playing = false
      cancelAnimationFrame(rafId)
      stopSources()
      video.pause()
      webcamVideo?.pause()
      opts.onPlayingChange?.(false)
      renderCurrent()
      opts.onTime?.(pausedAt, durationNew)
    },
    seek(tNew: number) {
      pausedAt = Math.max(0, Math.min(tNew, durationNew))
      if (playing) {
        startOffset = pausedAt
        startClock = clock()
        scheduleAudio(pausedAt)
      }
      video.currentTime = toOld(pausedAt)
      if (webcamVideo) webcamVideo.currentTime = toOld(pausedAt)
      renderCurrent()
      opts.onTime?.(pausedAt, durationNew)
    },
    setProject(next: ProjectFile) {
      project = next
      path = effectiveCameraPath({ ...meta, project })
      style = { ...defaultRenderStyle(), ...styleFromProject(project) }
      renderOpts.style = style
      planBubble()
      renderCurrent()
    },
    destroy() {
      destroyed = true
      playing = false
      cancelAnimationFrame(rafId)
      stopSources()
      video.pause()
      video.removeAttribute('src')
      video.load()
      if (webcamVideo) {
        webcamVideo.pause()
        webcamVideo.removeAttribute('src')
        webcamVideo.load()
      }
      void audioCtx.close().catch(() => undefined)
    }
  }

  // first frame at t=0 once metadata is known
  renderCurrent()
  opts.onTime?.(0, durationNew)
  return player
}
