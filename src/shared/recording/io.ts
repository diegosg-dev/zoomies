import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateEvents } from './events'
import type { EventsFile, ProjectFile, RecordingManifest } from './types'

/**
 * A recording is a folder: raw video without the cursor drawn in, separate mic
 * and system audio, optional webcam, `events.json`, plus `recording.json`
 * (manifest) and `project.json` (all edits).
 */
export const RECORDING_FILES = {
  manifest: 'recording.json',
  events: 'events.json',
  project: 'project.json',
  video: 'video.mp4',
  micAudio: 'mic.wav',
  systemAudio: 'system.wav',
  webcam: 'webcam.mp4'
} as const

export interface RecordingMeta {
  manifest: RecordingManifest
  events: EventsFile
  project: ProjectFile
}

const writeJson = async (path: string, value: unknown): Promise<void> =>
  writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8')

export async function writeRecordingMeta(dir: string, meta: RecordingMeta): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeJson(join(dir, RECORDING_FILES.manifest), meta.manifest)
  await writeJson(join(dir, RECORDING_FILES.events), meta.events)
  await writeJson(join(dir, RECORDING_FILES.project), meta.project)
}

const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T

export async function readRecordingMeta(dir: string): Promise<RecordingMeta> {
  const manifest = await readJson<RecordingManifest>(join(dir, RECORDING_FILES.manifest))
  const events = await readJson<EventsFile>(join(dir, RECORDING_FILES.events))
  const project = await readJson<ProjectFile>(join(dir, RECORDING_FILES.project))
  const errors = validateEvents(events.events, manifest.durationSec)
  if (errors.length > 0) throw new Error(`invalid ${RECORDING_FILES.events}: ${errors.join('; ')}`)
  return { manifest, events, project }
}
