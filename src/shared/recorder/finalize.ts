import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { measureLoudness } from '../audio/decode'
import { pausesIn, type CutRange } from '../audio/silence'
import type { CaptureMarks } from '../capture/capture'
import { CAMERA_SCREEN } from '../capture/source'
import { addCut } from '../edit/cuts'
import { MIN_VIEW_SEC, setView } from '../edit/views'
import { probeMediaInfo } from '../ffmpeg'
import { MIN_ZOOM_SEC, yieldToOwnZooms } from '../planner/projectEdits'
import { joined, pointing } from '../planner/viewPlanner'
import { defaultPlannerOptions } from '../planner/zoomPlanner'
import { RECORDING_FILES, readRecordingMeta, writeRecordingMeta, type RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { isReadable } from '../screen/layout'
import { readLayout } from '../screen/read'
import { defaultProjectFile, type ProjectFile, type RecordedEvent, type RecordingManifest, type ScreenSize, type TimeRange, type ZoomEdit } from '../recording/types'
import { busyFrom } from './busy'
import { mistakeCuts } from './mistakes'
import { topicChapters } from './topics'
import { cameraInput, cameraPieces } from './cameraPieces'

const execFileAsync = promisify(execFile)

/** Files a running capture writes; finalizing turns them into a normal recording. */
export const CAPTURE_FILES = {
  info: 'capture.json',
  events: 'events.part.jsonl',
  video: 'video.part.nut'
} as const
/** what the screen video was called before 0.5.2, for recordings that still wait to be recovered */
const OLD_VIDEO = 'video.part.mkv'

export interface CapturedTrack {
  file: string
  /** wall clock (ms since 1970) of the first sample or frame */
  startedAtMs: number
}

/**
 * What a capture knows about itself, saved as soon as it is running. Every time
 * is wall clock, which is how separately recorded tracks are lined up. After a
 * crash this file and the partial media are enough to rebuild the recording.
 */
export interface CaptureInfo extends CaptureMarks {
  version: 1
  createdAt: string
  /** wall clock of the first video frame */
  startedAtMs: number
  /** where the recording should end; absent after a crash */
  endAtMs?: number
  scaleFactor: number
  fps: number
  cursorInVideo?: boolean
  /** there is no screen video, and none is missing */
  cameraOnly?: boolean
  mic?: CapturedTrack
  systemAudio?: CapturedTrack
  webcam?: CapturedTrack
}

/** Event as written during capture: `at` is wall clock, positions are video pixels. */
export type CapturedEvent = RecordedEvent extends infer E ? (E extends { t: number } ? Omit<E, 't'> & { at: number } : never) : never

/** Parse the event log; a crash can leave half a line at the end, which is skipped. */
export function parseCapturedEvents(text: string): CapturedEvent[] {
  const out: CapturedEvent[] = []
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue
    try {
      const e = JSON.parse(line) as CapturedEvent
      if (Number.isFinite(e.at)) out.push(e)
    } catch {
      // incomplete last line
    }
  }
  return out
}

/** Put captured events on the video's clock and keep the ones inside the recording. */
export function eventsOnVideoClock(captured: CapturedEvent[], startedAtMs: number, durationSec: number): RecordedEvent[] {
  const all = captured
    .map(({ at, ...e }) => ({ ...e, t: Math.round((at - startedAtMs) / 0.1) / 10000 }) as RecordedEvent)
    .sort((a, b) => a.t - b.t)
  const inside = all.filter((e) => e.t >= 0 && e.t <= durationSec)
  // the pointer was somewhere when recording began, even if it moved only later
  const before = all.filter((e) => e.t < 0 && 'x' in e).pop()
  if (before && 'x' in before) inside.unshift({ t: 0, type: 'move', x: before.x, y: before.y })
  const window = all.filter((e) => e.t < 0 && e.type === 'window').pop()
  if (window) inside.unshift({ ...window, t: 0 })
  return inside
}

/**
 * Turn the marks of a capture into ordinary edits. Nothing is thrown away: the
 * user can pull the beginning back or restore what was said during a pause.
 */
