import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeBackend } from '../capture/capture'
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
    dir = await mkdtemp(join(tmpdir(), 'zoomies-capture-'))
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
