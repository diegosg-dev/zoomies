export type UpdateSource =
  | { kind: 'folder'; dir: string }
  | { kind: 'github'; repo: string; manifestUrl: string; baseUrl: string }
  | { kind: 'url'; manifestUrl: string; baseUrl: string }

export interface UpdateManifest {
  version: string
  path: string
  sha512: string | null
  size: number | null
}

export type UpdateStatus =
  | { phase: 'idle'; source: string | null }
  | { phase: 'checking' }
  | { phase: 'up-to-date'; version: string; checkedAt: number }
  | { phase: 'downloading'; version: string; fraction: number }
  | { phase: 'ready'; version: string; installerPath: string }
  | { phase: 'error'; message: string }

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/
const SETUP_EXE = /^Zoomies-Setup-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/i
const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const ABS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

const parseSemver = (raw: string): { parts: [number, number, number]; pre: string[] } | null => {
  const m = SEMVER.exec(raw.trim())
  if (!m) return null
  return {
    parts: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.') : []
  }
}

/** Compare two semantic versions; returns -1, 0, or 1. Unparseable versions return 0 unless only one parses. */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0
  for (let i = 0; i < 3; i++) {
    const av = pa.parts[i]!
    const bv = pb.parts[i]!
    if (av !== bv) return av < bv ? -1 : 1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x) ? Number(x) : null
    const ny = /^\d+$/.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx < ny ? -1 : 1
    } else if (nx !== null) {
      return -1
    } else if (ny !== null) {
      return 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** Turn a folder path, GitHub `owner/repo`, or HTTP(S) URL into a normalized update source. */
export function parseUpdateSource(raw: string | null | undefined): UpdateSource | null {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return null
  if (GITHUB_REPO.test(text) && !ABS_PATH.test(text)) {
    const baseUrl = `https://github.com/${text}/releases/latest/download`
    return { kind: 'github', repo: text, manifestUrl: `${baseUrl}/latest.yml`, baseUrl }
  }
  if (/^https?:\/\//i.test(text)) {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return null
    }
    if (url.hostname.toLowerCase() === 'github.com') {
      const segs = url.pathname.split('/').filter(Boolean)
      if (segs.length >= 2 && GITHUB_REPO.test(`${segs[0]}/${segs[1]}`)) {
        const repo = `${segs[0]}/${segs[1]}`
        const baseUrl = `https://github.com/${repo}/releases/latest/download`
        return { kind: 'github', repo, manifestUrl: `${baseUrl}/latest.yml`, baseUrl }
      }
    }
    const clean = text.replace(/\/+$/, '')
    if (/\.ya?ml$/i.test(url.pathname)) {
      return { kind: 'url', manifestUrl: clean, baseUrl: clean.slice(0, clean.lastIndexOf('/')) }
    }
    return { kind: 'url', manifestUrl: `${clean}/latest.yml`, baseUrl: clean }
  }
  if (ABS_PATH.test(text)) {
    return { kind: 'folder', dir: text }
  }
  return null
}

/** Display string persisted in settings for an update source, or null if invalid/empty. */
export function normalizeUpdateSource(raw: string | null | undefined): string | null {
  const parsed = parseUpdateSource(raw)
  if (!parsed) return null
  if (parsed.kind === 'folder') return parsed.dir
  if (parsed.kind === 'github') return parsed.repo
  return parsed.baseUrl
}

const unquote = (raw: string): string => {
  const t = raw.trim()
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) return t.slice(1, -1)
  return t
}

/** Parse electron-builder's `latest.yml` without external YAML dependencies. */
export function parseLatestYml(yamlText: string): UpdateManifest | null {
  let version = ''
  let path = ''
  let sha512: string | null = null
  let size: number | null = null
  let inFiles = false
  let firstFileDone = false

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    if (indent === 0) {
      inFiles = false
      const idx = trimmed.indexOf(':')
      if (idx <= 0) continue
      const key = trimmed.slice(0, idx).trim()
      const val = unquote(trimmed.slice(idx + 1))
      if (key === 'version') version = val
      else if (key === 'path') path = val
      else if (key === 'sha512' && val) sha512 = val
      else if (key === 'files') inFiles = true
      continue
    }
    if (!inFiles || firstFileDone) continue
    if (trimmed.startsWith('- ')) {
      if (path && sha512) {
        firstFileDone = true
        continue
      }
      const rest = trimmed.slice(2).trim()
      const idx = rest.indexOf(':')
      if (idx > 0) {
        const key = rest.slice(0, idx).trim()
        const val = unquote(rest.slice(idx + 1))
        if (key === 'url' && !path) path = val
        else if (key === 'sha512' && !sha512 && val) sha512 = val
        else if (key === 'size' && size === null && /^\d+$/.test(val)) size = Number(val)
      }
    } else {
      const idx = trimmed.indexOf(':')
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim()
        const val = unquote(trimmed.slice(idx + 1))
        if (key === 'url' && !path) path = val
        else if (key === 'sha512' && !sha512 && val) sha512 = val
        else if (key === 'size' && size === null && /^\d+$/.test(val)) size = Number(val)
      }
    }
  }

  if (!version || !parseSemver(version) || !path) return null
  return { version, path, sha512, size }
}

/** Pick the highest-versioned `Zoomies-Setup-<version>.exe` in a directory listing. */
export function findSetupExe(entries: string[]): { version: string; file: string } | null {
  let best: { version: string; file: string } | null = null
  for (const file of entries) {
    const m = SETUP_EXE.exec(file)
    if (!m?.[1]) continue
    const version = m[1]
    if (!best || compareVersions(version, best.version) > 0) best = { version, file }
  }
  return best
}

/** Resolve an installer path against a remote feed base URL, rejecting protocol downgrades or cross-origin redirects. */
export function resolveAssetUrl(baseUrl: string, assetPath: string): string {
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`)
  const target = new URL(assetPath, base)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('Update address must use http or https.')
  if (base.protocol === 'https:' && target.protocol !== 'https:') throw new Error('Update download must stay on https.')
  if (target.origin !== base.origin) throw new Error('Update file points to a different site.')
  return target.toString()
}

/** Format an electron-builder compatible `latest.yml` manifest. */
export function formatLatestYml(info: { version: string; fileName: string; sha512: string; size: number; releaseDate: string }): string {
  const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`
  return [
    `version: ${info.version}`,
    'files:',
    `  - url: ${info.fileName}`,
    `    sha512: ${info.sha512}`,
    `    size: ${info.size}`,
    `path: ${info.fileName}`,
    `sha512: ${info.sha512}`,
    `releaseDate: ${quote(info.releaseDate)}`,
    ''
  ].join('\n')
}
