import { makeTimelineMap, segmentsToSchedule, type TimelineMap } from '../shared/audio/silence'
import type { RecordingLoad } from '../shared/ipc'
import type { ProjectFile } from '../shared/recording/types'
import { browserKit } from '../shared/render/browserKit'
import { loadCaptionFont } from '../shared/render/captionFont'
import { drawScene, type Picture } from '../shared/render/scene'
import { appOutputSize, planScene, sceneAt, type ScenePlan } from '../shared/render/scenePlan'

/**
 * Live preview of the review screen. It draws the same scene plan with the same
 * code as the export and uses the same cuts, so this file only deals with
 * clocks: the recorded video plays in a hidden element, the sound is scheduled
 * on the audio clock, and every screen refresh draws what belongs to that time.
 */

export interface PreviewPlayerOptions {
  canvas: HTMLCanvasElement
  load: RecordingLoad
  project: ProjectFile
  onTime?: (t: number, duration: number) => void
  onPlayingChange?: (playing: boolean) => void
  onMeta?: (info: { duration: number; timeSavedSec: number }) => void
  onError?: (message: string) => void
}

export interface PreviewPlayer {
  play(): Promise<void>
  pause(): void
  seek(t: number): void
  setProject(project: ProjectFile): void
  destroy(): void
}

/** the preview is never drawn larger than this, whatever the window size */
const MAX_PREVIEW_PIXELS = 1600 * 900
const DRIFT_SEC = 0.12

function openVideo(url: string, what: string): Promise<HTMLVideoElement> {
  const v = document.createElement('video')
  v.muted = true
  v.playsInline = true
  v.crossOrigin = 'anonymous'
  v.preload = 'auto'
  return new Promise((res, rej) => {
    v.addEventListener('loadeddata', () => res(v), { once: true })
    v.addEventListener('error', () => rej(new Error(`could not open ${what}: ${v.error?.message || 'unknown format'}`)), { once: true })
    v.src = url
  })
}

const pictureOf = (v: HTMLVideoElement): Picture => ({
  width: v.videoWidth,
  height: v.videoHeight,
  draw: (ctx, ...rect) => ctx.drawImage(v, ...rect)
})

