import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { planRecording } from '../pipeline'
import { cameraAt, visibleRect } from '../planner/zoomPlanner'
import { RECORDING_FILES, readRecordingMeta } from '../recording/io'
import { generateTestRecording } from './generate'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('generateTestRecording (integration, real ffmpeg)', () => {
  it('writes a complete recording folder with playable media, valid events and a valid camera path', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-gen-'))
    const screen = { width: 640, height: 360 }
    const { manifest } = await generateTestRecording({ outDir: dir, screen, durationSec: 3, fps: 10, seed: 3, webcam: true })

    for (const f of [
      RECORDING_FILES.manifest,
      RECORDING_FILES.events,
      RECORDING_FILES.project,
      RECORDING_FILES.video,
      RECORDING_FILES.micAudio,
      RECORDING_FILES.systemAudio,
      RECORDING_FILES.webcam
    ]) {
      expect(existsSync(join(dir, f)), `missing ${f}`).toBe(true)
    }

    const ffmpeg = resolveFfmpegPath()
    const video = probeMediaInfo(ffmpeg, join(dir, RECORDING_FILES.video))
    expect(video.width).toBe(640)
    expect(video.height).toBe(360)
    expect(Math.abs(video.durationSec - 3)).toBeLessThan(0.5)
    expect(video.hasAudio).toBe(false) // raw video carries no audio; audio is separate
    const mic = probeMediaInfo(ffmpeg, join(dir, RECORDING_FILES.micAudio))
    expect(mic.hasAudio).toBe(true)
    expect(Math.abs(mic.durationSec - 3)).toBeLessThan(0.5)
    const cam = probeMediaInfo(ffmpeg, join(dir, RECORDING_FILES.webcam))
    expect(cam.width).toBe(320)

    const meta = await readRecordingMeta(dir)
    expect(meta.manifest).toMatchObject({ version: 1, app: 'punchin' })

    const path = planRecording(meta)
    for (let t = 0; t <= manifest.durationSec; t += 1 / 30) {
      const r = visibleRect(cameraAt(path, t), screen)
      expect(r.x).toBeGreaterThanOrEqual(-1e-6)
      expect(r.y).toBeGreaterThanOrEqual(-1e-6)
      expect(r.x + r.w).toBeLessThanOrEqual(screen.width + 1e-6)
      expect(r.y + r.h).toBeLessThanOrEqual(screen.height + 1e-6)
    }
    expect(cameraAt(path, 0).zoom).toBe(1)
    expect(cameraAt(path, manifest.durationSec).zoom).toBe(1)
  }, 60000)
})

describe('generated speech script (fake transcriber input)', () => {
  it('writes speech.json with deterministic words and sets the manifest field', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-gen-speech-'))
    const screen = { width: 640, height: 360 }
    const { manifest } = await generateTestRecording({ outDir: dir, screen, durationSec: 8, fps: 10, seed: 5, webcam: false, runFfmpeg: false })
    expect(manifest.files.speechScript).toBe(RECORDING_FILES.speechScript)
    const raw = JSON.parse(await readFile(join(dir, RECORDING_FILES.speechScript), 'utf8')) as Array<{ text: string; startSec: number; endSec: number }>
    expect(raw.length).toBeGreaterThan(0)
    for (const w of raw) {
      expect(w.text.length).toBeGreaterThan(0)
      expect(w.endSec).toBeGreaterThan(w.startSec)
      expect(w.startSec).toBeGreaterThanOrEqual(0)
      expect(w.endSec).toBeLessThanOrEqual(8)
    }
    // deterministic per seed
    const dir2 = await mkdtemp(join(tmpdir(), 'zoomies-gen-speech-'))
    try {
      await generateTestRecording({ outDir: dir2, screen, durationSec: 8, fps: 10, seed: 5, webcam: false, runFfmpeg: false })
      const raw2 = JSON.parse(await readFile(join(dir2, RECORDING_FILES.speechScript), 'utf8'))
      expect(raw2).toEqual(raw)
    } finally {
      await rm(dir2, { recursive: true, force: true })
    }
  })

  it('omits the speech script when speech is off', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-gen-nospeech-'))
    const { manifest } = await generateTestRecording({
      outDir: dir,
      screen: { width: 640, height: 360 },
      durationSec: 3,
      fps: 10,
      seed: 5,
      webcam: false,
      mic: false,
      runFfmpeg: false
    })
    expect(manifest.files.speechScript).toBeUndefined()
    expect(existsSync(join(dir, RECORDING_FILES.speechScript))).toBe(false)
  })
})
