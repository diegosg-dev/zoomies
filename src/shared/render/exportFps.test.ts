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

describe('exportRecording frame-rate mismatch (regression)', () => {
  it('completes when outFps < inFps (decoder tail unread) without hanging', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-fps-'))
    const recDir = join(dir, 'rec')
    // generated at 30 fps, exported at 10 fps: the render loop stops before
    // the decoder finishes, leaving tail frames unread in the pipe
    await generateTestRecording({
      outDir: recDir,
      screen: { width: 640, height: 360 },
      durationSec: 3,
      fps: 30,
      seed: 3,
      webcam: false
    })
    const ffmpeg = resolveFfmpegPath()
    const result = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'out.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false,
      ffmpegPath: ffmpeg
    })
    expect(result.frames).toBe(30)
    const info = probeMediaInfo(ffmpeg, join(dir, 'out.mp4'))
    expect(info.width).toBe(320)
    expect(info.height).toBe(180)
    expect(Math.abs(info.durationSec - 3)).toBeLessThan(0.5)
  }, 120000)
})
