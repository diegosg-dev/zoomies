import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  findSetupExe,
  formatLatestYml,
  normalizeUpdateSource,
  parseLatestYml,
  parseUpdateSource,
  resolveAssetUrl
} from './update'
import { resolveLocalAsset } from '../main/updater'

describe('compareVersions', () => {
  it('compares numeric parts and pre-releases', () => {
    expect(compareVersions('0.13.2', '0.13.1')).toBe(1)
    expect(compareVersions('0.13.10', '0.13.2')).toBe(1)
    expect(compareVersions('v0.14.0', '0.13.1')).toBe(1)
    expect(compareVersions('0.13.1', '0.13.1')).toBe(0)
    expect(compareVersions('0.14.0-beta.1', '0.14.0')).toBe(-1)
    expect(compareVersions('0.14.0-beta.2', '0.14.0-beta.10')).toBe(-1)
  })
})

describe('parseUpdateSource', () => {
  it('recognizes GitHub repos, web addresses, and folders', () => {
    expect(parseUpdateSource('diegosg-dev/zoomies-releases')).toEqual({
      kind: 'github',
      repo: 'diegosg-dev/zoomies-releases',
      manifestUrl: 'https://github.com/diegosg-dev/zoomies-releases/releases/latest/download/latest.yml',
      baseUrl: 'https://github.com/diegosg-dev/zoomies-releases/releases/latest/download'
    })
    expect(parseUpdateSource('https://github.com/diegosg-dev/zoomies-releases/releases')).toEqual({
      kind: 'github',
      repo: 'diegosg-dev/zoomies-releases',
      manifestUrl: 'https://github.com/diegosg-dev/zoomies-releases/releases/latest/download/latest.yml',
      baseUrl: 'https://github.com/diegosg-dev/zoomies-releases/releases/latest/download'
    })
    expect(parseUpdateSource('https://updates.zoomies.app/win/')).toEqual({
      kind: 'url',
      manifestUrl: 'https://updates.zoomies.app/win/latest.yml',
      baseUrl: 'https://updates.zoomies.app/win'
    })
    expect(parseUpdateSource('https://updates.zoomies.app/win/latest.yml')).toEqual({
      kind: 'url',
      manifestUrl: 'https://updates.zoomies.app/win/latest.yml',
      baseUrl: 'https://updates.zoomies.app/win'
    })
    expect(parseUpdateSource('C:\\Users\\diego\\zoomies\\dist')).toEqual({
      kind: 'folder',
      dir: 'C:\\Users\\diego\\zoomies\\dist'
    })
    expect(normalizeUpdateSource('   ')).toBeNull()
    expect(normalizeUpdateSource('not-a-source')).toBeNull()
  })
})

describe('latest.yml parsing and formatting', () => {
  it('round-trips manifests and reads files list entries', () => {
    const raw = formatLatestYml({
      version: '0.14.0',
      fileName: 'Zoomies-Setup-0.14.0.exe',
      sha512: 'abc123==',
      size: 123456,
      releaseDate: '2026-12-25T18:00:00.000Z'
    })
    expect(parseLatestYml(raw)).toEqual({
      version: '0.14.0',
      path: 'Zoomies-Setup-0.14.0.exe',
      sha512: 'abc123==',
      size: 123456
    })
    expect(parseLatestYml('version: 0.14.0\nfiles:\n  - url: setup.exe\n    sha512: xyz\n    size: 42\n')).toEqual({
      version: '0.14.0',
      path: 'setup.exe',
      sha512: 'xyz',
      size: 42
    })
    expect(parseLatestYml('version: nope\npath: setup.exe\n')).toBeNull()
  })

  it('finds the highest setup executable in a directory', () => {
    expect(findSetupExe(['latest.yml', 'Zoomies-Setup-0.13.1.exe', 'Zoomies-Setup-0.13.10.exe', 'Zoomies-Setup-0.13.2.exe']))
      .toEqual({ version: '0.13.10', file: 'Zoomies-Setup-0.13.10.exe' })
    expect(findSetupExe(['README.md'])).toBeNull()
  })
})

describe('asset safety', () => {
  it('rejects cross-origin, downgraded, and escaping paths', () => {
    expect(resolveAssetUrl('https://updates.zoomies.app/win', 'Zoomies-Setup-0.14.0.exe'))
      .toBe('https://updates.zoomies.app/win/Zoomies-Setup-0.14.0.exe')
    expect(() => resolveAssetUrl('https://updates.zoomies.app/win', 'https://evil.example/a.exe')).toThrow()
    expect(() => resolveAssetUrl('https://updates.zoomies.app/win', 'http://updates.zoomies.app/a.exe')).toThrow()

    const root = join(process.cwd(), 'dist')
    expect(resolveLocalAsset(root, 'Zoomies-Setup-0.14.0.exe')).toBe(join(root, 'Zoomies-Setup-0.14.0.exe'))
    expect(() => resolveLocalAsset(root, '..\\secret.exe')).toThrow()
  })
})
