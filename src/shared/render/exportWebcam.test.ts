import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { generateTestRecording } from '../generator/generate'
import { autoZoomSegments } from '../planner/projectEdits'
import { RECORDING_FILES, readRecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import { exportRecording } from './export'

const execFileAsync = promisify(execFile)

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('exportRecording webcam bubble (integration, real ffmpeg)', () => {
  it('draws the webcam bubble, smaller while zoomed, and honors the project toggle', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-webcam-'))
    const recDir = join(dir, 'rec')
    // generated recording WITH a webcam track (320x240 testsrc2)
    await generateTestRecording({
      outDir: recDir,
      screen: { width: 640, height: 360 },
      durationSec: 4,
      fps: 10,
      seed: 3,
      webcam: true
    })
    const ffmpeg = resolveFfmpegPath()
    // solid gray screen video so bubble pixels are measurable through h264
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=10:d=4',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      join(recDir, RECORDING_FILES.video)
    ])
    // solid red webcam so the bubble is unmistakable
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=10:d=4',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      join(recDir, RECORDING_FILES.webcam)
    ])

    // a gray background too: the default wallpaper has red in it
    const project = { ...defaultProjectFile(), background: { ...defaultProjectFile().background, backdrop: 'solid', color: '#808080' } }
    await writeFile(join(recDir, RECORDING_FILES.project), JSON.stringify(project))

    const meta = await readRecordingMeta(recDir)
    const zooms = autoZoomSegments(meta)
    expect(zooms.length).toBeGreaterThan(0)

    const withBubble = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'bubble.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })
    const without = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'nobubble.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false,
      webcamBubble: false
    })

    const frameAt = async (file: string, t: number): Promise<Buffer> => {
      const { stdout } = await execFileAsync(
        ffmpeg,
        ['-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
        { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }
      )
      return stdout
    }
    const w = withBubble.width
    const h = withBubble.height
    // count strongly-red pixels (the webcam bubble) in a frame
    const redCount = (buf: Buffer): number => {
      let n = 0
      for (let i = 0; i < w * h; i++) {
        if (buf[i * 4]! > 180 && buf[i * 4 + 1]! < 90 && buf[i * 4 + 2]! < 90) n++
      }
      return n
    }

    // idle moment (before the first zoom): bubble present at full size
    const idleT = Math.max(0.2, zooms[0]!.startSec / 2)
    const idleBubble = await frameAt(join(dir, 'bubble.mp4'), idleT)
    const idlePlain = await frameAt(join(dir, 'nobubble.mp4'), idleT)
    const idleRed = redCount(idleBubble)
    expect(idleRed).toBeGreaterThan(200) // bubble visible
    expect(redCount(idlePlain)).toBe(0) // toggle off: no bubble

    // inside a zoom: bubble still present but smaller (fewer red pixels)
    const zoomT = (zooms[0]!.startSec + zooms[0]!.endSec) / 2
    const zoomBubble = await frameAt(join(dir, 'bubble.mp4'), zoomT)
    const zoomRed = redCount(zoomBubble)
    expect(zoomRed).toBeGreaterThan(50)
    expect(zoomRed).toBeLessThan(idleRed) // shrunk while zoomed
  }, 300000)
})
