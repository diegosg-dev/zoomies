import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { measureLoudness } from '../shared/audio/decode'
import { pausesIn, soundsBetween, type CutRange } from '../shared/audio/silence'
import { CUT_GRID_FPS, effectiveCuts, effectiveTimeline } from '../shared/edit/cuts'
import { waitsIn } from '../shared/edit/speeds'
import { chapterLines, finishedChapters } from '../shared/edit/chapters'
import type { ExportOptions, ExportResult, RecordingMedia } from '../shared/ipc'
import { readRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import type { TimeRange, VideoAspect } from '../shared/recording/types'
import { finishExport, makeSound, planCuts } from '../shared/render/finish'
import { videoSizes } from '../shared/render/scenePlan'
import type { EngineClient, RenderProgress } from './engineClient'
import { replaceFile } from './library'

const silences = new Map<string, Promise<CutRange[]>>()
const PAUSES = 'pauses.json'
/** Count this up when silences are found in another way, or recordings keep the old ones. */
const PAUSES_VERSION = 1

/** What was found when the recording was opened before. Null: not yet, or it cannot be read. */
async function savedPauses(dir: string, key: string): Promise<CutRange[] | null> {
  try {
    const saved = JSON.parse(await readFile(join(dir, PAUSES), 'utf8')) as { version?: unknown; of?: unknown; pauses?: unknown }
    if (saved.version !== PAUSES_VERSION || saved.of !== key || !Array.isArray(saved.pauses)) return null
    const pauses = saved.pauses as CutRange[]
    return pauses.every((p) => Number.isFinite(p?.start) && Number.isFinite(p.end) && p.start < p.end) ? pauses : null
  } catch {
    return null
  }
}

/**
 * The silences of a recording, whether or not they are being cut. The recording
 * never changes, so listening through it once is enough: what was found is kept
 * next to it. An hour of sound takes several seconds to listen to.
 */
export function cutsOf(ffmpeg: string, dir: string, meta: RecordingMeta): Promise<CutRange[]> {
  const of = `${meta.manifest.createdAt}|${meta.manifest.durationSec}`
  const key = `${dir}|${of}`
  let found = silences.get(key)
  if (!found) {
    found = savedPauses(dir, of).then(async (saved) => {
      if (saved) return saved
      const pauses = (await planCuts(ffmpeg, dir, meta, CUT_GRID_FPS))?.cuts ?? []
      // only saves time; a full disk must not keep the recording from opening
      await replaceFile(join(dir, PAUSES), JSON.stringify({ version: PAUSES_VERSION, of, pauses }) + '\n').catch((e) => console.error('pauses:', e))
      return pauses
    })
    silences.set(key, found)
    found.catch(() => silences.delete(key)) // try again next time
  }
  return found
}

/** enough for speech, and quick to go through */
const LISTEN_RATE = 16_000
let heard: { key: string; sounds: Promise<TimeRange[]> } | null = null

/** When anything can be heard on the microphone; null without one. Only the last recording is remembered. */
export function soundsOf(ffmpeg: string, dir: string, { manifest }: RecordingMeta): Promise<TimeRange[] | null> {
  const { micAudio } = manifest.files
  if (!micAudio) return Promise.resolve(null)
  const key = `${dir}|${manifest.createdAt}`
  if (heard?.key !== key) {
    const sounds = measureLoudness(ffmpeg, join(dir, micAudio), LISTEN_RATE).then((meter) => soundsBetween(pausesIn(meter, manifest.durationSec), manifest.durationSec))
    heard = { key, sounds }
    sounds.catch(() => (heard = null))
  }
  return heard.sounds
}

/** When the user only waited for something, as far as that is in the video and has its own speed. */
export async function waitsOf(ffmpeg: string, dir: string, meta: RecordingMeta): Promise<TimeRange[]> {
  const { manifest: { durationSec, files }, project, events } = meta
  const mic = await soundsOf(ffmpeg, dir, meta)
  // a video that plays on the computer is there to be heard
  const computer = files.systemAudio
    ? soundsBetween(pausesIn(await measureLoudness(ffmpeg, join(dir, files.systemAudio), LISTEN_RATE), durationSec), durationSec) : null
  const cuts = effectiveCuts(await cutsOf(ffmpeg, dir, meta), project, durationSec)
  return waitsIn(events.events, mic || computer ? [...(mic ?? []), ...(computer ?? [])] : null, [...cuts, ...(project.speeds ?? [])], durationSec)
}

const SHAPE_NAMES: Record<VideoAspect, string> = { '16:9': '', '9:16': ' vertical', '1:1': ' square', '4:5': ' portrait' }

/** Leave out what Windows does not allow in file names. */
export const safeFileName = (title: string): string => {
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').slice(0, 100).replace(/^[ .]+|[ .]+$/g, '')
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? `${name} video` : name
}

/** A readable file name that does not overwrite an earlier export. */
export function exportPath(
  folder: string,
  of: { createdAt: string; title?: string; aspect?: VideoAspect },
  taken = existsSync
): string {
  const d = new Date(of.createdAt)
  const p = (n: number): string => String(n).padStart(2, '0')
  const when = `Zoomies ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
  const name = (safeFileName(of.title ?? '') || when) + SHAPE_NAMES[of.aspect ?? '16:9']
  for (let i = 1; ; i++) {
    const path = join(folder, `${name}${i > 1 ? ` (${i})` : ''}.mp4`)
    if (!taken(path)) return path
  }
}

/** What the choice in the export window means for this recording. */
export function exportFormat(meta: RecordingMeta, options: ExportOptions): { width: number; height: number; fps: 30 | 60 } {
  const sizes = videoSizes(meta.manifest.screen, meta.project.aspect ?? '16:9')
  const { width, height } = sizes.find((s) => s.short === options.size) ?? sizes.find((s) => s.short === 1080)!
  return { width, height, fps: options.fps === 60 ? 60 : 30 }
}

export interface ExportJob {
  ffmpeg: string
  engine: EngineClient
  dir: string
  folder: string
  media: RecordingMedia
  options: ExportOptions
  onProgress: RenderProgress
}

const isCancel = (e: unknown): boolean => e instanceof Error && /cancel/i.test(e.message)

/** Make the finished video of a recording, exactly as its editor shows it. */
export async function exportVideo(job: ExportJob): Promise<ExportResult> {
  const meta = await readRecordingMeta(job.dir)
  const { project, manifest } = meta
  const aspect = project.aspect ?? '16:9'
  const timeline = effectiveTimeline(await cutsOf(job.ffmpeg, job.dir, meta), project, manifest.durationSec)
  const { width, height, fps } = exportFormat(meta, job.options)
  await mkdir(job.folder, { recursive: true })
  const outPath = exportPath(job.folder, { createdAt: manifest.createdAt, title: project.title, aspect })
  // next to the recording, so an interrupted export leaves nothing among the user's videos
  const picture = join(job.dir, 'export.tmp.mp4')
  const request = { meta, media: job.media, cuts: timeline?.cuts ?? [], speeds: timeline?.speeds ?? [], out: { width, height }, fps, steady: job.options.steady === true, aspect }
  const soundPath = join(job.dir, 'export.tmp.m4a')
  const giveUp = new AbortController()
  // made while the picture is being made
  const sound = makeSound({ ffmpeg: job.ffmpeg, recordingDir: job.dir, meta, timeline }, soundPath, giveUp.signal)
  sound.catch(() => undefined) // reported below, once the picture is done
  try {
    try {
      await job.engine.render(picture, { ...request, software: false }, job.onProgress)
    } catch (e) {
      if (isCancel(e)) throw e
      // graphics drivers fail in many ways; the built-in encoder is slower but always works
      console.error(`export of ${basename(job.dir)} failed, retrying in software:`, e)
      await job.engine.render(picture, { ...request, software: true }, job.onProgress)
    }
    const { srtPath } = await finishExport({
      ffmpeg: job.ffmpeg, recordingDir: job.dir, meta, videoPath: picture, outPath, timeline,
      captions: project.captions?.enabled ?? false, sound: await sound
    })
    const chapters = chapterLines(finishedChapters(project.chapters ?? [], timeline, manifest.durationSec)) || null
    return { outPath, srtPath, chapters, bytes: (await stat(outPath)).size }
  } finally {
    giveUp.abort()
    await sound.catch(() => undefined)
    await Promise.all([rm(picture, { force: true }), rm(soundPath, { force: true })])
  }
}
