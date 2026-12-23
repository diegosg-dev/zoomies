import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { generateTestRecording } from '../generator/generate'
import { exportRecording } from './export'

const execFileAsync = promisify(execFile)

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

  it('cuts silences with padding, keeps A/V in sync and reports time saved', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-cut-'))
    const recDir = join(dir, 'rec')
    await generateTestRecording({ outDir: recDir, screen: { width: 640, height: 360 }, durationSec: 4, fps: 10, seed: 3, webcam: false })
    const ffmpeg = resolveFfmpegPath()

    // replace mic.wav with tone (1.5 s) + silence (1 s) + tone (1.5 s)
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.5',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', join(recDir, 'mic.wav')
    ])

    const withCuts = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'cut.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: true
    })
    expect(withCuts.timeSavedSec).toBeGreaterThan(0.4) // ~1 s pause minus padding
    expect(withCuts.timeSavedSec).toBeLessThan(1.0)
    const cutInfo = probeMediaInfo(ffmpeg, join(dir, 'cut.mp4'))
    expect(cutInfo.hasAudio).toBe(true)
    expect(Math.abs(cutInfo.durationSec - withCuts.durationSec)).toBeLessThan(0.6)
    expect(cutInfo.durationSec).toBeLessThan(4 - withCuts.timeSavedSec + 0.6)

    const without = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'full.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })
    expect(without.timeSavedSec).toBe(0)
    const fullInfo = probeMediaInfo(ffmpeg, join(dir, 'full.mp4'))
    expect(Math.abs(fullInfo.durationSec - 4)).toBeLessThan(0.5)
  }, 180000)

  it('exports a vertical 9:16 Shorts version from the same recording', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-vert-'))
    const recDir = join(dir, 'rec')
    await generateTestRecording({ outDir: recDir, screen: { width: 640, height: 360 }, durationSec: 3, fps: 10, seed: 3, webcam: false })
    const outPath = join(dir, 'vertical.mp4')
    const result = await exportRecording({
      recordingDir: recDir,
      outPath,
      outFps: 10,
      aspect: '9:16',
      cutSilences: false
    })
    const ffmpeg = resolveFfmpegPath()
    const info = probeMediaInfo(ffmpeg, outPath)
    expect(info.height).toBe(360)
    expect(info.width % 2).toBe(0) // h264 needs even dimensions
    expect(info.width / info.height).toBeCloseTo(9 / 16, 1)
    expect(info.hasAudio).toBe(true)
    expect(Math.abs(info.durationSec - 3)).toBeLessThan(0.5)
    expect(result.width).toBe(info.width)
    expect(result.height).toBe(info.height)
  }, 120000)
})
