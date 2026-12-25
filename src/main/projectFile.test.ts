import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./media', () => ({ mediaUrlFor: (p: string) => p }))
import type { Overview } from '../shared/ai/overview'
import { defaultProjectFile, type ProjectFile } from '../shared/recording/types'
import { ProjectFileWatch, readOutside, rescueProject, type OutsideChange } from './projectFile'

let dir: string
let watch: ProjectFileWatch
let changes: OutsideChange[]
const at = (name: string): string => join(dir, name)
const onDisk = (name = 'project.json'): ProjectFile => JSON.parse(readFileSync(at(name), 'utf8')) as ProjectFile
const write = (p: unknown): void => writeFileSync(at('project.json'), typeof p === 'string' ? p : JSON.stringify(p))
const cut = (start: number): ProjectFile => ({ ...defaultProjectFile(), cuts: [{ start, end: start + 1 }] })
const settled = (ms = 600): Promise<void> => new Promise((r) => setTimeout(r, ms))

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zoomies-project-'))
  changes = []
  write(defaultProjectFile())
  watch = new ProjectFileWatch((c) => changes.push(c), async (_d, p) => ({ cuts: p.cuts ?? [] }) as unknown as Overview)
  await watch.open(dir, defaultProjectFile())
})
afterEach(async () => {
  await watch.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('ProjectFileWatch', () => {
  it('hands on what another program changed, once, and nothing Zoomies saved itself', async () => {
    await watch.save(dir, cut(1))
    await settled()
    expect(changes).toEqual([])
    write(cut(5))
    await vi.waitFor(() => expect(changes).toEqual([{ dir, project: cut(5) }]), 3000)
    await settled()
    expect(changes).toHaveLength(1)
  })

  it('writes back what it understood, and keeps the overview true', async () => {
    await watch.prepare(dir, defaultProjectFile(), 'ffmpeg', 'zoomies.cmd')
    expect(readFileSync(at('FOR-AI.md'), 'utf8')).toContain('project.json')
    write({ ...cut(3), nonsense: true, zoomStrength: 99 })
    await vi.waitFor(() => expect(changes).toHaveLength(1), 3000)
    expect(onDisk()).toEqual({ ...cut(3), zoomStrength: 2 })
    expect(onDisk('overview.json')).toEqual({ cuts: [{ start: 3, end: 4 }] })
    expect(onDisk('project.before-ai.json')).toEqual(defaultProjectFile())
    await watch.save(dir, cut(8))
    expect(onDisk('overview.json')).toEqual({ cuts: [{ start: 8, end: 9 }] })
  })

  it('changes what is there at that moment, tells the editor once, and nothing when it is refused', async () => {
    await watch.save(dir, cut(1))
    const saving = watch.save(dir, cut(2))
    await watch.change(dir, (now) => ({ ...now, title: `begins at ${now.cuts![0]!.start}` }), 'Claude Code: title')
    await saving
    const after = { ...cut(2), title: 'begins at 2' }
    expect(onDisk()).toEqual(after)
    await expect(watch.change(dir, () => { throw new Error('no') }, '')).rejects.toThrow('no')
    await settled()
    expect(changes).toEqual([{ dir, project: after, note: 'Claude Code: title' }])
    expect(onDisk()).toEqual(after)
  })

  it('waits while a file is half written, and reads it when it is whole', async () => {
    const whole = JSON.stringify(cut(2))
    write(whole.slice(0, 40))
    await settled()
    expect(changes).toEqual([])
    write(whole)
    await vi.waitFor(() => expect(changes).toEqual([{ dir, project: cut(2) }]), 3000)
  })

  it('says so when it stays unreadable, and leaves a readable file behind', async () => {
    await watch.save(dir, cut(7))
    write('{ "version": 1, "zooms": [')
    await vi.waitFor(() => expect(changes).toEqual([{ dir, project: null }]), 8000)
    await watch.close()
    expect(onDisk()).toEqual(cut(7))
  })

  it('does not take an empty object for a wish to lose every edit', () => {
    expect(readOutside('{}')).toBeNull()
    expect(readOutside('null')).toBeNull()
    expect(readOutside(JSON.stringify(cut(1)))).toEqual({ project: cut(1), clean: true })
  })

  it('opens a recording whose edits were broken while Zoomies was closed', async () => {
    await watch.prepare(dir, defaultProjectFile(), 'ffmpeg', 'zoomies.cmd')
    await watch.close()
    write('oops')
    await rescueProject(dir)
    expect(onDisk()).toEqual(defaultProjectFile())
    expect(readFileSync(at('project.broken.json'), 'utf8')).toBe('oops')
    const before = readFileSync(at('project.json'), 'utf8')
    await rescueProject(dir)
    expect(readFileSync(at('project.json'), 'utf8')).toBe(before)
  })
})
