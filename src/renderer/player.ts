import { segmentsToSchedule, splitSegments, type TimelineMap } from '../shared/audio/silence'
import { voiceWish, type VoiceWish } from '../shared/audio/voice'
import { effectiveTimeline, nextStart } from '../shared/edit/cuts'
import { volumeAt } from '../shared/edit/volumes'
import type { RecordingLoad } from '../shared/ipc'
import { cameraStart, type ProjectFile, type Rect } from '../shared/recording/types'
import { loadBackdrop, loadOverlayImages } from '../shared/render/backdropImage'
import { browserKit } from '../shared/render/browserKit'
import { loadCaptionFont } from '../shared/render/captionFont'
import { drawScene, screenPlace, type Picture, type SceneFrame } from '../shared/render/scene'
import { SmoothClock } from '../shared/render/smoothClock'
import type { ShownOverlay } from '../shared/render/overlays'
import { appOutputSize, planScene, sceneAt, shownOverlays, timelineKeyOf, type ScenePlan } from '../shared/render/scenePlan'
import { looksSame } from '../shared/render/unchanged'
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
  play(silent?: boolean): Promise<void>
  pause(): void
  seek(t: number): void
  /** go to a moment of the recording; one that was cut out leads to the cut */
  seekMoment(moment: number): void
  setProject(project: ProjectFile): void
  /** the recorded frame at the current moment, without zoom and background */
  drawRecorded(ctx: CanvasRenderingContext2D, width: number, height: number): void
  /** where the recorded screen is in the preview, in parts (0..1) of it, and which part of the screen it shows; null = none of it is seen */
  screenPlace(): { at: Rect; view: Rect } | null
  /** the current picture as a small JPEG */
  snapshot(width: number): Promise<Uint8Array | null>
  destroy(): void
}

/** the preview is never drawn larger than this, whatever the window size */
const MAX_PREVIEW_PIXELS = 1600 * 900
const PEAKS_PER_SEC = 60
/** Sound is read in pieces this long, up to this far ahead: a long recording's would fill the memory. */
const SOUND_PIECE_SEC = 4
const SOUND_AHEAD_SEC = 8

/** Adapt preview resolution on weaker/low-RAM/no-GPU PCs while keeping snapshots sharp (>=960px wide). */
function previewPixelCap(hasGpu: boolean): number {
  const cores = navigator.hardwareConcurrency || 4
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  if (!hasGpu || (mem !== undefined && mem <= 4) || cores <= 2) return 1280 * 720
  if (cores <= 4) return 1366 * 768
  return MAX_PREVIEW_PIXELS
}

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

interface FrameTracker {
  id: number
  tracked: boolean
  bump(): void
}

