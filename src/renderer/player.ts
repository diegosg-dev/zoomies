import { segmentsToSchedule, splitSegments, type TimelineMap } from '../shared/audio/silence'
import { voiceWish, type VoiceWish } from '../shared/audio/voice'
import { effectiveTimeline, nextStart } from '../shared/edit/cuts'
import type { RecordingLoad } from '../shared/ipc'
import type { ProjectFile } from '../shared/recording/types'
import { loadBackdrop, loadOverlayImages } from '../shared/render/backdropImage'
import { browserKit } from '../shared/render/browserKit'
import { loadCaptionFont } from '../shared/render/captionFont'
import { drawScene, type Picture, type SceneFrame } from '../shared/render/scene'
import { SmoothClock } from '../shared/render/smoothClock'
import type { ShownOverlay } from '../shared/render/overlays'
import { appOutputSize, planScene, sceneAt, shownOverlays, type ScenePlan } from '../shared/render/scenePlan'
import { CutVideo } from './cutVideo'
import { openSound, type SoundFile } from './soundFile'

/**
 * Live preview of the editor. It draws the same scene plan with the same
 * code as the export and uses the same cuts, so this file only deals with
 * clocks: the recorded video plays in a hidden element, the sound is read in
 * pieces and scheduled on the audio clock, and every screen refresh draws what belongs to that time.
 */

export interface PlayerTime {
  /** seconds into the finished video */
  t: number
  duration: number
  /** the same moment in the recording */
  moment: number
}

/** What is known of the prepared voice. Until it is there, the recorded one is heard. */
export type VoiceState = 'making' | 'cleaned' | 'ready' | 'failed'

export interface PreviewPlayerOptions {
  canvas: HTMLCanvasElement
  load: RecordingLoad
  project: ProjectFile
  onTime(time: PlayerTime): void
  onPlayingChange(playing: boolean): void
  /** how loud the recording is, `perSec` values per second, 0..1 */
  onPeaks(track: 'mic' | 'system', values: Float32Array, perSec: number): void
  /** the microphone as it should be heard; null = as recorded */
  voice(wish: VoiceWish): Promise<{ url: string; cleaned: boolean } | null>
  onVoice(state: VoiceState): void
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
/** Sound is read in pieces this long, up to this far ahead: a long recording's would fill the memory. */
const SOUND_PIECE_SEC = 4
const SOUND_AHEAD_SEC = 12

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
  const sounds = (['mic', 'system'] as const).map((name) => {
    const url = name === 'mic' ? media.micAudio : media.systemAudio
    // the preview still works without it
    return url ? openSound(url).then((file) => ({ name, file }), () => (opts.onError('Could not read the sound of this recording.'), null)) : null
  })
  const screen = await cutVideo(media.video, 'the recorded video')
  const webcam = media.webcam ? await cutVideo(media.webcam, 'the webcam video').catch(() => null) : null
  const screenPicture = pictureOf(screen)
  const webcamPicture = webcam ? pictureOf(webcam) : null

  const found = (await Promise.all(sounds)).filter((t) => t !== null)
  // at the files' own rate, so that neighbouring pieces join without a click
  const audio = new AudioContext(found[0] ? { sampleRate: found[0].file.sampleRate } : {})
  const tracks: Array<{ name: 'mic' | 'system'; file: SoundFile; gain: GainNode }> = found.map(({ name, file }) => {
    const gain = audio.createGain()
    gain.connect(audio.destination)
    return { name, file, gain }
  })
  let destroyed = false
  const showWaveforms = async (): Promise<void> => {
    for (const { name, file } of tracks) {
      const values = await file.waveform(PEAKS_PER_SEC, () => destroyed)
      if (values) opts.onPeaks(name, values, PEAKS_PER_SEC)
    }
  }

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
  const sources = new Set<AudioBufferSourceNode>()
  /** counts up with every start and stop, so that reading for an earlier one ends */
  let soundRun = 0
  /** the first piece of sound is still being read; the picture stands still until then */
  let waiting = false
  let backdrop: SceneFrame['backdropImage'] = null
  let backdropFile: string | undefined
  void audio.suspend()

