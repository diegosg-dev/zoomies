import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./media', () => ({ mediaUrlFor: (p: string) => p }))
import { shortOf } from '../shared/edit/short'
import { effectiveTimeline } from '../shared/edit/cuts'
import { listRecordings } from '../shared/recorder/session'
import { readRecordingMeta, writeRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { defaultProjectFile, type ProjectFile } from '../shared/recording/types'
import { makeShort, makeVersion } from './shorts'

let root: string
let from: string
const project: ProjectFile = {
  ...defaultProjectFile(), title: 'Long', cuts: [{ start: 12, end: 13 }], hidden: [{ id: 'hide-1', start: 0, end: 60, x: 1, y: 2, w: 30, h: 40 }],
  overlays: [{ id: 'top-1', start: 11, end: 14, file: 'chart.png', kind: 'image', width: 8, height: 4 }, { id: 'top-2', start: 30, end: 31, file: 'gone.png', kind: 'image', width: 8, height: 4 }],
  chapters: [{ at: 0, title: 'A' }], comments: [{ id: 'c-1', start: 3, text: 'Hm' }], captions: { enabled: false, segments: [{ id: 'cap-0', startSec: 11, endSec: 12, text: 'Hi', words: null }] }
}
const meta: RecordingMeta = {
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00.000Z', durationSec: 60, status: 'complete', screen: { width: 1280, height: 720, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 11, type: 'click', x: 5, y: 5, button: 'left' }] },
  project
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'zoomies-short-'))
  from = join(root, 'rec-1')
  mkdirSync(from)
  await writeRecordingMeta(from, meta)
  for (const f of ['video.mp4', 'mic.wav', 'chart.png', 'ai-undo.json', 'pauses.json']) writeFileSync(join(from, f), f)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('a short', () => {
  it('has only its parts, upright, with captions, and what is hidden stays hidden', () => {
    const p = sanitizeProject(shortOf(project, [{ start: 30, end: 40 }, { start: 10, end: 20 }], 'Best part'))
    expect(p).toMatchObject({ title: 'Best part', aspect: '9:16', trim: { start: 10, end: 40 }, cuts: [{ start: 12, end: 13 }, { start: 20, end: 30 }], hidden: project.hidden, captions: { enabled: true } })
    expect(p.chapters ?? p.comments).toBeUndefined()
    expect(effectiveTimeline([], p, 60)!.durationNew).toBeCloseTo(19, 3)
  })

  it('is a recording of its own that shares the large files and leaves the long one alone', async () => {
    const before = Object.fromEntries(readdirSync(from).map((f) => [f, readFileSync(join(from, f), 'utf8')]))
    const short = sanitizeProject(shortOf(project, [{ start: 10, end: 20 }], 'Best part'))
    const now = new Date('2026-12-28T10:00:00Z')
    const dir = await makeShort(root, from, meta, short, now)
    const again = await makeShort(root, from, meta, short, now)
    expect([dir, again]).toEqual([join(root, 'rec-1-short-1'), join(root, 'rec-1-short-2')])
    expect(readdirSync(dir).sort()).toEqual(['chart.png', 'events.json', 'mic.wav', 'project.json', 'recording.json', 'video.mp4'])
    expect(statSync(join(dir, 'video.mp4')).ino).toBe(statSync(join(from, 'video.mp4')).ino)
    expect(statSync(join(dir, 'events.json')).ino).not.toBe(statSync(join(from, 'events.json')).ino)
    expect(await readRecordingMeta(dir)).toEqual({ ...meta, manifest: { ...meta.manifest, createdAt: now.toISOString() }, project: short })
    expect((await listRecordings(root)).map((r) => r.dir)).toHaveLength(3)
    rmSync(dir, { recursive: true })
    expect(Object.fromEntries(readdirSync(from).map((f) => [f, readFileSync(join(from, f), 'utf8')]))).toEqual(before)
  })

  it('leaves nothing behind when it cannot be made', async () => {
    rmSync(join(from, 'mic.wav'))
    await expect(makeShort(root, from, meta, project)).rejects.toThrow('ENOENT')
    expect(existsSync(join(root, 'rec-1-short-1'))).toBe(false)
  })

  it('has a sister: another version of the whole recording with the same edits', async () => {
    const dir = await makeVersion(root, from, meta, 'Long, calmer')
    expect(dir).toBe(join(root, 'rec-1-version-1'))
    const { comments: _, ...kept } = project
    expect((await readRecordingMeta(dir)).project).toEqual(sanitizeProject({ ...kept, title: 'Long, calmer' }))
    expect(statSync(join(dir, 'video.mp4')).ino).toBe(statSync(join(from, 'video.mp4')).ino)
  })
})
