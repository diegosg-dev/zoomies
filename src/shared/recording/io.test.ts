import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RECORDING_FILES, readRecordingMeta, writeRecordingMeta } from './io'
import { defaultProjectFile } from './types'
import type { EventsFile, RecordingManifest } from './types'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

const manifest = (durationSec = 10): RecordingManifest => ({
  version: 1,
  app: 'punchin',
  createdAt: new Date().toISOString(),
  durationSec,
  screen: { width: 1920, height: 1080, scaleFactor: 1 },
  files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: 'system.wav', webcam: null, events: 'events.json' }
})

const events = (): EventsFile => ({
  version: 1,
  clock: 'seconds-since-record-start',
  events: [{ t: 0.5, type: 'click', x: 10, y: 10, button: 'left' }]
})

describe('recording io', () => {
  it('round-trips manifest, events and project', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-io-'))
    await writeRecordingMeta(dir, { manifest: manifest(), events: events(), project: defaultProjectFile() })
    const back = await readRecordingMeta(dir)
    expect(back.manifest.durationSec).toBe(10)
    expect(back.events.events).toHaveLength(1)
    expect(back.project.background.cornerRadiusPx).toBe(24)
  })

  it('rejects a recording whose events violate the privacy rule', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-io-'))
    await writeRecordingMeta(dir, { manifest: manifest(), events: events(), project: defaultProjectFile() })
    const bad = { version: 1, clock: 'seconds-since-record-start', events: [{ t: 1, type: 'typing', key: 'x' }] }
    await writeFile(join(dir, RECORDING_FILES.events), JSON.stringify(bad), 'utf8')
    await expect(readRecordingMeta(dir)).rejects.toThrow(/privacy/)
  })
})
