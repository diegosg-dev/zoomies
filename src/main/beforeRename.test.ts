import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dataFolderBeforeRename, exportsFolderNow } from './beforeRename'

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'zoomies-rename-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('coming from PunchIn', () => {
  it('keeps the old data folder only when it has recordings', () => {
    expect(dataFolderBeforeRename(dir)).toBeNull()
    mkdirSync(join(dir, 'punchin'))
    expect(dataFolderBeforeRename(dir)).toBeNull()
    mkdirSync(join(dir, 'punchin', 'recordings'))
    expect(dataFolderBeforeRename(dir)).toBe(join(dir, 'punchin'))
  })

  it('moves new videos to the new name, but never away from a folder in use or one the user picked', () => {
    const old = join(dir, 'PunchIn')
    expect(exportsFolderNow(old, dir)).toBe(join(dir, 'Zoomies'))
    expect(exportsFolderNow(join(dir, 'mine'), dir)).toBe(join(dir, 'mine'))
    mkdirSync(old)
    expect(exportsFolderNow(old, dir)).toBe(old)
  })
})