export async function createPreviewPlayer(opts: PreviewPlayerOptions): Promise<PreviewPlayer> {
  const { canvas, load } = opts
  const { meta, media } = load
  const recorded = meta.manifest.durationSec
  const webcamOffset = meta.manifest.webcamOffsetSec ?? 0
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('canvas is not available')
  const kit = browserKit()

  await loadCaptionFont()
  const screen = await openVideo(media.video, 'the recorded video')
  const webcam = media.webcam ? await openVideo(media.webcam, 'the webcam video').catch(() => null) : null
  const screenPicture = pictureOf(screen)
  const webcamPicture = webcam ? pictureOf(webcam) : null

  const audio = new AudioContext()
  const buffers: AudioBuffer[] = []
  // sound may still be loading when the picture is ready; it joins in when done
  const soundReady = Promise.all(
    [media.micAudio, media.systemAudio].map(async (url) => {
      if (!url) return
      const res = await fetch(url)
      if (!res.ok) throw new Error('could not read the sound')
      buffers.push(await audio.decodeAudioData(await res.arrayBuffer()))
    })
  ).catch((e: unknown) => opts.onError?.(e instanceof Error ? e.message : String(e)))

  let project = opts.project
  let plan!: ScenePlan
  let timeline: TimelineMap | null = null
  let playing = false
  let pausedAt = 0
  let startedFrom = 0
  let startedClock = 0
  let raf = 0
  let sources: AudioBufferSourceNode[] = []
  let destroyed = false
  void audio.suspend()

  const duration = (): number => timeline?.durationNew ?? recorded
  const toOld = (t: number): number => (timeline ? timeline.toOld(t) : t)
  const now = (): number => (playing ? Math.min(duration(), startedFrom + audio.currentTime - startedClock) : pausedAt)

  const applyProject = (): void => {
    timeline = project.cutSilences !== false && load.cuts.length > 0 ? makeTimelineMap(load.cuts, recorded) : null
    const full = appOutputSize(meta.manifest.screen, project.aspect ?? '16:9')
    const shrink = Math.min(1, Math.sqrt(MAX_PREVIEW_PIXELS / (full.width * full.height)))
    const out = { width: Math.round(full.width * shrink), height: Math.round(full.height * shrink) }
    if (canvas.width !== out.width || canvas.height !== out.height) {
      canvas.width = out.width
      canvas.height = out.height
    }
    const showWebcam = project.webcamBubble?.enabled ?? true
    plan = planScene(
      { ...meta, project },
      { out, aspect: project.aspect, webcam: showWebcam ? webcamPicture : null }
    )
    opts.onMeta?.({ duration: duration(), timeSavedSec: timeline?.timeSaved ?? 0 })
  }

  const draw = (): void => {
    if (destroyed) return
    drawScene(ctx, kit, sceneAt(plan, toOld(now()), screenPicture, webcamPicture))
  }

  const stopSound = (): void => {
    for (const s of sources) s.stop()
    sources = []
  }
  const startSound = (from: number): void => {
    stopSound()
    const t0 = audio.currentTime
    for (const seg of segmentsToSchedule(timeline, recorded, from)) {
      for (const buffer of buffers) {
        const src = audio.createBufferSource()
        src.buffer = buffer
        src.connect(audio.destination)
        src.start(t0 + seg.atSec, seg.offsetSec, seg.durationSec)
        sources.push(src)
      }
    }
  }

  /** keep a video element on the clock; it runs freely except after cuts and hiccups */
  const steer = (v: HTMLVideoElement, t: number): void => {
    const want = Math.max(0, t)
    if (want >= v.duration - 0.05) {
      if (!v.paused) v.pause() // past its end: hold the last picture instead of starting over
      return
    }
    if (Math.abs(v.currentTime - want) > DRIFT_SEC && !v.seeking) v.currentTime = want
    if (v.paused) void v.play().catch(() => undefined)
  }
  const place = (t: number): void => {
    screen.currentTime = Math.min(toOld(t), screen.duration)
    if (webcam) webcam.currentTime = Math.min(Math.max(0, toOld(t) - webcamOffset), webcam.duration)
  }

  const tick = (): void => {
    if (!playing || destroyed) return
    const t = now()
    if (t >= duration()) {
      player.pause()
      return
    }
    steer(screen, toOld(t))
    if (webcam) steer(webcam, toOld(t) - webcamOffset)
    draw()
    opts.onTime?.(t, duration())
    raf = requestAnimationFrame(tick)
  }

  const player: PreviewPlayer = {
    async play() {
      if (playing || destroyed) return
      await soundReady
      await audio.resume()
      if (playing || destroyed) return
      if (pausedAt >= duration() - 0.05) pausedAt = 0
      place(pausedAt)
      startedFrom = pausedAt
      startedClock = audio.currentTime
      playing = true
      startSound(pausedAt)
      opts.onPlayingChange?.(true)
      raf = requestAnimationFrame(tick)
    },
    pause() {
      if (!playing) return
      pausedAt = now()
      playing = false
      cancelAnimationFrame(raf)
      stopSound()
      screen.pause()
      webcam?.pause()
      void audio.suspend() // otherwise the sound device keeps running on silence
      opts.onPlayingChange?.(false)
      opts.onTime?.(pausedAt, duration())
      draw()
    },
    seek(t) {
      pausedAt = Math.max(0, Math.min(t, duration()))
      place(pausedAt)
      if (playing) {
        startedFrom = pausedAt
        startedClock = audio.currentTime
        startSound(pausedAt)
      }
      draw()
      opts.onTime?.(pausedAt, duration())
    },
    setProject(next) {
      // stay at the same moment of the recording when cuts are switched on or off
      const moment = toOld(now())
      const wasCut = timeline !== null
      project = next
      applyProject()
      if (wasCut !== (timeline !== null)) player.seek(timeline ? timeline.toNew(moment) : moment)
      else draw()
    },
    destroy() {
      destroyed = true
      playing = false
      cancelAnimationFrame(raf)
      stopSound()
      for (const v of [screen, webcam]) {
        if (!v) continue
        v.pause()
        v.removeAttribute('src')
        v.load()
      }
      void audio.close().catch(() => undefined)
    }
  }

  // a seek delivers its picture a moment later
  for (const v of [screen, webcam]) {
    v?.addEventListener('seeked', () => {
      if (!playing) draw()
    })
  }
  applyProject()
  draw()
  opts.onTime?.(0, duration())
  return player
}
