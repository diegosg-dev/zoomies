import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeBackend } from '../capture/capture'
import type { CaptureSource } from '../capture/capture'
import { RECORDING_FILES } from '../recording/io'
import { findRecoverableRecordings, listRecordings, markRecordingComplete, RecorderSession } from './session'

let root = ''
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = ''
})

const setup = async (): Promise<{ session: RecorderSession; source: CaptureSource }> => {
  root = await mkdtemp(join(tmpdir(), 'punchin-session-'))
  const backend = createFakeBackend(3)
  const session = new RecorderSession({
    recorderFactory: () => backend.createRecorder(),
    recordingsRoot: root,
    now: () => new Date('2026-01-01T00:00:00.000Z')
  })
  const source = (await backend.listSources())[1]!
  return { session, source }
}

describe('RecorderSession', () => {
  it('start leaves a recoverable partial; stop completes it and it lists as a recording', async () => {
    const { session, source } = await setup()
    const dir = await session.start({ source, mic: true, systemAudio: true, webcam: false, durationSec: 2, seed: 3 })
    expect(session.recording).toBe(true)

    const partial = JSON.parse(await readFile(join(dir, RECORDING_FILES.manifest), 'utf8')) as { status: string }
    expect(partial.status).toBe('recording')
    expect(await findRecoverableRecordings(root)).toHaveLength(1)
    expect(await listRecordings(root)).toHaveLength(0)

    const meta = await session.stop()
    expect(session.recording).toBe(false)
    expect(meta.manifest.status).toBe('complete')
    expect(await findRecoverableRecordings(root)).toHaveLength(0)
    expect(await listRecordings(root)).toHaveLength(1)
  }, 60000)

  it('refuses to stop when idle and to start twice', async () => {
    const { session, source } = await setup()
    await expect(session.stop()).rejects.toThrow(/no recording/)
    await session.start({ source, mic: false, systemAudio: false, webcam: false, durationSec: 1, seed: 3 })
    await expect(
      session.start({ source, mic: false, systemAudio: false, webcam: false, durationSec: 1 })
    ).rejects.toThrow(/already/)
    await session.stop()
  }, 60000)

  it('a crashed recording (never stopped) stays recoverable and can be marked complete', async () => {
    const { session, source } = await setup()
    const dir = await session.start({ source, mic: true, systemAudio: true, webcam: false, durationSec: 1, seed: 3 })
    // simulate a crash: the session is abandoned without stop()
    expect(await findRecoverableRecordings(root)).toHaveLength(1)

    await markRecordingComplete(dir)
    expect(await findRecoverableRecordings(root)).toHaveLength(0)
    const listed = await listRecordings(root)
    expect(listed).toHaveLength(1)
    expect(listed[0]!.dir).toBe(dir)
  }, 60000)
})
