import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatLatestYml, type UpdateStatus } from '../shared/update'
import { RELEASES, Updater, updateSourceOr } from './updater'

const dirs: string[] = []
const makeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'zoomies-updater-test-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const sha512Base64 = (buf: Buffer): string => createHash('sha512').update(buf).digest('base64')

describe('updateSourceOr', () => {
  it('uses the build folder by itself, but never over a choice, and the public releases when it is missing', () => {
    const built = makeDir()
    expect(updateSourceOr(null, built)).toBe(built)
    expect(updateSourceOr('diegosg-dev/zoomies-releases', built)).toBe('diegosg-dev/zoomies-releases')
    expect(updateSourceOr(null, join(built, 'gone'))).toBe(RELEASES)
    expect(updateSourceOr(null, null)).toBe(RELEASES)
  })
})

describe('Updater', () => {
  it('stages a newer verified installer from a local folder, cleans old versions, and installs on quit', async () => {
    const feed = makeDir()
    const cache = makeDir()
    const stale = join(cache, 'Zoomies-Setup-0.13.0.exe')
    writeFileSync(stale, 'old')
    writeFileSync(join(cache, 'Zoomies-Setup-0.14.0.exe.part'), 'leftover')

    const payload = Buffer.from('fake-nsis-installer-0.14.0')
    writeFileSync(join(feed, 'Zoomies-Setup-0.14.0.exe'), payload)
    writeFileSync(
      join(feed, 'latest.yml'),
      formatLatestYml({
        version: '0.14.0',
        fileName: 'Zoomies-Setup-0.14.0.exe',
        sha512: sha512Base64(payload),
        size: payload.length,
        releaseDate: '2026-12-25T18:00:00.000Z'
      })
    )

    const statuses: UpdateStatus[] = []
    const quit = vi.fn()
    const spawnInstaller = vi.fn()
    let busy: string | null = 'Finish the recording first.'
    const updater = new Updater({
      currentVersion: '0.13.1',
      cacheDir: cache,
      getSource: () => feed,
      canInstall: () => busy,
      autoInstallOnQuit: () => false,
      quit,
      onStatus: (s) => statuses.push(s),
      spawnInstaller
    })

    const res = await updater.check(true)
    expect(res.phase).toBe('ready')
    if (res.phase !== 'ready') throw new Error('expected ready')
    expect(res.version).toBe('0.14.0')
    expect(existsSync(res.installerPath)).toBe(true)
    expect(existsSync(stale)).toBe(false)
    expect(statuses.some((s) => s.phase === 'checking')).toBe(true)
    expect(statuses.some((s) => s.phase === 'downloading')).toBe(true)

    expect(() => updater.installNow()).toThrow('Finish the recording first.')
    busy = null
    updater.installNow()
    expect(quit).toHaveBeenCalledTimes(1)
    expect(updater.onWillQuit()).toBe(true)
    expect(spawnInstaller).toHaveBeenCalledWith(res.installerPath, ['/S', '--updated', '--force-run'])
    expect(updater.onWillQuit()).toBe(false)
  })

  it('finds a setup executable in a folder even without latest.yml and installs quietly on close', async () => {
    const feed = makeDir()
    const cache = makeDir()
    writeFileSync(join(feed, 'Zoomies-Setup-0.13.5.exe'), 'installer')
    const spawnInstaller = vi.fn()
    const updater = new Updater({
      currentVersion: '0.13.1',
      cacheDir: cache,
      getSource: () => feed,
      canInstall: () => null,
      autoInstallOnQuit: () => true,
      quit: () => undefined,
      onStatus: () => undefined,
      spawnInstaller
    })

    const res = await updater.check(false)
    expect(res.phase).toBe('ready')
    expect(updater.onWillQuit()).toBe(true)
    expect(spawnInstaller).toHaveBeenCalledWith(join(cache, 'Zoomies-Setup-0.13.5.exe'), ['/S', '--updated'])
  })

  it('downloads from HTTPS, verifies sha512, and rejects tampered payloads', async () => {
    const cache = makeDir()
    const payload = Buffer.from('remote-installer-bytes')
    const goodYml = formatLatestYml({
      version: '0.15.0',
      fileName: 'Zoomies-Setup-0.15.0.exe',
      sha512: sha512Base64(payload),
      size: payload.length,
      releaseDate: '2026-12-25T18:00:00.000Z'
    })
    let corrupt = true
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/latest.yml')) return new Response(goodYml, { status: 200 })
      const body = corrupt ? Buffer.from('tampered') : payload
      return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
    }
    const updater = new Updater({
      currentVersion: '0.13.1',
      cacheDir: cache,
      getSource: () => 'diegosg-dev/zoomies-releases',
      canInstall: () => null,
      autoInstallOnQuit: () => false,
      quit: () => undefined,
      onStatus: () => undefined,
      fetchImpl: fakeFetch
    })

    const bad = await updater.check(true)
    expect(bad).toEqual({ phase: 'error', message: 'The downloaded update failed verification.' })
    expect(existsSync(join(cache, 'Zoomies-Setup-0.15.0.exe'))).toBe(false)

    corrupt = false
    const ok = await updater.check(true)
    expect(ok.phase).toBe('ready')
  })

  it('reports up-to-date when remote version is not newer and resets on syncSource', async () => {
    const feed = makeDir()
    const cache = makeDir()
    writeFileSync(join(feed, 'Zoomies-Setup-0.13.1.exe'), 'same')
    let source: string | null = feed
    const updater = new Updater({
      currentVersion: '0.13.1',
      cacheDir: cache,
      getSource: () => source,
      canInstall: () => null,
      autoInstallOnQuit: () => false,
      quit: () => undefined,
      onStatus: () => undefined
    })

    const res = await updater.check(true)
    expect(res.phase).toBe('up-to-date')
    source = null
    expect(updater.syncSource()).toEqual({ phase: 'idle', source: null })
    expect(await updater.check(false)).toEqual({ phase: 'idle', source: null })
    expect((await updater.check(true)).phase).toBe('error')
  })
})
