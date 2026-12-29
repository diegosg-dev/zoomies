import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { downloadFor } from './download.mjs'

test('hands out only installers and latest.yml', () => {
  assert.equal(downloadFor('/download/Zoomies-Setup-0.21.0.exe', '/d').attachment, 'Zoomies-Setup-0.21.0.exe')
  assert.equal(downloadFor('/download/latest.yml', '/d').attachment, null)
  for (const p of ['/download/', '/download/waitlist.ndjson', '/download/../waitlist.ndjson', '/download/..%2Fwaitlist.ndjson', '/download/a/latest.yml', '/download/Zoomies-Setup-1.0.0-/../x.exe', '/latest.yml']) {
    assert.equal(downloadFor(p, '/d'), null, p)
  }
})

test('the running server: download, part of a download, nothing there, waitlist off', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zoomies-download-'))
  const files = join(dir, 'download')
  const port = 18000 + (process.pid % 2000)
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), DOWNLOAD_DIR: files, RELEASES: 'off', WAITLIST: '', WAITLIST_FILE: join(dir, 'waitlist.ndjson') }, stdio: ['ignore', 'pipe', 'inherit'] })
  const at = (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init)
  try {
    await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error('server ended'))) })
    assert.equal((await at('/download/latest.yml')).status, 404)
    const to = async () => (await at('/download', { redirect: 'manual' })).headers.get('location')
    assert.equal(await to(), '/#price')

    await mkdir(files)
    await writeFile(join(files, 'latest.yml'), 'version: 9.9.9\npath: Zoomies-Setup-9.9.9.exe\n')
    await writeFile(join(files, 'Zoomies-Setup-9.9.9.exe'), '0123456789')
    await writeFile(join(files, 'private.txt'), 'no')
    const yml = await at('/download/latest.yml')
    assert.equal(yml.status, 200)
    assert.equal(yml.headers.get('cache-control'), 'no-cache')
    assert.equal(await to(), '/download/Zoomies-Setup-9.9.9.exe')
    const exe = await at('/download/Zoomies-Setup-9.9.9.exe')
    assert.equal(await exe.text(), '0123456789')
    assert.equal(exe.headers.get('content-disposition'), 'attachment; filename="Zoomies-Setup-9.9.9.exe"')
    const part = await at('/download/Zoomies-Setup-9.9.9.exe', { headers: { range: 'bytes=4-' } })
    assert.deepEqual([part.status, await part.text()], [206, '456789'])
    assert.equal((await at('/download/private.txt')).status, 404)
    assert.equal((await at('/api/waitlist', { method: 'POST', body: '{"email":"a@example.com"}' })).status, 405)
  } finally {
    server.kill()
    await rm(dir, { recursive: true, force: true })
  }
})
