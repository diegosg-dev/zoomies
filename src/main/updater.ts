import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  compareVersions,
  findSetupExe,
  parseLatestYml,
  parseUpdateSource,
  resolveAssetUrl,
  type UpdateManifest,
  type UpdateSource,
  type UpdateStatus
} from '../shared/update'

/** Resolve an installer path inside a local update directory, refusing anything outside it. */
export function resolveLocalAsset(dir: string, assetPath: string): string {
  const root = resolve(dir)
  // a backslash is an ordinary letter outside of Windows, and must not decide what is safe
  const target = resolve(root, assetPath.replaceAll('\\', '/'))
  if (target !== root && !target.startsWith(root + sep)) throw new Error('Update file points outside the chosen folder.')
  return target
}

/** The public releases of Zoomies. Must stay readable without signing in, or updates stop. */
export const RELEASES = 'diegosg-dev/zoomies'

/** Where to look: the user's choice first, else the folder this app was built into, if this computer has it, else the public releases. */
export function updateSourceOr(chosen: string | null, buildFolder: string | null): string {
  return chosen ?? (buildFolder && existsSync(buildFolder) ? buildFolder : RELEASES)
}

export interface UpdaterOptions {
  currentVersion: string
  cacheDir: string
  getSource: () => string | null
  /** Null when safe to update; otherwise a short reason why not (e.g. recording is running). */
  canInstall: () => string | null
  autoInstallOnQuit: () => boolean
  quit: () => void
  onStatus: (status: UpdateStatus) => void
  fetchImpl?: typeof fetch
  spawnInstaller?: (installerPath: string, args: string[]) => void
}

const sha512File = async (filePath: string): Promise<string> => {
  const hash = createHash('sha512')
  await new Promise<void>((resolve, reject) => {
    const s = createReadStream(filePath)
    s.on('data', (chunk) => hash.update(chunk))
    s.on('error', reject)
    s.on('end', () => resolve())
  })
  return hash.digest('base64')
}

const defaultSpawnInstaller = (installerPath: string, args: string[]): void => {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(installerPath, args, { detached: true, stdio: 'ignore', windowsHide: true, env })
  child.unref()
}

/**
 * Checks a local build folder, GitHub repo, or web feed for a newer Windows
 * installer, verifies its SHA-512 checksum, stages it, and applies it silently.
 */
export class Updater {
  private _status: UpdateStatus
  private inFlight: Promise<UpdateStatus> | null = null
  private pending: { installerPath: string; relaunch: boolean } | null = null
  private installed = false

  constructor(private readonly opts: UpdaterOptions) {
    this._status = { phase: 'idle', source: opts.getSource() }
  }

  get status(): UpdateStatus {
    return this._status
  }

  /** Refresh idle/error/up-to-date status when the user changes the update source. */
  syncSource(): UpdateStatus {
    if (this.inFlight || this._status.phase === 'downloading') return this._status
    return this.setStatus({ phase: 'idle', source: this.opts.getSource() })
  }

  private setStatus(next: UpdateStatus): UpdateStatus {
    this._status = next
    this.opts.onStatus(next)
    return next
  }

  /** Remove old staged installers (`<= currentVersion`) and leftover `.part` files. */
  async cleanCache(): Promise<void> {
    if (!existsSync(this.opts.cacheDir)) return
    const entries = await readdir(this.opts.cacheDir).catch(() => [])
    for (const name of entries) {
      if (name.endsWith('.part')) {
        await rm(join(this.opts.cacheDir, name), { force: true }).catch(() => undefined)
        continue
      }
      const found = findSetupExe([name])
      if (found && compareVersions(found.version, this.opts.currentVersion) <= 0) {
        await rm(join(this.opts.cacheDir, name), { force: true }).catch(() => undefined)
      }
    }
  }

  /** Look for a newer version and download/stage it when found. */
  check(manual: boolean): Promise<UpdateStatus> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.runCheck(manual).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async runCheck(manual: boolean): Promise<UpdateStatus> {
    const rawSource = this.opts.getSource()
    const source = parseUpdateSource(rawSource)
    if (!source) {
      return this.setStatus(
        manual
          ? { phase: 'error', message: 'Updates are not available for this copy of Zoomies yet.' }
          : { phase: 'idle', source: null }
      )
    }
    this.setStatus({ phase: 'checking' })
    try {
      const candidate = await this.findCandidate(source)
      if (!candidate || compareVersions(candidate.manifest.version, this.opts.currentVersion) <= 0) {
        void this.cleanCache()
        return this.setStatus({ phase: 'up-to-date', version: this.opts.currentVersion, checkedAt: Date.now() })
      }
      const { manifest } = candidate
      if (source.kind !== 'folder' && !manifest.sha512) {
        throw new Error('The update could not be verified, so it was not installed.')
      }
      const stagedPath = join(this.opts.cacheDir, `Zoomies-Setup-${manifest.version}.exe`)
      if (existsSync(stagedPath)) {
        const ok = !manifest.sha512 || (await sha512File(stagedPath)) === manifest.sha512
        if (ok) return this.setStatus({ phase: 'ready', version: manifest.version, installerPath: stagedPath })
        await rm(stagedPath, { force: true })
      }
      await this.cleanCache()
      await this.stageInstaller(candidate, stagedPath)
      return this.setStatus({ phase: 'ready', version: manifest.version, installerPath: stagedPath })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return this.setStatus({ phase: 'error', message })
    }
  }

