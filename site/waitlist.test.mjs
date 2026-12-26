import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { addToWaitlist, handleWaitlistPost, normalizeEmail } from './waitlist.mjs'

test('normalizeEmail trims, lowercases, and rejects invalid formats', () => {
  assert.equal(normalizeEmail('  Diego@Example.COM '), 'diego@example.com')
  assert.equal(normalizeEmail('no-at-sign.com'), null)
  assert.equal(normalizeEmail('a@b..c'), null)
  assert.equal(normalizeEmail(''), null)
})

test('addToWaitlist stores unique emails in ndjson and deduplicates case-insensitively', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zoomies-waitlist-'))
  const file = join(dir, 'waitlist.ndjson')
  try {
    assert.deepEqual(await addToWaitlist('First@Example.com', file), { ok: true, status: 'joined' })
    assert.deepEqual(await addToWaitlist('first@example.com', file), { ok: true, status: 'already_joined' })
    assert.deepEqual(await addToWaitlist('second@example.com', file), { ok: true, status: 'joined' })
    const bad = await addToWaitlist('not-an-email', file)
    assert.equal(bad.ok, false)

    const lines = (await readFile(file, 'utf8')).trim().split('\n')
    assert.equal(lines.length, 2)
    assert.equal(JSON.parse(lines[0]).email, 'first@example.com')
    assert.equal(JSON.parse(lines[1]).email, 'second@example.com')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('handleWaitlistPost handles valid JSON, duplicates, and invalid input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zoomies-waitlist-http-'))
  const file = join(dir, 'waitlist.ndjson')
  const post = async (body, contentType = 'application/json') => {
    const req = new EventEmitter()
    req.headers = { 'content-type': contentType }
    req.socket = { remoteAddress: '127.0.0.1' }
    const headers = {}
    let out = ''
    const res = {
      statusCode: 0,
      setHeader(k, v) {
        headers[k.toLowerCase()] = v
      },
      end(chunk = '') {
        out += chunk
      }
    }
    const p = handleWaitlistPost(req, res, file)
    req.emit('data', Buffer.from(body))
    req.emit('end')
    await p
    return { status: res.statusCode, headers, body: JSON.parse(out) }
  }

  try {
    const r1 = await post(JSON.stringify({ email: 'Tester@Example.com' }))
    assert.equal(r1.status, 201)
    assert.deepEqual(r1.body, { ok: true, status: 'joined' })

    const r2 = await post(JSON.stringify({ email: 'tester@example.com' }))
    assert.equal(r2.status, 200)
    assert.deepEqual(r2.body, { ok: true, status: 'already_joined' })

    const r3 = await post(JSON.stringify({ email: 'bad' }))
    assert.equal(r3.status, 400)
    assert.equal(r3.body.ok, false)

    const r4 = await post('{"email":"a@b.com"}', 'text/plain')
    assert.equal(r4.status, 415)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
