import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecordingMeta } from '../shared/recording/io'

const planCuts = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({}))
vi.mock('../shared/render/finish', () => ({ planCuts }))

let dir = ''
const meta = (createdAt = 'a'): RecordingMeta => ({ manifest: { createdAt, durationSec: 60 } }) as RecordingMeta
/** as after a restart: nothing is remembered */
const fresh = async (): Promise<typeof import('./exporter')> => {
  vi.resetModules()
  return import('./exporter')
}

describe('cutsOf', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-pauses-'))
    planCuts.mockReset().mockResolvedValue({ cuts: [{ start: 1, end: 2 }] })
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('listens to a recording once, also after a restart', async () => {
    for (let i = 0; i < 3; i++) expect(await (await fresh()).cutsOf('ffmpeg', dir, meta())).toEqual([{ start: 1, end: 2 }])
    expect(planCuts).toHaveBeenCalledTimes(1)
  })

  it('remembers that there are none', async () => {
    planCuts.mockResolvedValue(null)
    for (let i = 0; i < 2; i++) expect(await (await fresh()).cutsOf('ffmpeg', dir, meta())).toEqual([])
    expect(planCuts).toHaveBeenCalledTimes(1)
  })

  it('listens again when what was saved is damaged, old or of another recording', async () => {
    await (await fresh()).cutsOf('ffmpeg', dir, meta())
    const path = join(dir, 'pauses.json')
    const good = JSON.parse(await readFile(path, 'utf8')) as object
    for (const bad of ['{"half', JSON.stringify({ ...good, version: 0 }), JSON.stringify({ ...good, pauses: [{ start: 3, end: null }] })]) {
      planCuts.mockClear()
      await writeFile(path, bad)
      expect(await (await fresh()).cutsOf('ffmpeg', dir, meta())).toEqual([{ start: 1, end: 2 }])
      expect(planCuts).toHaveBeenCalledTimes(1)
    }
    planCuts.mockClear()
    await (await fresh()).cutsOf('ffmpeg', dir, meta('another'))
    expect(planCuts).toHaveBeenCalledTimes(1)
  })
})
