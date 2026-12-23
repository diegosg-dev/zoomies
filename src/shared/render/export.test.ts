import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { applyTranscription } from '../captions/captions'
import { createSpeechScriptTranscriber } from '../captions/transcriber'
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

  it('applies project.json edits (background color, deleted zooms) to the export', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-edits-'))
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

describe('exportRecording captions (integration, real ffmpeg)', () => {
  const setupCaptionedRecording = async (recDir: string): Promise<void> => {
    await generateTestRecording({
      outDir: recDir,
      screen: { width: 640, height: 360 },
      durationSec: 6,
      fps: 10,
      seed: 3,
      webcam: false
    })
    // transcribe with the fake (scripted speech) and store captions in project.json
    const meta = await readRecordingMeta(recDir)
    const transcriber = createSpeechScriptTranscriber(join(recDir, RECORDING_FILES.speechScript!))
    const words = await transcriber.transcribe({
      audioPath: join(recDir, RECORDING_FILES.micAudio!),
      durationSec: meta.manifest.durationSec,
      workDir: recDir
    })
    const project = sanitizeProject(applyTranscription(meta.project, words, meta.manifest.durationSec))
    await writeFile(join(recDir, RECORDING_FILES.project), JSON.stringify(project, null, 2), 'utf8')
  }

  const frameAt = async (ffmpeg: string, file: string, t: number): Promise<Buffer> => {
    const { stdout } = await execFileAsync(
      ffmpeg,
      ['-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }
    )
    return stdout
  }

  it('burns captions into the MP4 and writes a matching SRT', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-cap-'))
    const recDir = join(dir, 'rec')
    await setupCaptionedRecording(recDir)
    const ffmpeg = resolveFfmpegPath()

    // replace the video with a solid gray one so caption pixels are measurable
    // through h264 noise (plain frame ~128 gray, pill-darkened frame ~44)
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=10:d=6',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      join(recDir, RECORDING_FILES.video)
    ])

    const withCaps = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'cap.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })
    expect(withCaps.srtPath).toBe(join(dir, 'cap.srt'))
    const srt = await readFile(withCaps.srtPath!, 'utf8')
    expect(srt).toContain('-->')
    expect(srt).toContain('welcome') // first scripted utterance, original casing kept

    const without = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'plain.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false,
      captions: false
    })
    expect(without.srtPath).toBeNull()

    // a frame inside the first caption segment must differ from the plain export
    const meta = await readRecordingMeta(recDir)
    const seg = meta.project.captions!.segments[0]!
    const t = (seg.startSec + seg.endSec) / 2
    const capFrame = await frameAt(ffmpeg, join(dir, 'cap.mp4'), t)
    const plainFrame = await frameAt(ffmpeg, join(dir, 'plain.mp4'), t)
    expect(Buffer.compare(capFrame, plainFrame)).not.toBe(0)

    // bottom-center inside the caption pill (below the glyph rows): the gray
    // video is darkened by the translucent pill only in the captioned export
    const w = withCaps.width
    const px = (132 * w + Math.floor(w / 2)) * 4
    const plainV = plainFrame[px]!
    const capV = capFrame[px]!
    expect(plainV).toBeGreaterThan(100) // solid gray video
    expect(plainV).toBeLessThan(160)
    expect(capV).toBeGreaterThan(15) // pill = gray * (1 - 0.66) ~ 44
    expect(capV).toBeLessThan(80)
    expect(capV).toBeLessThan(plainV - 30)
  }, 240000)

  it('maps SRT times onto the silence-cut timeline', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-export-capcut-'))
    const recDir = join(dir, 'rec')
    await setupCaptionedRecording(recDir)
    const ffmpeg = resolveFfmpegPath()

    // gapped mic: tone 0-2 s, silence 2-3.5 s, tone 3.5-6 s -> a real cut
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.5',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map', '[a]', '-c:a', 'pcm_s16le', join(recDir, 'mic.wav')
    ])

    const cut = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'cut.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: true
    })
    expect(cut.timeSavedSec).toBeGreaterThan(0.5)
    expect(cut.srtPath).toBe(join(dir, 'cut.srt'))
    const srt = await readFile(cut.srtPath!, 'utf8')

    // every SRT block must end within the exported (shorter) duration
    const ends = [...srt.matchAll(/--> (\d+):(\d+):(\d+),(\d+)/g)].map((m) =>
      Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000
    )
    expect(ends.length).toBeGreaterThan(0)
    for (const e of ends) expect(e).toBeLessThanOrEqual(cut.durationSec + 0.05)

    // and the mapping actually moved times earlier versus the uncut timeline
    const full = await exportRecording({
      recordingDir: recDir,
      outPath: join(dir, 'full.mp4'),
      outFps: 10,
      outScale: 0.5,
      cutSilences: false
    })
    const fullSrt = await readFile(full.srtPath!, 'utf8')
    expect(srt).not.toBe(fullSrt)
  }, 300000)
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
