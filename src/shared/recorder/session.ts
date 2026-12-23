import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CaptureMarks, CaptureSettings, Recorder } from '../capture/capture'
import { RECORDING_FILES } from '../recording/io'
import type { RecordingMeta } from '../recording/io'
import type { RecordingManifest } from '../recording/types'
import { finalizeCapture } from './finalize'

export interface RecordingInfo {
  dir: string
  manifest: RecordingManifest
}

const readManifest = async (dir: string): Promise<RecordingManifest | null> => {
  try {
    return JSON.parse(await readFile(join(dir, RECORDING_FILES.manifest), 'utf8')) as RecordingManifest
  } catch {
    return null
  }
}

const scanRoot = async (root: string): Promise<RecordingInfo[]> => {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out: RecordingInfo[] = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const dir = join(root, e.name)
    const manifest = await readManifest(dir)
    if (manifest) out.push({ dir, manifest })
  }
  return out.sort((a, b) => a.manifest.createdAt.localeCompare(b.manifest.createdAt))
}

/** Finished recordings (anything not marked 'recording'). */
export async function listRecordings(root: string): Promise<RecordingInfo[]> {
  return (await scanRoot(root)).filter((r) => r.manifest.status !== 'recording')
}

/** Partial recordings left behind by a crash (manifest still says 'recording'). */
export async function findRecoverableRecordings(root: string): Promise<RecordingInfo[]> {
  return (await scanRoot(root)).filter((r) => r.manifest.status === 'recording')
}

/**
 * Rebuild a recording that was interrupted by a crash from what had been
 * written until then. Fails with a readable reason when nothing usable exists,
 * rather than listing an empty folder as a recording.
 */
export const recoverRecording = finalizeCapture

export interface SessionDeps {
  recorderFactory: () => Recorder
  recordingsRoot: string
  now?: () => Date
}

/**
 * Owns the single active recording. start() leaves a partial folder on disk
 * immediately (crash-safe); stop() clears the active state BEFORE finalizing,
 * so a crash during stop still leaves a recoverable partial.
 */
export class RecorderSession {
  private recorder: Recorder | null = null
  private currentDir: string | null = null

  constructor(private readonly deps: SessionDeps) {}

  get recording(): boolean {
    return this.recorder !== null
  }

  get activeDir(): string | null {
    return this.currentDir
  }

  async start(settings: Omit<CaptureSettings, 'outDir'>): Promise<string> {
    if (this.recorder) throw new Error('a recording is already in progress')
    const stamp = (this.deps.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
    const dir = join(this.deps.recordingsRoot, `rec-${stamp}`)
    const recorder = this.deps.recorderFactory()
    await recorder.start({ ...settings, outDir: dir })
    this.recorder = recorder
    this.currentDir = dir
    return dir
  }

  async mark(marks: CaptureMarks): Promise<void> {
    await this.recorder?.mark(marks)
  }

  /** Stop and delete the running recording. */
  async discard(): Promise<void> {
    const recorder = this.recorder
    this.recorder = null
    this.currentDir = null
    await recorder?.discard()
  }

  /** `endAtMs` (wall clock) leaves out what happened after it, e.g. reaching for the stop button. */
  async stop(endAtMs?: number): Promise<RecordingMeta> {
    if (!this.recorder) throw new Error('no recording in progress')
    const recorder = this.recorder
    this.recorder = null
    this.currentDir = null
    return recorder.stop(endAtMs)
  }
}
