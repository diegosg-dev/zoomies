import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { applyTranscription, captionsToSrt } from '../src/shared/captions/captions'
import { createSpeechScriptTranscriber } from '../src/shared/captions/transcriber'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'
import { RECORDING_FILES, readRecordingMeta } from '../src/shared/recording/io'
import { sanitizeProject } from '../src/shared/recording/project'
import { exportRecording } from '../src/shared/render/export'

const execFileAsync = promisify(execFile)

/**
 * Caption demo: generate a test recording, "transcribe" it with the scripted
 * speech fake, export with burned-in captions + SRT, and extract frames for
 * visual inspection. Usage: npm run plan -- scripts/caption-demo.ts (or
 * npx vite-node scripts/caption-demo.ts [outDir])
 */
async function main(): Promise<void> {
  const outDir = process.argv[2] ?? join('recordings', 'sample-05')
  const ffmpeg = resolveFfmpegPath()
  await generateTestRecording({
    outDir,
    screen: { width: 1280, height: 720 },
    durationSec: 10,
    fps: 30,
    seed: 11,
    webcam: false,
    ffmpegPath: ffmpeg
  })
  const meta = await readRecordingMeta(outDir)
  const transcriber = createSpeechScriptTranscriber(join(outDir, RECORDING_FILES.speechScript!))
  const words = await transcriber.transcribe({
    audioPath: join(outDir, RECORDING_FILES.micAudio!),
    durationSec: meta.manifest.durationSec,
    workDir: outDir
  })
  const project = sanitizeProject(applyTranscription(meta.project, words, meta.manifest.durationSec))
  await writeFile(join(outDir, RECORDING_FILES.project), JSON.stringify(project, null, 2) + '\n', 'utf8')
  console.log(`transcribed ${words.length} words into ${project.captions!.segments.length} caption segments`)

  const result = await exportRecording({
    recordingDir: outDir,
    outPath: join(outDir, 'export-captions.mp4'),
    outScale: 0.5,
    ffmpegPath: ffmpeg,
    onProgress: (d, t) => {
      if (d % 30 === 0) process.stdout.write(`\r${d}/${t} frames`)
    }
  })
  console.log(`\nexported ${result.frames} frames -> ${result.outPath}`)
  console.log(`srt: ${result.srtPath}`)
  if (result.srtPath) console.log(await import('node:fs/promises').then((fs) => fs.readFile(result.srtPath!, 'utf8')))

  // frames inside caption segments (mid-segment, where karaoke is active)
  const framesDir = join(outDir, 'frames')
  await mkdir(framesDir, { recursive: true })
  const segs = project.captions!.segments
  const times = segs.map((s, i) => ({ name: `cap-${i}`, t: (s.startSec + s.endSec) / 2 }))
  times.push({ name: 'no-caption', t: Math.min(meta.manifest.durationSec - 0.2, segs[segs.length - 1]!.endSec + 0.5) })
  for (const { name, t } of times) {
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', t.toFixed(2), '-i', result.outPath, '-frames:v', '1',
      join(framesDir, `${name}.png`)
    ])
    console.log(`frame ${name} at t=${t.toFixed(2)}s`)
  }
  console.log(`SRT (original timeline):\n${captionsToSrt(segs)}`)
}

void main()
