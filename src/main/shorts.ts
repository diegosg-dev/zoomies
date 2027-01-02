import { constants } from 'node:fs'
import { copyFile, link, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { RECORDING_FILES, type RecordingMeta } from '../shared/recording/io'
import type { ProjectFile } from '../shared/recording/types'
import { writeProject } from './library'

/** The same bytes under a second name take no room; not every disk can do that. */
const share = (from: string, to: string): Promise<void> => link(from, to).catch(() => copyFile(from, to, constants.COPYFILE_EXCL))
const exists = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'EEXIST'
const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** A folder that nobody has yet. */
async function newFolder(root: string, name: string, kind: 'short' | 'version'): Promise<string> {
  for (let n = 1; ; n++) {
    const dir = join(root, `${name}-${kind}-${n}`)
    try {
      await mkdir(dir)
      return dir
    } catch (e) {
      if (!exists(e)) throw e
    }
  }
}

/**
 * A recording of its own that shows parts of another one, so that both can be edited, exported and deleted without the
 * other. Finished recordings never change, so the two can share the large files. The manifest comes last: without it, the
 * folder is no recording.
 */
export async function makeShort(root: string, from: string, { manifest }: RecordingMeta, project: ProjectFile, now = new Date(), kind: 'short' | 'version' = 'short'): Promise<string> {
  const { files } = manifest
  const dir = await newFolder(root, basename(from), kind)
  try {
    for (const f of [files.video, files.micAudio, files.systemAudio, files.webcam]) if (f) await share(join(from, f), join(dir, f))
    // these can be written again, which must not reach the other recording
    for (const f of [files.events, files.speechScript]) if (f) await copyFile(join(from, f), join(dir, f))
    await copyFile(join(from, RECORDING_FILES.layout), join(dir, RECORDING_FILES.layout)).catch((e: unknown) => { if (!missing(e)) throw e })
    const added = new Set([...(project.overlays ?? []).map((o) => o.file), ...(project.background.image ? [project.background.image] : []), ...(project.narration ? [project.narration.file] : [])])
    // one that was deleted is missing in the long video, too
    for (const f of added) await copyFile(join(from, f), join(dir, f)).catch((e: unknown) => { if (!missing(e)) throw e })
    await writeProject(dir, project)
    await writeFile(join(dir, RECORDING_FILES.manifest), JSON.stringify({ ...manifest, createdAt: now.toISOString() }, null, 2) + '\n')
    return dir
  } catch (e) {
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}

/** All of a recording once more with the same edits, to try something else without losing what is there. */
export const makeVersion = (root: string, from: string, meta: RecordingMeta, title: string, now = new Date()): Promise<string> => {
  // what the user wants changed is about the one they were looking at
  const { comments: _, ...project } = meta.project
  return makeShort(root, from, meta, { ...project, title }, now, 'version')
}
