import { watch, type FSWatcher } from 'node:fs'
import { copyFile, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { AI_FILES, guideFor } from '../shared/ai/guide'
import type { Overview } from '../shared/ai/overview'
import { RECORDING_FILES } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { defaultProjectFile, type ProjectFile } from '../shared/recording/types'
import { replaceFile, writeProject } from './library'

/** a program may write a file in several steps */
const SETTLE_MS = 200
/** still not readable after this: it is not half written, it is broken */
const BROKEN_MS = 3000

export interface OutsideChange {
  dir: string
  /** null = what is there now cannot be read */
  project: ProjectFile | null
  /** what was done, where that is known */
  note?: string
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** A project from outside. An empty or foreign object would silently throw away every edit, so it does not count. */
export function readOutside(text: string): { project: ProjectFile; clean: boolean } | null {
  try {
    const raw = JSON.parse(text) as Partial<ProjectFile> | null
    if (typeof raw !== 'object' || raw === null || raw.version !== 1 || !Array.isArray(raw.zooms)) return null
    const project = sanitizeProject(raw)
    return { project, clean: same(project, raw) }
  } catch {
    return null
  }
}

/** If another program left a project.json that is not JSON, the recording would never open again: put it aside. */
export async function rescueProject(dir: string): Promise<void> {
  const path = join(dir, RECORDING_FILES.project)
  try {
    JSON.parse(await readFile(path, 'utf8'))
  } catch (e) {
    if (!(e instanceof SyntaxError)) return // missing or locked: opening it says so
    const before = readOutside(await readFile(join(dir, AI_FILES.before), 'utf8').catch(() => ''))
    await rename(path, join(dir, 'project.broken.json'))
    await writeProject(dir, before?.project ?? defaultProjectFile())
  }
}

/**
 * project.json of the recording that is open. Other programs may edit it too:
 * their change is handed on, and what Zoomies understood of it is written back.
 */
export class ProjectFileWatch {
  private dir: string | null = null
  private known: ProjectFile | null = null
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private brokenSince: number | null = null
  private told = false
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly changed: (c: OutsideChange) => void,
    /** a program is helping, so the overview has to stay true */
    private readonly overview: (dir: string, project: ProjectFile) => Promise<Overview>
  ) {}

  /** One thing after another, so that a change from outside cannot slip in between reading and writing. */
  private next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work)
    this.queue = done.catch(() => undefined)
    return done
  }

  open(dir: string, project: ProjectFile): Promise<void> {
    return this.next(async () => {
      await this.leave()
      this.dir = dir
      this.known = project
      this.watcher = watch(dir, (_e, name) => {
        if (name === null || name === RECORDING_FILES.project) this.soon()
      })
      this.watcher.on('error', (e) => console.error('watching the recording:', e))
    })
  }

  close(): Promise<void> {
    return this.next(() => this.leave())
  }

  /** Zoomies' own way to save. */
  save(dir: string, project: ProjectFile): Promise<void> {
    return this.next(async () => {
      if (dir === this.dir) this.known = project
      await writeProject(dir, project)
      await this.refresh(dir, project)
    })
  }

  /** A change by a program that asked Zoomies for it, based on what is there at that moment. Returns what was saved. */
  change(dir: string, act: (now: ProjectFile) => ProjectFile, note: string): Promise<ProjectFile> {
    return this.next(async () => {
      const found = readOutside(await readFile(join(dir, RECORDING_FILES.project), 'utf8'))
      if (!found) throw new Error('The edits of this recording cannot be read right now. Try again in a moment.')
      const project = sanitizeProject(act(found.project)) // in the form it is read again, or it would look like news
      await writeProject(dir, project)
      if (dir === this.dir) this.known = project
      await this.refresh(dir, project)
      if (dir === this.dir) this.changed({ dir, project, note })
      return project
    })
  }

  /** the folder of the recording that is open */
  get openDir(): string | null {
    return this.dir
  }

  /** Put guide and overview into the folder, for a program that is asked to help. */
  prepare(dir: string, project: ProjectFile, ffmpeg: string, command: string): Promise<void> {
    return this.next(async () => {
      const overview = await this.overview(dir, project)
      await replaceFile(join(dir, AI_FILES.guide), guideFor(ffmpeg, command))
      await copyFile(join(dir, RECORDING_FILES.project), join(dir, AI_FILES.before))
      await replaceFile(join(dir, AI_FILES.overview), JSON.stringify(overview, null, 1) + '\n')
    })
  }

  private async refresh(dir: string, project: ProjectFile): Promise<void> {
    const path = join(dir, AI_FILES.overview)
    try {
      await readFile(path) // only where somebody asked for it
      await replaceFile(path, JSON.stringify(await this.overview(dir, project), null, 1) + '\n')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('overview:', e)
    }
  }

  private soon(ms = SETTLE_MS): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.next(() => this.look()), ms)
  }

  private async look(): Promise<void> {
    const { dir } = this
    if (!dir) return
    const text = await readFile(join(dir, RECORDING_FILES.project), 'utf8').catch(() => '')
    const found = readOutside(text)
    if (!found) {
      this.brokenSince ??= Date.now()
      if (Date.now() - this.brokenSince < BROKEN_MS) return this.soon(500)
      if (!this.told) this.changed({ dir, project: null })
      this.told = true
      return
    }
    this.brokenSince = null
    this.told = false
    const news = !same(found.project, this.known)
    this.known = found.project
    if (!found.clean) await writeProject(dir, found.project)
    if (news) {
      await this.refresh(dir, found.project)
      this.changed({ dir, project: found.project })
    }
  }

  private async leave(): Promise<void> {
    const { dir, known } = this
    this.watcher?.close()
    if (this.timer) clearTimeout(this.timer)
    this.watcher = this.timer = this.dir = this.known = this.brokenSince = null
    this.told = false
    if (!dir || !known) return
    // a file nobody can read would keep the recording from ever opening again
    const text = await readFile(join(dir, RECORDING_FILES.project), 'utf8').catch(() => null)
    if (text !== null && !readOutside(text)) await writeProject(dir, known)
  }
}
