import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export const DEFAULT_WAITLIST_FILE = resolve(process.cwd(), 'data', 'waitlist.ndjson')
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']+$/

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null
  const email = raw.trim().toLowerCase()
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null
  const at = email.indexOf('@')
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (!local || local.length > 64 || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return null
  }
  return email
}

const queues = new Map()

function serialized(key, task) {
  const prev = queues.get(key) ?? Promise.resolve()
  const next = prev.then(task, task)
  const settled = next.then(
    () => {
      if (queues.get(key) === settled) queues.delete(key)
    },
    () => {
      if (queues.get(key) === settled) queues.delete(key)
    }
  )
  queues.set(key, settled)
  return next
}

export async function addToWaitlist(rawEmail, filePath = process.env.WAITLIST_FILE || DEFAULT_WAITLIST_FILE) {
  const email = normalizeEmail(rawEmail)
  if (!email) return { ok: false, error: 'Please enter a valid email address.' }

  const target = resolve(filePath)
  return serialized(target, async () => {
    await mkdir(dirname(target), { recursive: true })
    let existing = ''
    try {
      existing = await readFile(target, 'utf8')
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err
    }

    for (const line of existing.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line)
        if (typeof parsed.email === 'string' && parsed.email.toLowerCase() === email) {
          return { ok: true, status: 'already_joined' }
        }
      } catch {
        // Ignore malformed lines when checking for duplicates.
      }
    }

    const entry = JSON.stringify({ email, createdAt: new Date().toISOString() })
    await appendFile(target, `${entry}\n`, 'utf8')
    return { ok: true, status: 'joined' }
  })
}

const RATE_WINDOW_MS = 60_000
const RATE_MAX = 10
const hits = new Map()

export function checkRateLimit(key, now = Date.now()) {
  const cutoff = now - RATE_WINDOW_MS
  const recent = (hits.get(key) ?? []).filter((t) => t > cutoff)
  if (recent.length >= RATE_MAX) {
    hits.set(key, recent)
    return false
  }
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > 1000) {
    for (const [k, times] of hits) {
      const active = times.filter((t) => t > cutoff)
      if (active.length === 0) hits.delete(k)
      else hits.set(k, active)
    }
  }
  return true
}

export async function handleWaitlistPost(req, res, filePath) {
  const sendJson = (code, payload) => {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  const forwarded = req.headers['x-forwarded-for']
  const clientIp =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'local'
  if (!checkRateLimit(clientIp)) {
    return sendJson(429, { ok: false, error: 'Too many requests. Please wait a minute and try again.' })
  }

  const contentType = String(req.headers['content-type'] ?? '')
  if (!contentType.includes('application/json')) {
    return sendJson(415, { ok: false, error: 'Expected application/json.' })
  }

  let body
  try {
    body = await new Promise((resolveBody, rejectBody) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > 2048) {
          req.destroy?.()
          rejectBody(new Error('PAYLOAD_TOO_LARGE'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
      req.on('error', rejectBody)
    })
  } catch (err) {
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(413, { ok: false, error: 'Request too large.' })
    }
    return sendJson(400, { ok: false, error: 'Could not read request.' })
  }

  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    return sendJson(400, { ok: false, error: 'Invalid JSON.' })
  }

  const email = parsed && typeof parsed === 'object' ? parsed.email : undefined
  try {
    const result = await addToWaitlist(email, filePath)
    if (!result.ok) return sendJson(400, result)
    return sendJson(result.status === 'joined' ? 201 : 200, result)
  } catch {
    return sendJson(500, { ok: false, error: 'Could not save your email right now. Please try again shortly.' })
  }
}
