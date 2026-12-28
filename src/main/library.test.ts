import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteExport, savePoster } from './library'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'zoomies-library-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))

const card = async (): Promise<unknown> => JSON.parse(await readFile(join(dir, 'card.json'), 'utf8'))
const jpeg = new Uint8Array([0xff, 0xd8, 0xff])

describe('what is noted on the card of a recording', () => {
  it('keeps the length and the export, also when both are noted at once', async () => {
    await Promise.all([savePoster(dir, jpeg, 12), noteExport(dir, new Date('2026-12-28T10:00:00Z'))])
    await savePoster(dir, jpeg, 15)
    expect(await card()).toEqual({ videoSec: 15, exportedAt: '2026-12-28T10:00:00.000Z' })
  })
})
