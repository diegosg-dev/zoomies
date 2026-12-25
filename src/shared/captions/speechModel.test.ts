import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { downloadModel, type SpeechModel } from './speechModel'

const body = Buffer.alloc(300_000, 7)
let server: Server
let dir = ''
let model: SpeechModel

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zoomies-model-'))
  server = createServer((req, res) => (req.url === '/m' ? res.end(body) : res.writeHead(404).end()))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  model = { file: 'm.bin', url: `${base}/m`, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, size: 'small' }
})
afterAll(async () => {
  server.close()
  await rm(dir, { recursive: true, force: true })
})

describe('downloadModel', () => {
  it('stores the checked file and reports progress up to the end', async () => {
    const seen: number[] = []
    const to = join(dir, 'ok', 'm.bin')
    await downloadModel(model, to, (f) => seen.push(f))
    expect((await readFile(to)).equals(body)).toBe(true)
    expect(seen[seen.length - 1]).toBe(1)
    expect(await readdir(join(dir, 'ok'))).toEqual(['m.bin'])
  })
  it('keeps nothing of a damaged or failed download', async () => {
    const to = join(dir, 'bad', 'm.bin')
    await expect(downloadModel({ ...model, sha256: '0'.repeat(64) }, to, () => undefined)).rejects.toThrow(/damaged/)
    await expect(downloadModel({ ...model, url: model.url + 'issing' }, to, () => undefined)).rejects.toThrow(/404/)
    expect(await readdir(join(dir, 'bad'))).toEqual([])
  })
})
