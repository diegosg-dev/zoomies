import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReleases, releaseFrom } from './releases.mjs'

const yml = (v, path = `Zoomies-Setup-${v}.exe`) => `version: ${v}\nfiles:\n  - url: ${path}\n    size: 155994636\npath: ${path}\n`
const answer = (status, text = '') => async () => ({ ok: status === 200, status, text: async () => text })

test('only our own installer counts as a release', () => {
  assert.equal(releaseFrom(yml('0.24.0')).file, 'Zoomies-Setup-0.24.0.exe')
  for (const bad of ['', '<!doctype html>', yml('0.24.0', 'https://evil.example/x.exe'), yml('0.24.0', 'Zoomies-Setup-0.23.0.exe'), yml('../../x')]) assert.equal(releaseFrom(bad), null)
})

test('asks GitHub once, also when many come at the same time, and again when it is old', async () => {
  let [asked, clock, version] = [0, 0, '0.24.0']
  const r = createReleases({ repo: 'a/b', now: () => clock, fetchImpl: async () => { asked++; return answer(200, yml(version))() } })
  const all = await Promise.all([r.latest(), r.latest(), r.latest()])
  assert.deepEqual(all.map((x) => x.version), ['0.24.0', '0.24.0', '0.24.0'])
  assert.equal(asked, 1)
  assert.equal(r.urlOf(all[0]), 'https://github.com/a/b/releases/download/v0.24.0/Zoomies-Setup-0.24.0.exe')
  version = '0.25.0'
  clock = 11 * 60_000
  assert.equal((await r.latest()).version, '0.24.0')
  await new Promise((ok) => setTimeout(ok, 5))
  assert.equal((await r.latest()).version, '0.25.0')
  assert.equal(asked, 2)
})

test('keeps the download when GitHub fails, and takes it away when the release is gone', async () => {
  let [clock, next] = [0, answer(200, yml('0.24.0'))]
  const r = createReleases({ repo: 'a/b', now: () => clock, fetchImpl: () => next() })
  const later = async (ms) => { clock += ms; await r.latest(); await new Promise((ok) => setTimeout(ok, 5)); return r.latest() }
  assert.equal((await r.latest()).version, '0.24.0')
  next = async () => { throw new Error('no network') }
  assert.equal((await later(11 * 60_000)).version, '0.24.0')
  next = answer(503)
  assert.equal((await later(61_000)).version, '0.24.0')
  next = answer(404)
  assert.equal(await later(61_000), null)
})

test('can be switched off', async () => {
  const r = createReleases({ repo: 'off', fetchImpl: () => assert.fail('asked') })
  assert.equal(await r.latest(), null)
})
