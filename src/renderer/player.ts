import { peaks } from '../shared/audio/loudness'
import { segmentsToSchedule, type TimelineMap } from '../shared/audio/silence'
import { effectiveTimeline, nextStart } from '../shared/edit/cuts'
import type { RecordingLoad } from '../shared/ipc'
import type { ProjectFile } from '../shared/recording/types'
import { loadBackdrop } from '../shared/render/backdropImage'
import { browserKit } from '../shared/render/browserKit'
import { loadCaptionFont } from '../shared/render/captionFont'
import { drawScene, type Picture, type SceneFrame } from '../shared/render/scene'
import { SmoothClock } from '../shared/render/smoothClock'
import { appOutputSize, planScene, sceneAt, type ScenePlan } from '../shared/render/scenePlan'
import { CutVideo } from './cutVideo'

/**
 * Live preview of the editor. It draws the same scene plan with the same
 * code as the export and uses the same cuts, so this file only deals with
 * clocks: the recorded video plays in a hidden element, the sound is scheduled
 * on the audio clock, and every screen refresh draws what belongs to that time.
 */

export interface PlayerTime {
  /** seconds into the finished video */
  t: number
  duration: number
  /** the same moment in the recording */
  moment: number
}

export interface PreviewPlayerOptions {
  canvas: HTMLCanvasElement
  load: RecordingLoad
  project: ProjectFile
  onTime(time: PlayerTime): void
  onPlayingChange(playing: boolean): void
  /** how loud the recording is, `perSec` values per second, 0..1 */
  onPeaks(track: 'mic' | 'system', values: Float32Array, perSec: number): void
  onError(message: string): void
}

export interface PreviewPlayer {
  play(): Promise<void>
  pause(): void
  seek(t: number): void
  /** go to a moment of the recording; one that was cut out leads to the cut */
  seekMoment(moment: number): void
  setProject(project: ProjectFile): void
  /** the recorded frame at the current moment, without zoom and background */
  drawRecorded(ctx: CanvasRenderingContext2D, width: number, height: number): void
  /** the current picture as a small JPEG */
  snapshot(width: number): Promise<Uint8Array | null>
  destroy(): void
}

/** the preview is never drawn larger than this, whatever the window size */
const MAX_PREVIEW_PIXELS = 1600 * 900
const PEAKS_PER_SEC = 60
/** decoded sound may take this much memory; long recordings are previewed at a lower sampling rate */
const MAX_SOUND_BYTES = 300e6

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

const pictureOf = (video: CutVideo<HTMLVideoElement>): Picture => {
  const { videoWidth: width, videoHeight: height } = video.current
  return {
    width,
    height,
    draw: (ctx, ...rect) => ctx.drawImage(video.current, ...rect),
    texture: () => ({ width, height, key: null, send: (take) => take(video.current) })
  }
}

const letGo = (v: HTMLVideoElement): void => {
  v.pause()
  v.removeAttribute('src')
  v.load()
}

