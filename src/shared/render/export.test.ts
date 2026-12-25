import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { generateTestRecording } from '../generator/generate'
import { autoZoomSegments } from '../planner/projectEdits'
import { RECORDING_FILES, readRecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { exportRecording } from './export'

const execFileAsync = promisify(execFile)

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('exportRecording (integration, real ffmpeg)', () => {
  it('renders a test recording into a playable MP4 with audio', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-export-test-'))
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
    dir = await mkdtemp(join(tmpdir(), 'zoomies-export-cut-'))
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
    dir = await mkdtemp(join(tmpdir(), 'zoomies-export-vert-'))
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

  it('applies project.json edits (background color, deleted zooms) to the export', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-export-edits-'))
    const recDir = join(dir, 'rec')
    await generateTestRecording({
      outDir: recDir,
      screen: { width: 640, height: 360 },
      durationSec: 4,
      fps: 10,
      seed: 3,
      webcam: false
    })
    const meta = await readRecordingMeta(recDir)
    const zooms = autoZoomSegments(meta)
    expect(zooms.length).toBeGreaterThan(0) // the scripted scene clicks

    // project: solid red background + every automatic zoom deleted
    const edited = sanitizeProject({
      ...defaultProjectFile(),
      background: { color: '#ff0000', paddingPx: 48, cornerRadiusPx: 24, backdrop: 'solid' },
      zooms: zooms.map((z) => ({
        id: z.id,
        startSec: z.startSec,
        endSec: z.endSec,
        center: z.center,
        scale: z.scale,
        disabled: true
      }))
    })
    await writeFile(join(recDir, RECORDING_FILES.project), JSON.stringify(edited, null, 2), 'utf8')
    const ffmpeg = resolveFfmpegPath()
    const editedResult = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'edited.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })

    // same recording, default project, for comparison
    await writeFile(join(recDir, RECORDING_FILES.project), JSON.stringify(defaultProjectFile(), null, 2), 'utf8')
    const plainResult = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'plain.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })
    expect(editedResult.frames).toBe(plainResult.frames)

    const frameAt = async (file: string, t: number): Promise<Buffer> => {
      const { stdout } = await execFileAsync(
        ffmpeg,
        ['-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
        { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }
      )
      return stdout
    }
    // sample inside the first zoom window: automatic export is zoomed there,
    // the edited export must not be
    const t = (zooms[0]!.startSec + zooms[0]!.endSec) / 2
    const editedFrame = await frameAt(join(dir, 'edited.mp4'), t)
    const plainFrame = await frameAt(join(dir, 'plain.mp4'), t)

    // top-left corner sits in the padding: solid red background proves the
    // project.json background reached the renderer
    expect(editedFrame[0]!).toBeGreaterThan(200)
    expect(editedFrame[1]!).toBeLessThan(60)
    expect(editedFrame[2]!).toBeLessThan(60)
    // and the picture itself differs (zoom deleted vs automatic zoom)
    expect(Buffer.compare(editedFrame, plainFrame)).not.toBe(0)
  }, 240000)
})
