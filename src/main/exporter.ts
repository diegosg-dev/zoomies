import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { CutRange } from '../shared/audio/silence'
import type { RecordingMedia } from '../shared/ipc'
import { readRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import { finishExport, planCuts } from '../shared/render/finish'
import { appOutputSize } from '../shared/render/scenePlan'
import type { EngineClient } from './engineClient'

/** Cuts snap to this grid, which is a whole number of frames at 30 and 60 fps. */
const CUT_GRID_FPS = 30

export const cutsOf = async (ffmpeg: string, dir: string, meta: RecordingMeta): Promise<CutRange[]> =>
  (await planCuts(ffmpeg, dir, meta, CUT_GRID_FPS))?.cuts ?? []

/** A readable file name that does not overwrite an earlier export. */
export function exportPath(folder: string, createdAt: string, vertical: boolean, taken = existsSync): string {
  const d = new Date(createdAt)
  const p = (n: number): string => String(n).padStart(2, '0')
  const name =
    `PunchIn ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}` +
    (vertical ? ' vertical' : '')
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
  onProgress: (done: number, total: number) => void
}

/** Make the finished video of a recording, exactly as its review screen shows it. */
export async function exportVideo(job: ExportJob): Promise<{ outPath: string; srtPath: string | null }> {
  const meta = await readRecordingMeta(job.dir)
  const aspect = meta.project.aspect ?? '16:9'
  const timeline = meta.project.cutSilences === false ? null : await planCuts(job.ffmpeg, job.dir, meta, CUT_GRID_FPS)
  const fps = (meta.manifest.fps ?? 30) >= 50 ? 60 : 30
  await mkdir(job.folder, { recursive: true })
  const outPath = exportPath(job.folder, meta.manifest.createdAt, aspect === '9:16')
  // next to the recording, so an interrupted export leaves nothing among the user's videos
  const picture = join(job.dir, 'export.tmp.mp4')
  const request = {
    meta, media: job.media, cuts: timeline?.cuts ?? [], out: appOutputSize(meta.manifest.screen, aspect), fps, aspect
  }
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
      captions: meta.project.captions?.enabled ?? false
    })
    return { outPath, srtPath }
  } finally {
    await rm(picture, { force: true })
  }
}
