import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { DOWNLOAD_DIR, downloadFor } from './download.mjs'
import { createReleases, releaseFrom } from './releases.mjs'
import { handleWaitlistPost } from './waitlist.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const DIST = resolve(ROOT, 'dist')
const PORT = Number(process.env.PORT || 8080)
const releases = createReleases()

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.json': 'application/json; charset=utf-8'
}

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json'])

const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'"
].join('; ')

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
}

function resolveStaticPath(urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  const clean = decoded === '/' ? '/index.html' : decoded
  const candidate = resolve(DIST, `.${clean}`)
  if (candidate !== DIST && !candidate.startsWith(`${DIST}${process.platform === 'win32' ? '\\' : '/'}`)) {
    return null
  }
  return candidate
}

function redirect(res, to) {
  res.statusCode = 302
  res.setHeader('Location', to)
  res.setHeader('Cache-Control', 'no-cache')
  res.end()
}

/** What lies on the server itself comes first, then the newest release on GitHub. True: answered. */
async function answerDownload(pathname, method, res) {
  const own = releaseFrom(await readFile(join(DOWNLOAD_DIR, 'latest.yml'), 'utf8').catch(() => ''))
  if (pathname === '/download' || pathname === '/download/') {
    const release = own ?? (await releases.latest())
    redirect(res, release ? `/download/${release.file}` : '/#price')
    return true
  }
  if (own || !pathname.startsWith('/download/')) return false
  const release = await releases.latest()
  if (!release) return false
  if (pathname === `/download/${release.file}`) {
    redirect(res, releases.urlOf(release))
    return true
  }
  if (pathname !== '/download/latest.yml') return false
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/yaml; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache')
  res.end(method === 'HEAD' ? undefined : release.yml)
  return true
}

const server = createServer(async (req, res) => {
  setSecurityHeaders(res)
  const method = req.method ?? 'GET'
  const url = new URL(req.url ?? '/', 'http://localhost')

  if (url.pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(method === 'HEAD' ? undefined : '{"ok":true}')
    return
  }

  if (process.env.WAITLIST === 'on' && url.pathname === '/api/waitlist' && method === 'POST') {
    await handleWaitlistPost(req, res)
    return
  }

  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405
    res.end('Method Not Allowed')
    return
  }

  if (await answerDownload(url.pathname, method, res)) return
  const download = downloadFor(url.pathname)
  if (!download && url.pathname.startsWith('/download/')) {
    res.statusCode = 404
    res.end('Not Found')
    return
  }

  let filePath = download?.path ?? resolveStaticPath(url.pathname)
  if (!filePath) {
    res.statusCode = 400
    res.end('Bad Request')
    return
  }

  let info
  try {
    info = await stat(filePath)
    if (info.isDirectory()) {
      filePath = join(filePath, 'index.html')
      info = await stat(filePath)
    }
  } catch {
    res.statusCode = 404
    res.end('Not Found')
    return
  }

  const ext = extname(filePath).toLowerCase()
  const mime = download?.mime ?? MIME[ext] ?? 'application/octet-stream'
  const cache = download?.cache ?? (url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300')
  if (download?.attachment) res.setHeader('Content-Disposition', `attachment; filename="${download.attachment}"`)

  res.setHeader('Content-Type', mime)
  res.setHeader('Cache-Control', cache)
  res.setHeader('Accept-Ranges', 'bytes')

  const rangeHeader = req.headers.range
  if (rangeHeader && info.size > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader)
    if (match) {
      const start = match[1] ? Number(match[1]) : 0
      const end = match[2] ? Math.min(info.size - 1, Number(match[2])) : info.size - 1
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= info.size) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${info.size}`)
        res.end()
        return
      }
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`)
      res.setHeader('Content-Length', String(end - start + 1))
      if (method === 'HEAD') return res.end()
      createReadStream(filePath, { start, end }).pipe(res)
      return
    }
  }

  const acceptGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip')
  if (acceptGzip && COMPRESSIBLE.has(ext) && info.size > 256) {
    const raw = await readFile(filePath)
    const zipped = gzipSync(raw)
    res.statusCode = 200
    res.setHeader('Content-Encoding', 'gzip')
    res.setHeader('Vary', 'Accept-Encoding')
    res.setHeader('Content-Length', String(zipped.length))
    res.end(method === 'HEAD' ? undefined : zipped)
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Length', String(info.size))
  if (method === 'HEAD') return res.end()
  createReadStream(filePath).pipe(res)
})

// so that the first visitor does not wait for GitHub
void releases.latest()
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Zoomies site listening on :${PORT}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