  // ---------- what lies on top ----------
  let images: Awaited<ReturnType<typeof loadOverlayImages>> | null = null
  let imageFiles = ''
  /** by overlay: the same file can be on top twice. null = still opening, or it cannot be opened */
  const clips = new Map<string, { file: string; video: CutVideo<HTMLVideoElement> | null; picture: Picture | null }>()
  const dropClip = (id: string): void => {
    clips.get(id)?.video?.close().forEach(letGo)
    clips.delete(id)
  }
  const openOverlays = (): void => {
    const all = project.overlays ?? []
    const wanted = [...new Set(all.filter((o) => o.kind === 'image').map((o) => o.file))].sort().join()
    if (wanted !== imageFiles) {
      imageFiles = wanted
      void loadOverlayImages(media.folder, all).then((loaded) => {
        if (destroyed || wanted !== imageFiles) return loaded.dispose()
        images?.dispose()
        images = loaded
        draw()
      })
    }
    for (const id of [...clips.keys()]) if (!all.some((o) => o.id === id && o.file === clips.get(id)!.file)) dropClip(id)
    for (const o of all) {
      if (o.kind !== 'video' || clips.has(o.id)) continue
      const clip: { file: string; video: CutVideo<HTMLVideoElement> | null; picture: Picture | null } = { file: o.file, video: null, picture: null }
      clips.set(o.id, clip)
      cutVideo(media.folder + encodeURIComponent(o.file), 'a video on top').then((video) => {
        if (destroyed || clips.get(o.id) !== clip) return video.close().forEach(letGo)
        clip.video = video
        clip.picture = pictureOf(video)
        steerClips(false)
        draw()
      }, (e: unknown) => opts.onError(e instanceof Error ? e.message : String(e)))
    }
  }
  /** Every video on top is where it should be; the others stand still. */
  const steerClips = (run: boolean): void => {
    if (clips.size === 0) return
    const shown = new Map(shownOverlays(plan, toOld(now())).map((s) => [s.overlay.id, s.sec]))
    for (const [id, { video }] of clips) {
      const sec = shown.get(id)
      if (sec === undefined) video?.pause()
      else if (run) video?.steer(sec)
      else video?.place(sec)
    }
  }
  const onTop = ({ overlay }: ShownOverlay): Picture | null =>
    (overlay.kind === 'image' ? images?.pictures.get(overlay.file) : clips.get(overlay.id)?.picture) ?? null

  const duration = (): number => timeline?.durationNew ?? recorded
  const toOld = (t: number): number => (timeline ? timeline.toOld(t) : t)
  const heard = (): number => startedFrom + audio.currentTime - startedClock
  const now = (): number => (playing && !waiting ? Math.min(duration(), shown ?? heard()) : pausedAt)
  const restart = (): void => {
    startedFrom = pausedAt
    startedClock = audio.currentTime
    clock.reset()
    shown = null
  }

  const setGains = (): void => {
    for (const { name, gain } of tracks) gain.gain.value = project.audio?.[name] ?? 1
  }
  const recordedMic = tracks.find((t) => t.name === 'mic')?.file
  let voiceKey = ''
  /** Ask for the voice as the project wants it, and go over to it as soon as it is there. */
  const bringVoice = (): void => {
    const mic = tracks.find((t) => t.name === 'mic')
    const wish = voiceWish(project.audio)
    const key = JSON.stringify(wish)
    if (!mic || !recordedMic || key === voiceKey) return
    voiceKey = key
    const use = (file: SoundFile, state: VoiceState): void => {
      if (destroyed || key !== voiceKey) return
      mic.file = file
      opts.onVoice(state)
      if (!playing) return
      pausedAt = now()
      void startFrom(pausedAt)
    }
    opts.onVoice('making')
    opts.voice(wish).then(async (v) => use(v ? await openSound(v.url) : recordedMic, v?.cleaned ? 'cleaned' : 'ready')).catch((e: unknown) => {
      console.error('voice:', e)
      if (destroyed || key !== voiceKey) return
      use(recordedMic, 'failed')
      opts.onError('Your voice could not be prepared. You hear it as it was recorded.')
    })
  }
  const tell = (): void => {
    const t = now()
    opts.onTime({ t, duration: duration(), moment: toOld(t) })
  }

