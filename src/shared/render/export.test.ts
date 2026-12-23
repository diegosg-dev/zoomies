import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { generateTestRecording } from '../generator/generate'
import { exportRecording } from './export'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('exportRecording (integration, real ffmpeg)', () => {
  it('renders a test recording into a playable MP4 with audio', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-test-'))
    const screen = { width: 640, height: 360 }
    await generateTestRecording({ outDir: join(dir, 'rec'), screen, durationSec: 3, fps: 10, seed: 3, webcam: false })
    const outPath = join(dir, 'out.mp4')
    const result = await exportRecording({ recordingDir: join(dir, 'rec'), outPath, outFps: 10, outScale: 0.5 })
    expect(result.frames).toBe(30)
    expect(result.width).toBe(320)
    expect(result.height).toBe(180)

    const ffmpeg = resolveFfmpegPath()
    const info = probeMediaInfo(ffmpeg, outPath)
    expect(info.width).toBe(320)
    expect(info.height).toBe(180)
    expect(Math.abs(info.durationSec - 3)).toBeLessThan(0.5)
    expect(info.hasAudio).toBe(true) // mic + system audio mixed in
    expect(info.fps).toBeCloseTo(10, 0)
  }, 120000)
})
