import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeBackend } from '../capture/capture'
import { createWindowsBackend } from '../../main/windowsBackend'
import { RECORDING_FILES } from '../recording/io'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('fake capture backend', () => {
  it('lists a fake screen and a fake window source', async () => {
    const sources = await createFakeBackend().listSources()
    expect(sources.map((s) => s.kind)).toEqual(['screen', 'window'])
  })

  it('writes a recoverable partial on start and a complete recording on stop', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-capture-'))
    const backend = createFakeBackend(5)
    const source = (await backend.listSources())[1]! // the 1280x720 fake window
    const recorder = backend.createRecorder()
    await recorder.start({ source, mic: true, systemAudio: false, webcam: false, outDir: dir, durationSec: 2, seed: 5 })

    const partial = JSON.parse(await readFile(join(dir, RECORDING_FILES.manifest), 'utf8')) as { status: string }
    expect(partial.status).toBe('recording')

    const meta = await recorder.stop()
    expect(meta.manifest.status).toBe('complete')
    expect(existsSync(join(dir, RECORDING_FILES.video))).toBe(true)
    expect(existsSync(join(dir, RECORDING_FILES.micAudio))).toBe(true)
    expect(existsSync(join(dir, RECORDING_FILES.systemAudio))).toBe(false) // systemAudio was off
  }, 60000)
})

describe('windows backend (labeled demo mode until real capture lands)', () => {
  it('lists unmistakably-labeled demo sources and records a generated demo recording', async () => {
    const backend = createWindowsBackend()
    const sources = await backend.listSources()
    expect(sources.length).toBeGreaterThan(0)
    for (const s of sources) {
      expect(s.id.startsWith('demo:')).toBe(true)
      expect(s.name).toMatch(/DEMO/)
      expect(s.name).toMatch(/not your actual screen/)
    }
    dir = await mkdtemp(join(tmpdir(), 'punchin-win-demo-'))
    const recorder = backend.createRecorder()
    await recorder.start({ source: sources[1]!, mic: true, systemAudio: false, webcam: false, outDir: dir, durationSec: 2, seed: 5 })
    const meta = await recorder.stop()
    expect(meta.manifest.status).toBe('complete')
    expect(existsSync(join(dir, RECORDING_FILES.video))).toBe(true)
  }, 60000)
})