export function applyMarks(project: ProjectFile, marks: CaptureMarks, startedAtMs: number, durationSec: number): ProjectFile {
  const at = (ms: number): number => Math.min(durationSec, Math.max(0, (ms - startedAtMs) / 1000))
  let out = project
  const begin = marks.beginAtMs === undefined ? 0 : at(marks.beginAtMs)
  // nothing would be left of a recording stopped during its countdown
  if (begin > 0 && durationSec - begin >= 0.5) out = { ...out, trim: { start: begin, end: durationSec } }
  for (const p of marks.pauses ?? []) {
    const range = { start: at(p.fromMs), end: p.toMs === undefined ? durationSec : at(p.toMs) }
    if (range.end > range.start) out = addCut(out, range)
  }
  return out
}

/** The camera sets off this long before the user asked for a zoom, to be there soon after. */
const ZOOM_LEAD_SEC = 0.5

/** Zooms the user made while recording become zooms made by hand, to be changed in the editor like any other. */
export function applyZooms(project: ProjectFile, marks: CaptureMarks, startedAtMs: number, durationSec: number, screen: ScreenSize): ProjectFile {
  const at = (ms: number): number => Math.min(durationSec, Math.max(0, (ms - startedAtMs) / 1000))
  const { maxZoom, mergeSec } = defaultPlannerOptions(screen, durationSec)
  const own: ZoomEdit[] = []
  for (const [i, z] of (marks.zooms ?? []).entries()) {
    const startSec = Math.max(0, at(z.fromMs) - ZOOM_LEAD_SEC)
    const before = own.at(-1)
    if (before && before.endSec > startSec - mergeSec) {
      // straight on to another place: the one before ends where this one sets off
      before.endSec = startSec - mergeSec
      if (before.endSec - before.startSec < MIN_ZOOM_SEC) own.pop()
    }
    own.push({
      id: `live-${i}`, startSec, endSec: Math.max(startSec + MIN_ZOOM_SEC, z.toMs === undefined ? durationSec : at(z.toMs)),
      center: { x: z.x * screen.width, y: z.y * screen.height }, scale: z.scale ?? maxZoom, added: true, ...(z.still ? { still: true } : {})
    })
  }
  return {
    ...project, zooms: [...project.zooms, ...own], ...(marks.autoZoom === false ? { autoZoom: false } : {}), ...(marks.motion ? { motion: marks.motion } : {})
  }
}

/** the camera needs about this long to get there */
const ZOOM_MOVE_SEC = 1

/** When the camera moves because the user zoomed: the pauses that are cut out must not take a part of that away. */
export function zoomMoves(marks: CaptureMarks, startedAtMs: number, durationSec: number): TimeRange[] {
  return (marks.zooms ?? [])
    .flatMap(({ fromMs, toMs }) => (toMs === undefined ? [fromMs] : [fromMs, toMs]))
    .map((ms) => (ms - startedAtMs) / 1000)
    .filter((t) => t >= 0 && t < durationSec)
    .map((t) => ({ start: Math.max(0, t - ZOOM_LEAD_SEC), end: Math.min(durationSec, t + ZOOM_MOVE_SEC) }))
}

/** Views chosen while recording become views chosen by hand. One that was only passed on the way to the next is left out. */
export function applyViews(project: ProjectFile, marks: CaptureMarks, startedAtMs: number, durationSec: number): ProjectFile {
  const at = (ms: number): number => Math.min(durationSec, Math.max(0, (ms - startedAtMs) / 1000))
  let out: ProjectFile = marks.autoViews ? { ...project, autoViews: true } : project
  const steps = marks.views ?? []
  steps.forEach(({ atMs, view }, i) => {
    const next = steps[i + 1]
    const range = { start: at(atMs), end: next ? at(next.atMs) : durationSec }
    if (view && range.end - range.start >= MIN_VIEW_SEC) out = setView(out, range, view)
  })
  return out
}

/** Topics that were talked about become chapters. */
export function applyTopics(project: ProjectFile, marks: CaptureMarks, startedAtMs: number, durationSec: number): ProjectFile {
  const chapters = topicChapters((marks.topics ?? []).map(({ atMs, title }) => ({ sec: Math.max(0, (atMs - startedAtMs) / 1000), title })).filter((s) => s.sec < durationSec))
  return chapters.length > 0 ? { ...project, chapters } : project
}

