import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import type { LibraryItem } from '../shared/ipc'
import { listRecordings } from '../shared/recorder/session'
import { RECORDING_FILES } from '../shared/recording/io'
import { projectTitle } from '../shared/recording/project'
import type { ProjectFile, RecordingManifest } from '../shared/recording/types'
import { mediaUrlFor } from './media'

const run = promisify(execFile)
const POSTER = 'poster.jpg'
/** small facts for the library that are neither recording nor edit */
const CARD = 'card.json'

/** Write a file so that a crash leaves either the old or the new one. */
export async function replaceFile(path: string, data: string | Uint8Array): Promise<void> {
  await writeFile(`${path}.tmp`, data)
  await rename(`${path}.tmp`, path)
}

export const writeProject = (dir: string, project: ProjectFile): Promise<void> =>
  replaceFile(join(dir, RECORDING_FILES.project), JSON.stringify(project, null, 2) + '\n')

const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

export async function library(root: string): Promise<LibraryItem[]> {
  const all = await listRecordings(root)
  const items = await Promise.all(
    all.map(async (r): Promise<LibraryItem> => {
      const [project, card, poster] = await Promise.all([
        readJson(join(r.dir, RECORDING_FILES.project)),
        readJson(join(r.dir, CARD)) as Promise<{ videoSec?: unknown; exportedAt?: unknown } | null>,
        stat(join(r.dir, POSTER)).catch(() => null)
      ])
      return {
        ...r,
        title: projectTitle(project),
        poster: poster ? `${mediaUrlFor(join(r.dir, POSTER))}?${Math.round(poster.mtimeMs)}` : null,
        videoSec: typeof card?.videoSec === 'number' ? card.videoSec : null,
        exportedAt: typeof card?.exportedAt === 'string' ? card.exportedAt : null
      }
    })
  )
  return items.reverse() // newest first
}

/** A plain frame of the video, until the editor has made a nicer one. */
export async function makePoster(ffmpeg: string, dir: string, manifest: RecordingManifest): Promise<void> {
  const out = join(dir, POSTER)
  if (existsSync(out)) return
  const tmp = join(dir, 'poster.tmp.jpg')
  try {
    await run(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-ss', (manifest.durationSec * 0.4).toFixed(2), '-i', join(dir, manifest.files.video),
        '-frames:v', '1', '-vf', "scale='min(960,iw)':-2", '-q:v', '4', tmp],
      { windowsHide: true }
    )
    await rename(tmp, out)
  } catch (e) {
    console.error('poster:', e)
    await rm(tmp, { force: true })
  }
}

export async function savePoster(dir: string, jpeg: Uint8Array, videoSec: number): Promise<void> {
  const isJpeg = jpeg instanceof Uint8Array && jpeg.length < 4e6 && jpeg[0] === 0xff && jpeg[1] === 0xd8
  if (!isJpeg) throw new Error('not a picture')
  await replaceFile(join(dir, POSTER), jpeg)
  await noteOnCard(dir, { videoSec })
}

/** A finished video was made from it. */
export const noteExport = (dir: string, at = new Date()): Promise<void> => noteOnCard(dir, { exportedAt: at.toISOString() })

let lastNote: Promise<unknown> = Promise.resolve()
/** One after the other: an export can end while the editor saves its picture. */
function noteOnCard(dir: string, facts: { videoSec?: number; exportedAt?: string }): Promise<void> {
  const next = lastNote.then(async () => {
    const card = await readJson(join(dir, CARD))
    await replaceFile(join(dir, CARD), JSON.stringify({ ...(typeof card === 'object' ? card : null), ...facts }) + '\n')
  })
  lastNote = next.catch(() => undefined)
  return next
}

export const IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'webp']

/** Keep a copy of the user's background with the recording, so that moving the original breaks nothing. */
export async function adoptBackground(dir: string, from: string): Promise<string> {
  const ext = extname(from).toLowerCase().replace('.jpeg', '.jpg')
  if (!IMAGE_TYPES.includes(ext.slice(1))) throw new Error('Choose a PNG, JPG or WebP picture.')
  const name = `background-${Date.now()}${ext}`
  await copyFile(from, join(dir, name))
  return name
}