export async function createPreviewPlayer(opts: PreviewPlayerOptions): Promise<PreviewPlayer> {
  const { canvas, load } = opts
  const { meta, media } = load
  const recorded = meta.manifest.durationSec
  const webcamOffset = meta.manifest.webcamOffsetSec ?? 0
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('canvas is not available')
  const kit = browserKit()

  await loadCaptionFont()
  /** a video that can be played with cuts; a seek delivers its picture a moment later */
  const cutVideo = async (url: string, what: string): Promise<CutVideo<HTMLVideoElement>> => {
    const open = async (): Promise<HTMLVideoElement> => {
      const v = await openVideo(url, what)
      v.addEventListener('seeked', () => {
        if (!playing) draw()
      })
      return v
    }
    const video = new CutVideo(await open(), open)
    video.dropped = letGo
    return video
  }
  const screen = await cutVideo(media.video, 'the recorded video')
  const webcam = media.webcam ? await cutVideo(media.webcam, 'the webcam video').catch(() => null) : null
  const screenPicture = pictureOf(screen)
  const webcamPicture = webcam ? pictureOf(webcam) : null

  const audio = new AudioContext()
  const tracks: Array<{ name: 'mic' | 'system'; buffer: AudioBuffer; gain: GainNode }> = []
  const loadSound = async (name: 'mic' | 'system', url: string | null): Promise<void> => {
    if (!url) return
    const res = await fetch(url)
    if (!res.ok) throw new Error('Could not read the sound of this recording.')
    // stereo, 4 bytes per sample, two tracks
    const rate = Math.max(8000, Math.min(48000, Math.floor(MAX_SOUND_BYTES / 16 / Math.max(1, recorded))))
    const buffer = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await res.arrayBuffer())
    if (destroyed) return
    const gain = audio.createGain()
    gain.connect(audio.destination)
    tracks.push({ name, buffer, gain })
    opts.onPeaks(name, peaks(buffer.getChannelData(0), Math.max(1, Math.ceil(buffer.duration * PEAKS_PER_SEC))), PEAKS_PER_SEC)
  }
  let destroyed = false
  // sound may still be loading when the picture is ready; one track after the
  // other, because a long recording takes a lot of memory while it is decoded
  const soundReady = loadSound('mic', media.micAudio)
    .then(() => loadSound('system', media.systemAudio))
    .then(() => setGains())
    .catch((e: unknown) => opts.onError(e instanceof Error ? e.message : String(e)))

  let project = opts.project
  let plan!: ScenePlan
  let timeline: TimelineMap | null = null
  let playing = false
  let pausedAt = 0
  let startedFrom = 0
  let startedClock = 0
  const clock = new SmoothClock()
  /** the time of the sound, evened out for the picture; null when it has just started */
  let shown: number | null = null
  let raf = 0
  let sources: AudioBufferSourceNode[] = []
  let backdrop: SceneFrame['backdropImage'] = null
  let backdropFile: string | undefined
  void audio.suspend()

  const duration = (): number => timeline?.durationNew ?? recorded
  const toOld = (t: number): number => (timeline ? timeline.toOld(t) : t)
  const heard = (): number => startedFrom + audio.currentTime - startedClock
  const now = (): number => (playing ? Math.min(duration(), shown ?? heard()) : pausedAt)
  const restart = (): void => {
    startedFrom = pausedAt
    startedClock = audio.currentTime
    clock.reset()
    shown = null
  }

  const setGains = (): void => {
    for (const { name, gain } of tracks) gain.gain.value = project.audio?.[name] ?? 1
  }
  const tell = (): void => {
    const t = now()
    opts.onTime({ t, duration: duration(), moment: toOld(t) })
  }

  const applyProject = (): void => {
    timeline = effectiveTimeline(load.cuts, project, recorded)
    setGains()
    const { backdrop: kind, image } = project.background
    const wanted = kind === 'image' ? image : undefined
    if (wanted !== backdropFile) {
      backdropFile = wanted
      if (!wanted) backdrop = null
      else {
        void loadBackdrop(media.folder, wanted).then((b) => {
          if (backdropFile !== wanted) return
          backdrop = b
          draw()
        })
      }
    }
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
      { out, aspect: project.aspect, webcam: showWebcam ? webcamPicture : null, timeline }
    )
  }

  const draw = (): void => {
    if (destroyed) return
    drawScene(ctx, kit, sceneAt(plan, toOld(now()), screenPicture, webcamPicture, backdrop))
  }

  const stopSound = (): void => {
    for (const s of sources) s.stop()
    sources = []
  }
  const startSound = (from: number): void => {
    stopSound()
    const t0 = audio.currentTime
    for (const seg of segmentsToSchedule(timeline, recorded, from)) {
      for (const { buffer, gain } of tracks) {
        const src = audio.createBufferSource()
        src.buffer = buffer
        src.connect(gain)
        src.start(t0 + seg.atSec, seg.offsetSec, seg.durationSec)
        sources.push(src)
      }
    }
  }

  const prepareCut = (moment: number): void => {
    const next = nextStart(timeline, moment)
    screen.prepare(next)
    webcam?.prepare(next === null ? null : Math.max(0, next - webcamOffset))
  }
  const place = (t: number): void => {
    const moment = toOld(t)
    screen.place(moment)
    webcam?.place(moment - webcamOffset)
    prepareCut(moment)
  }

  const tick = (refresh: number): void => {
    if (!playing || destroyed) return
    shown = clock.tick(heard(), refresh / 1000)
    const t = now()
    if (t >= duration()) {
      player.pause()
      return
    }
    const moment = toOld(t)
    screen.steer(moment)
    webcam?.steer(moment - webcamOffset)
    prepareCut(moment)
    draw()
    tell()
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
      restart()
      playing = true
      startSound(pausedAt)
      opts.onPlayingChange(true)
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
      opts.onPlayingChange(false)
      tell()
      draw()
    },
    seek(t) {
      pausedAt = Math.max(0, Math.min(t, duration()))
      place(pausedAt)
      if (playing) {
        restart()
        startSound(pausedAt)
      }
      draw()
      tell()
    },
    seekMoment(moment) {
      player.seek(timeline ? timeline.toNew(moment) : moment)
    },
    drawRecorded(target, width, height) {
      target.drawImage(screen.current, 0, 0, width, height)
    },
    async snapshot(width) {
      const small = new OffscreenCanvas(width, Math.round((width * canvas.height) / canvas.width))
      const smallCtx = small.getContext('2d', { alpha: false })
      if (!smallCtx) return null
      smallCtx.imageSmoothingQuality = 'high'
      smallCtx.drawImage(canvas, 0, 0, small.width, small.height)
      return new Uint8Array(await (await small.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer())
    },
    setProject(next) {
      // stay at the same moment of the recording when cuts change
      const moment = toOld(now())
      const before = JSON.stringify(timeline?.cuts)
      project = next
      applyProject()
      if (before !== JSON.stringify(timeline?.cuts)) player.seekMoment(moment)
      else draw()
    },
    destroy() {
      destroyed = true
      playing = false
      cancelAnimationFrame(raf)
      stopSound()
      for (const v of [...screen.close(), ...(webcam?.close() ?? [])]) letGo(v)
      kit.dispose()
      void audio.close().catch(() => undefined)
    }
  }

  applyProject()
  draw()
  player.seek(0) // with the start trimmed off, this is not the first recorded frame
  return player
}