/**
 * The attempts before the mistake key are left out, like anything cut by hand: a double-click brings one back.
 * `pauses`: where nobody speaks; null = nobody knows, so nothing is cut. The moments stay in the project, for the
 * timeline and for AI programs.
 */
export function applyMistakes(project: ProjectFile, marks: CaptureMarks, startedAtMs: number, durationSec: number, pauses: CutRange[] | null): ProjectFile {
  const begin = project.trim?.start ?? 0
  const moments = (marks.mistakes ?? []).map((ms) => Math.round(ms - startedAtMs) / 1000).filter((t) => t > begin && t <= durationSec).sort((a, b) => a - b)
  if (moments.length === 0) return project
  const marked: ProjectFile = { ...project, mistakes: moments }
  return pauses ? mistakeCuts(moments, pauses, begin).reduce<ProjectFile>((p, cut) => (cut ? addCut(p, cut) : p), marked) : marked
}

/** Clicks and typing before the video begins or during a pause must not move its camera. */
export function dropHiddenActions(events: RecordedEvent[], project: ProjectFile): RecordedEvent[] {
  const hidden = [...(project.trim ? [{ start: 0, end: project.trim.start }] : []), ...(project.cuts ?? [])]
  return events.filter((e) => e.type === 'move' || e.type === 'window' || !hidden.some((r) => e.t >= r.start && e.t < r.end))
}

/** a camera that ends sooner than this before the recording was lost on the way */
const CAMERA_GONE_SEC = 2

const run = (ffmpeg: string, args: string[]): Promise<unknown> =>
  execFileAsync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: 16 * 1024 * 1024, windowsHide: true })

/** Shift an audio track so that 0 is the first video frame, fill gaps, and match the video's length. */
async function alignAudio(ffmpeg: string, from: string, to: string, offsetSec: number, durationSec: number): Promise<void> {
  const shift =
    offsetSec >= 0
      ? `adelay=${Math.round(offsetSec * 1000)}:all=1`
      : `atrim=start=${(-offsetSec).toFixed(4)},asetpts=PTS-STARTPTS`
  const d = durationSec.toFixed(4)
  const tmp = `${to}.tmp.wav`
  await run(ffmpeg, [
    '-i', from, '-vn',
    '-af', `aresample=48000:async=1000:first_pts=0,${shift},apad=whole_dur=${d},atrim=end=${d}`,
    '-c:a', 'pcm_s16le', tmp
  ])
  await rename(tmp, to)
}

/** seconds between two pictures of a screen on which nothing happens */
const EMPTY_STEP_SEC = 5

/** Everything here counts on a screen video. When only the camera was filmed it is an empty picture, as long as the recording. Returns the info with an end. */
async function emptyScreen(dir: string, ffmpeg: string, info: CaptureInfo, to: string): Promise<CaptureInfo> {
  const camera = info.webcam ? await cameraPieces(dir, info.webcam, (f) => probeMediaInfo(ffmpeg, f).width > 0) : null
  const last = camera?.pieces.at(-1)
  if (!camera || !last) throw new Error('The camera video of this recording cannot be read.')
  let endAtMs = info.endAtMs
  if (endAtMs === undefined) {
    // after a crash its length is only known by reading it
    const whole = join(dir, 'length.tmp.mkv')
    await run(ffmpeg, [...(await cameraInput(dir, camera.pieces)), '-map', '0:v:0', '-c', 'copy', whole])
    endAtMs = camera.pieces[0]!.startedAtMs + probeMediaInfo(ffmpeg, whole).durationSec * 1000
    await rm(whole, { force: true })
  }
  const sec = Math.max(0.5, (endAtMs - info.startedAtMs) / 1000)
  const { width, height } = CAMERA_SCREEN
  const tmp = join(dir, 'video.tmp.mp4')
  await run(ffmpeg, [
    '-f', 'lavfi', '-i', `color=c=0x171513:s=${width}x${height}:r=1/${EMPTY_STEP_SEC}:d=${(Math.ceil(sec / EMPTY_STEP_SEC) * EMPTY_STEP_SEC).toFixed(0)}`, '-t', sec.toFixed(3),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '1', '-movflags', '+faststart', tmp
  ])
  // its last picture says nothing about its length, so that is noted before the video counts as there
  const ended = { ...info, endAtMs }
  await writeCaptureInfo(dir, ended)
  await rename(tmp, to)
  return ended
}

