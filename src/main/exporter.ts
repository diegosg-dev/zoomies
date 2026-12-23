import { existsSync } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { CutRange } from '../shared/audio/silence'
import { CUT_GRID_FPS, effectiveTimeline } from '../shared/edit/cuts'
import type { ExportOptions, ExportResult, RecordingMedia } from '../shared/ipc'
import { readRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import type { VideoAspect } from '../shared/recording/types'
import { finishExport, planCuts } from '../shared/render/finish'
import { videoSizes } from '../shared/render/scenePlan'
import type { EngineClient, RenderProgress } from './engineClient'

/** The silences of a recording, whether or not they are being cut. */
export const cutsOf = async (ffmpeg: string, dir: string, meta: RecordingMeta): Promise<CutRange[]> =>
  (await planCuts(ffmpeg, dir, meta, CUT_GRID_FPS))?.cuts ?? []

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
  const when = `PunchIn ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
  const name = (safeFileName(of.title ?? '') || when) + SHAPE_NAMES[of.aspect ?? '16:9']
  for (let i = 1; ; i++) {
    const path = join(folder, `${name}${i > 1 ? ` (${i})` : ''}.mp4`)
    if (!taken(path)) return path
  }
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

/** Make the finished video of a recording, exactly as its editor shows it. */
export async function exportVideo(job: ExportJob): Promise<ExportResult> {
  const meta = await readRecordingMeta(job.dir)
  const { project, manifest } = meta
  const aspect = project.aspect ?? '16:9'
  const timeline = effectiveTimeline(await cutsOf(job.ffmpeg, job.dir, meta), project, manifest.durationSec)
  const sizes = videoSizes(manifest.screen, aspect)
  const { width, height } = sizes.find((s) => s.short === job.options.size) ?? sizes.find((s) => s.short === 1080)!
  const fps = job.options.fps === 60 ? 60 : 30
  await mkdir(job.folder, { recursive: true })
  const outPath = exportPath(job.folder, { createdAt: manifest.createdAt, title: project.title, aspect })
  // next to the recording, so an interrupted export leaves nothing among the user's videos
  const picture = join(job.dir, 'export.tmp.mp4')
  const request = { meta, media: job.media, cuts: timeline?.cuts ?? [], out: { width, height }, fps, aspect }
  try {
    try {
      await job.engine.render(picture, { ...request, software: false }, job.onProgress)
    } catch (e) {
      if (e instanceof Error && /cancel/i.test(e.message)) throw e
      // graphics drivers fail in many ways; the built-in encoder is slower but always works
      console.error(`export of ${basename(job.dir)} failed, retrying in software:`, e)
      await job.engine.render(picture, { ...request, software: true }, job.onProgress)
    }
    const { srtPath } = await finishExport({
      ffmpeg: job.ffmpeg, recordingDir: job.dir, meta, videoPath: picture, outPath, timeline,
      captions: project.captions?.enabled ?? false
    })
    return { outPath, srtPath, bytes: (await stat(outPath)).size }
  } finally {
    await rm(picture, { force: true })
  }
}
