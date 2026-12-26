import { basename, join, resolve } from 'node:path'

/** Where the installer and latest.yml lie: a folder that survives a rebuild. Never in git (156 MB). */
export const DOWNLOAD_DIR = resolve(process.env.DOWNLOAD_DIR || '/data/download')

const ALLOWED = /^(?:latest\.yml|Zoomies-Setup-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.exe)$/

/**
 * The file behind `/download/<name>`, or null. Only an installer and its latest.yml are ever
 * handed out, whatever else lies in the folder or next to it.
 */
export function downloadFor(pathname, dir = DOWNLOAD_DIR) {
  if (!pathname.startsWith('/download/')) return null
  const name = pathname.slice('/download/'.length)
  if (!ALLOWED.test(name) || basename(name) !== name) return null
  return name === 'latest.yml'
    ? { path: join(dir, name), mime: 'text/yaml; charset=utf-8', cache: 'no-cache', attachment: null }
    : { path: join(dir, name), mime: 'application/octet-stream', cache: 'public, max-age=86400', attachment: name }
}