  const applyProject = (): void => {
    timeline = effectiveTimeline(load.cuts, project, recorded)
    setGains()
    bringVoice()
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
    openOverlays()
  }

  const draw = (): void => {
    if (destroyed) return
    drawScene(ctx, kit, sceneAt(plan, toOld(now()), screenPicture, webcamPicture, backdrop, onTop))
  }

  const stopSound = (): void => {
    soundRun++
    for (const s of sources) s.stop()
    sources.clear()
  }
  /** Start clock and sound together, as soon as the first piece of sound has been read. */
  const startFrom = async (from: number): Promise<void> => {
    stopSound()
    const run = soundRun
    waiting = true
    const read = (offsetSec: number, sec: number): Promise<Array<AudioBuffer | null>> =>
      Promise.all(tracks.map(({ file }) => file.read(audio, offsetSec, sec).catch(() => null)))
    const pieces = splitSegments(segmentsToSchedule(timeline, recorded, from), SOUND_PIECE_SEC)
    const first = pieces[0] ? await read(pieces[0].offsetSec, pieces[0].durationSec) : []
    if (run !== soundRun) return
    waiting = false
    restart()
    const { sampleRate } = audio
    const t0 = audio.currentTime
    for (const [i, piece] of pieces.entries()) {
      // at whole samples, or the pieces would not join exactly
      const at = t0 + Math.round(piece.atSec * sampleRate) / sampleRate
      while (run === soundRun && at - audio.currentTime > SOUND_AHEAD_SEC) await new Promise((r) => setTimeout(r, 500))
      const buffers = i === 0 ? first : run === soundRun ? await read(piece.offsetSec, piece.durationSec) : []
      if (run !== soundRun) return
      buffers.forEach((buffer, k) => {
        const late = Math.max(0, audio.currentTime - at)
        if (!buffer || late >= buffer.duration) return
        const src = audio.createBufferSource()
        src.buffer = buffer
        src.connect(tracks[k]!.gain)
        src.onended = () => sources.delete(src)
        src.start(at + late, late)
        sources.add(src)
      })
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
    steerClips(false)
    prepareCut(moment)
  }

  const tick = (refresh: number): void => {
    if (!playing || destroyed) return
    if (waiting) {
      raf = requestAnimationFrame(tick)
      return
    }
    shown = clock.tick(heard(), refresh / 1000)
    const t = now()
    if (t >= duration()) {
      player.pause()
      return
    }
    const moment = toOld(t)
    screen.steer(moment)
    webcam?.steer(moment - webcamOffset)
    steerClips(true)
    prepareCut(moment)
    draw()
    tell()
    raf = requestAnimationFrame(tick)
  }

  const player: PreviewPlayer = {
    async play() {
      if (playing || destroyed) return
      await audio.resume()
      if (playing || destroyed) return
      if (pausedAt >= duration() - 0.05) pausedAt = 0
      place(pausedAt)
      playing = true
      void startFrom(pausedAt)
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
      for (const { video } of clips.values()) video?.pause()
      void audio.suspend() // otherwise the sound device keeps running on silence
      opts.onPlayingChange(false)
      tell()
      draw()
    },
    seek(t) {
      pausedAt = Math.max(0, Math.min(t, duration()))
      place(pausedAt)
      if (playing) void startFrom(pausedAt)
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
      else {
        if (!playing) steerClips(false)
        draw()
      }
    },
    destroy() {
      destroyed = true
      playing = false
      cancelAnimationFrame(raf)
      stopSound()
      for (const v of [...screen.close(), ...(webcam?.close() ?? [])]) letGo(v)
      for (const id of [...clips.keys()]) dropClip(id)
      images?.dispose()
      kit.dispose()
      void audio.close().catch(() => undefined)
    }
  }

  applyProject()
  draw()
  player.seek(0) // with the start trimmed off, this is not the first recorded frame
  void showWaveforms().catch((err: unknown) => console.error('waveform:', err)) // reads all of the sound, so the picture comes first
  return player
}