/**
 * Turn the files of a capture into a normal recording: seekable video, audio
 * tracks lined up with it, events on its clock. Used when a recording is
 * stopped and, unchanged, to recover one after a crash. Partial files are
 * removed only after everything else has succeeded.
 */
export async function finalizeCapture(dir: string, ffmpeg: string): Promise<RecordingMeta> {
  let info: CaptureInfo
  try {
    info = JSON.parse(await readFile(join(dir, CAPTURE_FILES.info), 'utf8')) as CaptureInfo
  } catch {
    throw new Error('This recording stopped before anything was captured, so there is nothing to recover.')
  }
  const rawVideo = [CAPTURE_FILES.video, OLD_VIDEO].map((f) => join(dir, f)).find((f) => existsSync(f)) ?? join(dir, CAPTURE_FILES.video)
  const video = join(dir, RECORDING_FILES.video)
  // a capture that died while finalizing may already have been converted
  let changes = ''
  if (existsSync(rawVideo)) {
    const tmp = join(dir, 'video.tmp.mp4')
    const list = join(dir, 'changes.tmp.txt')
    try {
      // the sizes of the pictures come along while the video is copied anyway
      const copy = ['-map', '0:v:0', '-c', 'copy']
      await run(ffmpeg, ['-i', rawVideo, ...copy, '-movflags', '+faststart', tmp, ...copy, '-f', 'framecrc', list])
      changes = await readFile(list, 'utf8').catch(() => '')
      await rm(list, { force: true })
      await rename(tmp, video)
    } catch {
      await rm(tmp, { force: true })
      await rm(list, { force: true })
      throw new Error('The screen video of this recording cannot be read.')
    }
  }
  if (info.cameraOnly && !existsSync(video)) info = await emptyScreen(dir, ffmpeg, info, video)
  const probe = existsSync(video) ? probeMediaInfo(ffmpeg, video) : null
  if (!probe || probe.width === 0 || probe.durationSec <= 0) {
    throw new Error('The screen video of this recording cannot be read.')
  }
  // the video ends with the last change on the screen, but the recording went on until it was stopped
  const length = info.endAtMs ? Math.max(0.5, (info.endAtMs - info.startedAtMs) / 1000) : probe.durationSec
  const durationSec = Math.round(length * 1000) / 1000

  const partials: string[] = [rawVideo, join(dir, CAPTURE_FILES.events), join(dir, CAPTURE_FILES.info)]
  const audio = async (track: CapturedTrack | undefined, name: string): Promise<string | null> => {
    if (!track || !existsSync(join(dir, track.file))) return null
    const from = join(dir, track.file)
    partials.push(from)
    try {
      await alignAudio(ffmpeg, from, join(dir, name), (track.startedAtMs - info.startedAtMs) / 1000, durationSec)
      return name
    } catch {
      return null // an empty track must not cost the user the whole recording
    }
  }
  const remuxWebcam = async (): Promise<{ webcam: string | null; webcamOffsetSec: number; webcamEndSec: number }> => {
    let webcam: string | null = null
    let webcamOffsetSec = 0
    let webcamEndSec = Infinity
    const camera = info.webcam ? await cameraPieces(dir, info.webcam, (f) => probeMediaInfo(ffmpeg, f).width > 0) : null
    if (camera) {
      partials.push(...camera.files)
      for (const name of camera.pieces.length > 0 ? [RECORDING_FILES.webcam, 'webcam.webm'] : []) {
        try {
          await run(ffmpeg, [...(await cameraInput(dir, camera.pieces)), '-map', '0:v:0', '-c', 'copy', join(dir, name)])
          const made = probeMediaInfo(ffmpeg, join(dir, name))
          if (made.width === 0) throw new Error('empty')
          webcam = name
          webcamOffsetSec = (camera.pieces[0]!.startedAtMs - info.startedAtMs) / 1000
          if (made.durationSec > 0) webcamEndSec = webcamOffsetSec + made.durationSec
          break
        } catch {
          await rm(join(dir, name), { force: true }) // codec does not fit this container
        }
      }
    }
    return { webcam, webcamOffsetSec, webcamEndSec }
  }

  const log = await readFile(join(dir, CAPTURE_FILES.events), 'utf8').catch(() => '')
  const events = eventsOnVideoClock(parseCapturedEvents(log), info.startedAtMs, durationSec)
  const [micAudio, systemAudio, camResult, layout] = await Promise.all([
    audio(info.mic, RECORDING_FILES.micAudio),
    audio(info.systemAudio, RECORDING_FILES.systemAudio),
    remuxWebcam(),
    // without it the automatic zooms go to the clicks; that must not cost the user the recording
    info.cameraOnly ? null : readLayout(ffmpeg, video, { width: probe.width, height: probe.height }, durationSec, events).catch(() => null)
  ])
  const { webcam, webcamOffsetSec, webcamEndSec } = camResult
  const busy = busyFrom(changes, probe.width * probe.height).filter((r) => r.start < durationSec)
  const screen = { width: probe.width, height: probe.height }
  const shown = joined([...busy, ...pointing(events, screen), ...zoomMoves(info, info.startedAtMs, durationSec)], 0.5)
  const manifest: RecordingManifest = {
    version: 1,
    app: 'zoomies',
    createdAt: info.createdAt,
    durationSec,
    status: 'complete',
    screen: { width: probe.width, height: probe.height, scaleFactor: info.scaleFactor },
    files: { video: RECORDING_FILES.video, micAudio, systemAudio, webcam, events: RECORDING_FILES.events },
    fps: info.fps,
    ...(webcam ? { webcamOffsetSec } : {}),
    ...(webcam && webcamEndSec < durationSec - CAMERA_GONE_SEC ? { webcamEndSec } : {}),
    ...(info.cursorInVideo ? { cursorInVideo: true } : {}),
    ...(info.cameraOnly ? { cameraOnly: true } : {}),
    ...(busy.length > 0 ? { busy } : {}),
    ...(shown.length > 0 ? { shown } : {})
  }
  // without a voice nobody knows where an attempt began, so only the marks stay
  const pauses = micAudio && info.mistakes?.length
    ? await measureLoudness(ffmpeg, join(dir, micAudio), 16000).then((m) => pausesIn(m, durationSec)).catch(() => null) : null
  const first = await readFile(join(dir, RECORDING_FILES.project), 'utf8')
    .then((s) => sanitizeProject(JSON.parse(s)))
    .catch(() => defaultProjectFile())
    .then((p) => applyZooms(applyMarks(p, info, info.startedAtMs, durationSec), info, info.startedAtMs, durationSec, manifest.screen))
    .then((p) => (webcam ? applyViews(p, info, info.startedAtMs, durationSec) : p))
    .then((p) => applyTopics(p, info, info.startedAtMs, durationSec))
    .then(sanitizeProject)
  const project = sanitizeProject(applyMistakes(first, info, info.startedAtMs, durationSec, pauses))
  const made: RecordingMeta = {
    manifest,
    // an attempt that was cut can be brought back, and its clicks with it
    events: { version: 1, clock: 'seconds-since-record-start', events: dropHiddenActions(events, first) },
    project,
    ...(layout && isReadable(layout, durationSec) ? { layout } : {})
  }
  const until = info.autoUntilMs === undefined ? Infinity : (info.autoUntilMs - info.startedAtMs) / 1000
  await writeRecordingMeta(dir, { ...made, project: yieldToOwnZooms(made, until) })
  const meta = await readRecordingMeta(dir)
  for (const p of partials) await rm(p, { force: true })
  return meta
}

export const writeCaptureInfo = (dir: string, info: CaptureInfo): Promise<void> =>
  writeFile(join(dir, CAPTURE_FILES.info), JSON.stringify(info, null, 2) + '\n', 'utf8')
