import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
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
    dir = await mkdtemp(join(tmpdir(), 'punchin-gen-'))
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