  private async findCandidate(
    source: UpdateSource
  ): Promise<{ source: UpdateSource; manifest: UpdateManifest; localFile?: string } | null> {
    if (source.kind === 'folder') {
      if (!existsSync(source.dir)) throw new Error('Updates are not available right now. Try again later.')
      const ymlPath = join(source.dir, 'latest.yml')
      if (existsSync(ymlPath)) {
        const manifest = parseLatestYml(await readFile(ymlPath, 'utf8'))
        if (!manifest) throw new Error('Updates are not available right now. Try again later.')
        const localFile = resolveLocalAsset(source.dir, manifest.path)
        if (!existsSync(localFile)) throw new Error('Updates are not available right now. Try again later.')
        return { source, manifest, localFile }
      }
      const exe = findSetupExe(await readdir(source.dir))
      if (!exe) return null
      return {
        source,
        manifest: { version: exe.version, path: exe.file, sha512: null, size: null },
        localFile: join(source.dir, exe.file)
      }
    }
    const fetchFn = this.opts.fetchImpl ?? fetch
    const res = await fetchFn(source.manifestUrl, {
      headers: { 'User-Agent': `Zoomies/${this.opts.currentVersion}` }
    }).catch(() => {
      throw new Error('Check the internet connection and try again.')
    })
    if (res.status === 404) throw new Error('Updates are not available right now. Try again later.')
    if (!res.ok) throw new Error('Updates are not available right now. Try again later.')
    const manifest = parseLatestYml(await res.text())
    if (!manifest) throw new Error('Updates are not available right now. Try again later.')
    return { source, manifest }
  }

  private async stageInstaller(
    candidate: { source: UpdateSource; manifest: UpdateManifest; localFile?: string },
    dest: string
  ): Promise<void> {
    const { source, manifest, localFile } = candidate
    await mkdir(this.opts.cacheDir, { recursive: true })
    const part = `${dest}.part`
    let lastProgress = -1
    const report = (fraction: number): void => {
      const clamped = Math.max(0, Math.min(1, fraction))
      if (clamped < 1 && clamped - lastProgress < 0.02) return
      lastProgress = clamped
      this.setStatus({ phase: 'downloading', version: manifest.version, fraction: clamped })
    }
    report(0)
    try {
      const hash = createHash('sha512')
      let got = 0
      let total = manifest.size ?? 0
      if (source.kind === 'folder') {
        if (!localFile) throw new Error('Missing installer path.')
        if (!total) total = (await stat(localFile)).size
        const watch = new Transform({
          transform(chunk: Buffer, _enc, done) {
            hash.update(chunk)
            got += chunk.length
            if (total > 0) report(got / total)
            done(null, chunk)
          }
        })
        await pipeline(createReadStream(localFile), watch, createWriteStream(part))
      } else {
        const url = resolveAssetUrl(source.baseUrl, manifest.path)
        const fetchFn = this.opts.fetchImpl ?? fetch
        const res = await fetchFn(url, {
          headers: { 'User-Agent': `Zoomies/${this.opts.currentVersion}` }
        }).catch(() => {
          throw new Error('Could not download the update. Check the internet connection and try again.')
        })
        if (!res.ok || !res.body) throw new Error('Could not download the update. Try again later.')
        if (!total) {
          const len = Number(res.headers.get('content-length') ?? '0')
          if (Number.isFinite(len) && len > 0) total = len
        }
        const watch = new Transform({
          transform(chunk: Buffer, _enc, done) {
            hash.update(chunk)
            got += chunk.length
            if (total > 0) report(got / total)
            done(null, chunk)
          }
        })
        await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), watch, createWriteStream(part))
      }
      if (manifest.sha512 && hash.digest('base64') !== manifest.sha512) {
        throw new Error('The downloaded update failed verification.')
      }
      await rm(dest, { force: true })
      await rename(part, dest)
    } finally {
      await rm(part, { force: true }).catch(() => undefined)
    }
  }

  /** Apply a ready update right now: quit Zoomies, run silent installer, and relaunch. */
  installNow(): void {
    if (this._status.phase !== 'ready') throw new Error('No update is ready to install.')
    if (!existsSync(this._status.installerPath)) throw new Error('The staged update file is missing.')
    const busy = this.opts.canInstall()
    if (busy) throw new Error(busy)
    this.pending = { installerPath: this._status.installerPath, relaunch: true }
    this.opts.quit()
  }

  /** Called right before the process exits (`will-quit`) to launch any pending silent install. */
  onWillQuit(): boolean {
    if (this.installed) return false
    const job =
      this.pending ??
      (this._status.phase === 'ready' && this.opts.autoInstallOnQuit() && !this.opts.canInstall()
        ? { installerPath: this._status.installerPath, relaunch: false }
        : null)
    if (!job || !existsSync(job.installerPath)) return false
    this.installed = true
    const args = ['/S', '--updated', ...(job.relaunch ? ['--force-run'] : [])]
    ;(this.opts.spawnInstaller ?? defaultSpawnInstaller)(job.installerPath, args)
    return true
  }
}