const pictureOf = (video: CutVideo<HTMLVideoElement>, prefix: string, tracker: FrameTracker): Picture => {
  const { videoWidth: width, videoHeight: height } = video.current
  return {
    width,
    height,
    draw: (ctx, ...rect) => ctx.drawImage(video.current, ...rect),
    texture: () => ({
      width,
      height,
      key: tracker.tracked ? `${prefix}:${tracker.id}` : null,
      send: (take) => take(video.current)
    })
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
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('canvas is not available')
  // Single video slot per track (preview only shows 1 frame at a time); cache bare bg for smooth sliders
  const kit = browserKit(false, { poolSlots: 1, cacheBare: true })
  const pixelCap = previewPixelCap(kit.optics !== null)
  const lowSpec = (navigator.hardwareConcurrency || 4) <= 4 || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4

  const fontReady = loadCaptionFont()
  let destroyed = false
  const makeTracker = (): FrameTracker => ({
    id: 1,
    tracked: typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
    bump() {
      this.id++
    }
  })
  const screenTracker = makeTracker()
  const webcamTracker = makeTracker()

  /** a video that can be played with cuts; a seek delivers its picture a moment later */
  const cutVideo = async (url: string, what: string, tracker: FrameTracker): Promise<CutVideo<HTMLVideoElement>> => {
    const open = async (): Promise<HTMLVideoElement> => {
      const v = await openVideo(url, what)
      if (tracker.tracked) {
        const onFrame = (): void => {
          if (destroyed) return
          tracker.bump()
          v.requestVideoFrameCallback(onFrame)
        }
        v.requestVideoFrameCallback(onFrame)
      }
      v.addEventListener('seeked', () => {
        tracker.bump()
        forceDraw = true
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
  const [screen, webcam, foundRaw] = await Promise.all([
    cutVideo(media.video, 'the recorded video', screenTracker),
    media.webcam ? cutVideo(media.webcam, 'the webcam video', webcamTracker).catch(() => null) : Promise.resolve(null),
    Promise.all(sounds),
    fontReady
  ])
  const screenPicture = pictureOf(screen, 'ps', screenTracker)
  const webcamPicture = webcam ? pictureOf(webcam, 'pw', webcamTracker) : null

  const found = foundRaw.filter((t) => t !== null)
  // at the files' own rate, so that neighbouring pieces join without a click
  const audio = new AudioContext(found[0] ? { sampleRate: found[0].file.sampleRate } : {})
  const tracks: Array<{ name: 'mic' | 'system'; file: SoundFile; gain: GainNode }> = found.map(({ name, file }) => {
    const gain = audio.createGain()
    gain.connect(audio.destination)
    return { name, file, gain }
  })
  const showWaveforms = async (): Promise<void> => {
    for (const { name, file } of tracks) {
      const values = await file.waveform(PEAKS_PER_SEC, () => destroyed)
      if (values) opts.onPeaks(name, values, PEAKS_PER_SEC)
    }
  }

  let project = opts.project
  const webcamStart = (): number => cameraStart(meta.manifest, project)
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
  let forceDraw = true
  let lastDrawn: {
    scene: SceneFrame
    screenFrame: number
    webcamFrame: number
    screenEl: HTMLVideoElement
    webcamEl: HTMLVideoElement | null
  } | null = null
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
    if (all.length === 0 && imageFiles === '' && clips.size === 0) return
    const wanted = all.length === 0 ? '' : [...new Set(all.filter((o) => o.kind === 'image').map((o) => o.file))].sort().join()
    if (wanted !== imageFiles) {
      imageFiles = wanted
      void loadOverlayImages(media.folder, all).then((loaded) => {
        if (destroyed || wanted !== imageFiles) return loaded.dispose()
        images?.dispose()
        images = loaded
        forceDraw = true
        draw()
      })
    }
    for (const id of [...clips.keys()]) if (!all.some((o) => o.id === id && o.file === clips.get(id)!.file)) dropClip(id)
    for (const o of all) {
      if (o.kind !== 'video' || clips.has(o.id)) continue
      const clip: { file: string; video: CutVideo<HTMLVideoElement> | null; picture: Picture | null } = { file: o.file, video: null, picture: null }
      clips.set(o.id, clip)
      const tracker = makeTracker()
      cutVideo(media.folder + encodeURIComponent(o.file), 'a video on top', tracker).then((video) => {
        if (destroyed || clips.get(o.id) !== clip) return video.close().forEach(letGo)
        clip.video = video
        clip.picture = pictureOf(video, `po:${o.id}`, tracker)
        steerClips(false)
        forceDraw = true
        draw()
      }, (e: unknown) => opts.onError(e instanceof Error ? e.message : String(e)))
    }
  }
  /** Every video on top is where it should be; the others stand still. */
  const steerClips = (run: boolean): void => {
    if (clips.size === 0) return
    const active = shownOverlays(plan, toOld(now()))
    if (active.length === 0) {
      for (const { video } of clips.values()) video?.pause()
      return
    }
    if (active.length === 1) {
      const only = active[0]!
      for (const [id, { video }] of clips) {
        if (id !== only.overlay.id) video?.pause()
        else if (run) video?.steer(only.sec)
        else video?.place(only.sec)
      }
      return
    }
    const shown = new Map(active.map((s) => [s.overlay.id, s.sec]))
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
  /** how many times faster than recorded it goes by at this moment */
  const paceAt = (moment: number): number => timeline?.speeds.find((s) => moment >= s.start && moment < s.end)?.rate ?? 1
  const heard = (): number => startedFrom + audio.currentTime - startedClock
  const now = (): number => (playing && !waiting ? Math.min(duration(), shown ?? heard()) : pausedAt)
  const restart = (): void => {
    startedFrom = pausedAt
    startedClock = audio.currentTime
    clock.reset()
    shown = null
  }

  const narrationGain = audio.createGain()
  narrationGain.connect(audio.destination)
  let decoded: { file: string; buffer: Promise<AudioBuffer | null> } | undefined
  let silent = false
  const narrationBuffer = () => {
    const file = project.narration?.file
    if (!file) return null
    if (decoded?.file !== file) {
      const buffer = fetch(media.folder + encodeURIComponent(file))
        .then((r) => r.arrayBuffer())
        .then((bytes) => audio.decodeAudioData(bytes))
        .catch(() => {
          if (!destroyed) opts.onError('Could not play the voiceover. Check that the recording is still available.')
          return null
        })
      decoded = { file, buffer }
    }
    return decoded.buffer
  }
  /** As loud as it should be now. Called for every picture, which is often enough for parts that are quieter or louder. */
  const setGains = (): void => {
    narrationGain.gain.value = project.narration?.gain ?? 1
    if (tracks.length === 0) return
    const moment = project.volumes ? toOld(now()) : 0
    for (const { name, gain } of tracks) {
      const wanted = (project.audio?.[name] ?? 1) * volumeAt(project.volumes, name, moment)
      if (Math.abs(gain.gain.value - wanted) > 1e-3) gain.gain.value = wanted
    }
  }
  const recordedMic = tracks.find((t) => t.name === 'mic')?.file
  let voiceKey = ''
  /** Ask for the voice as the project wants it, and go over to it as soon as it is there. */
  const bringVoice = (): void => {
    const mic = tracks.find((t) => t.name === 'mic')
    const wish = voiceWish(project.audio)
    const key = `${wish.clean ? 1 : 0}${wish.even ? 1 : 0}`
    if (!mic || !recordedMic || key === voiceKey) return
    voiceKey = key
    const use = (file: SoundFile, state: VoiceState): void => {
      if (destroyed || key !== voiceKey) return
      mic.file = file
      opts.onVoice(state)
      if (!playing || silent) return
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
          forceDraw = true
          draw()
        })
      }
    }
    const full = appOutputSize(meta.manifest.screen, project.aspect ?? '16:9')
    const shrink = Math.min(1, Math.sqrt(pixelCap / (full.width * full.height)))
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
    forceDraw = true
  }

  const draw = (): void => {
    if (destroyed) return
    const scene = sceneAt(plan, toOld(now()), screenPicture, webcamPicture, backdrop, onTop)
    // Skip redundant redraws when the underlying video frames and scene state are identical
    // (huge savings on 120/144 Hz displays, still tutorial stretches, and slower PCs).
    if (
      !forceDraw &&
      screenTracker.tracked &&
      (scene.overlays?.length ?? 0) === 0 &&
      lastDrawn &&
      lastDrawn.screenFrame === screenTracker.id &&
      lastDrawn.webcamFrame === webcamTracker.id &&
      lastDrawn.screenEl === screen.current &&
      lastDrawn.webcamEl === (webcam?.current ?? null) &&
      looksSame(lastDrawn.scene, scene)
    ) {
      return
    }
    if (lastDrawn && lastDrawn.screenEl !== screen.current) screenTracker.bump()
    if (lastDrawn && lastDrawn.webcamEl !== (webcam?.current ?? null)) webcamTracker.bump()
    drawScene(ctx, kit, scene)
    forceDraw = false
    lastDrawn = {
      scene,
      screenFrame: screenTracker.id,
      webcamFrame: webcamTracker.id,
      screenEl: screen.current,
      webcamEl: webcam?.current ?? null
    }
  }

  const stopSound = (): void => {
    soundRun++
    for (const s of sources) s.stop()
    sources.clear()
  }
  /** Start clock and sound together, as soon as the first piece of sound has been read. */
  const startFrom = async (from: number): Promise<void> => {
    stopSound()
    if (silent) {
      waiting = false
      restart()
      return
    }
    const run = soundRun
    waiting = true
    const read = (offsetSec: number, sec: number): Promise<Array<AudioBuffer | null>> =>
      Promise.all(tracks.map(({ file }) => file.read(audio, offsetSec, sec).catch(() => null)))
    const pieces = splitSegments(segmentsToSchedule(timeline, recorded, from), SOUND_PIECE_SEC)
    const [first, narration] = await Promise.all([
      pieces[0] ? read(pieces[0].offsetSec, pieces[0].durationSec) : [],
      narrationBuffer()
    ])
    if (run !== soundRun) return
    waiting = false
    restart()
    setGains()
    const { sampleRate } = audio
    const t0 = audio.currentTime
    if (narration && project.narration) {
      const offset = from - project.narration.start
      if (offset < narration.duration) {
        const src = audio.createBufferSource()
        src.buffer = narration
        src.connect(narrationGain)
        src.onended = () => sources.delete(src)
        src.start(t0 + Math.max(0, -offset), Math.max(0, offset))
        sources.add(src)
      }
    }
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
    // On low-spec PCs, avoid opening a 4th hardware video decoder just for the small webcam bubble at cuts
    if (!lowSpec) webcam?.prepare(next === null ? null : Math.max(0, next - webcamStart()))
  }
  const place = (t: number): void => {
    const moment = toOld(t)
    screen.place(moment)
    webcam?.place(moment - webcamStart())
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
    const pace = paceAt(moment)
    screen.steer(moment, pace)
    webcam?.steer(moment - webcamStart(), pace)
    steerClips(true)
    prepareCut(moment)
    if (project.volumes) setGains()
    draw()
    tell()
    raf = requestAnimationFrame(tick)
  }

  const player: PreviewPlayer = {
    async play(mute = false) {
      if (playing || destroyed) return
      await audio.resume()
      if (playing || destroyed) return
      if (pausedAt >= duration() - 0.05) pausedAt = 0
      place(pausedAt)
      playing = true
      silent = mute
      void startFrom(pausedAt)
      opts.onPlayingChange(true)
      raf = requestAnimationFrame(tick)
    },
    pause() {
      if (!playing || silent) return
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
      screenTracker.bump()
      webcamTracker.bump()
      forceDraw = true
      draw()
      tell()
    },
    seekMoment(moment) {
      player.seek(timeline ? timeline.toNew(moment) : moment)
    },
    drawRecorded(target, width, height) {
      target.drawImage(screen.current, 0, 0, width, height)
    },
    screenPlace() {
      const scene = sceneAt(plan, toOld(now()), screenPicture, webcamPicture, backdrop, onTop)
      const at = screenPlace(scene)
      const { width: w, height: h } = scene.out
      return at && { at: { x: at.x / w, y: at.y / h, w: at.w / w, h: at.h / h }, view: scene.view }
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
      const before = timelineKeyOf(timeline)
      const prevStart = webcamStart()
      const narrationChanged = project.narration?.file !== next.narration?.file || project.narration?.start !== next.narration?.start
      if (narrationChanged) decoded = undefined
      project = next
      applyProject()
      if ((playing && narrationChanged) || before !== timelineKeyOf(timeline) || webcamStart() !== prevStart) player.seekMoment(moment)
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
      decoded = undefined
      images?.dispose()
      kit.dispose()
      canvas.width = 0
      canvas.height = 0
      void audio.close().catch(() => undefined)
    }
  }

  applyProject()
  player.seek(0) // with the start trimmed off, this is not the first recorded frame (also draws the initial frame)
  void showWaveforms().catch((err: unknown) => console.error('waveform:', err)) // reads all of the sound, so the picture comes first
  return player
}
