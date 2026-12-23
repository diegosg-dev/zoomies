import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { applyTranscription } from '../captions/captions'
import { createSpeechScriptTranscriber } from '../captions/transcriber'
import { generateTestRecording } from '../generator/generate'
import { RECORDING_FILES, readRecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { exportRecording } from './export'

const execFileAsync = promisify(execFile)

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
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
