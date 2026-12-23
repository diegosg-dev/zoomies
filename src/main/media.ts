import { protocol } from 'electron'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, sep } from 'node:path'
import { Readable } from 'node:stream'
import { parseRange } from '../shared/httpRange'

/**
 * punchin-media:// gives PunchIn's own windows access to recording files. It
 * answers range requests: without them a browser cannot jump around in a video
 * and has to read long ones from the start.
 */
const SCHEME = 'punchin-media'
const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp'
}

export const mediaUrlFor = (absPath: string): string => `${SCHEME}://media/${encodeURIComponent(absPath)}`
/** Address of a folder; add an encoded file name to get the file. */
export const mediaFolderUrl = (absDir: string): string => mediaUrlFor(absDir + sep)

/** Must be called before the app is ready. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
  ])
}

/** `check` resolves a path and throws for anything outside the recordings folder. */
export function serveMedia(check: (path: string) => string): void {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
  }
  protocol.handle(SCHEME, async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    try {
      const path = check(decodeURIComponent(new URL(request.url).pathname.slice(1)))
      const type = TYPES[extname(path).toLowerCase()]
      if (!type) return new Response('not a media file', { status: 403, headers: cors })
      const { size } = await stat(path)
      const range = parseRange(request.headers.get('Range'), size)
      if (range === 'invalid') {
        return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } })
      }
      const { start, end } = range ?? { start: 0, end: size - 1 }
      const file = createReadStream(path, { start, end, highWaterMark: 1024 * 1024 })
      return new Response(Readable.toWeb(file) as ReadableStream, {
        status: range ? 206 : 200,
        headers: {
          ...cors,
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
          ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {})
        }
      })
    } catch {
      return new Response('not found', { status: 404, headers: cors })
    }
  })
}
