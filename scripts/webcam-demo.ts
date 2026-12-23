import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'
import { autoZoomSegments } from '../src/shared/planner/projectEdits'
import { readRecordingMeta } from '../src/shared/recording/io'
import { exportRecording } from '../src/shared/render/export'

const execFileAsync = promisify(execFile)

/**
 * Webcam bubble demo: generate a test recording WITH a webcam track, export,
 * and extract frames at idle and zoom moments for visual inspection.
 * Usage: npx vite-node scripts/webcam-demo.ts [outDir]
 */
async function main(): Promise<void> {
  const outDir = process.argv[2] ?? join('recordings', 'sample-06')
  const ffmpeg = resolveFfmpegPath()
  await generateTestRecording({
    outDir,
    screen: { width: 1280, height: 720 },
    durationSec: 10,
    fps: 30,
    seed: 11,
    webcam: true,
    ffmpegPath: ffmpeg
  })
  const meta = await readRecordingMeta(outDir)
  const zooms = autoZoomSegments(meta)
  console.log(`zooms: ${zooms.map((z) => `${z.startSec.toFixed(2)}-${z.endSec.toFixed(2)}`).join(', ')}`)

  const result = await exportRecording({
    recordingDir: outDir,
    outPath: join(outDir, 'export-webcam.mp4'),
    outScale: 0.5,
    cutSilences: false,
    ffmpegPath: ffmpeg
  })
  console.log(`exported ${result.frames} frames -> ${result.outPath}`)

  const framesDir = join(outDir, 'frames-webcam')
  await mkdir(framesDir, { recursive: true })
  const times = [
    { name: 'idle', t: Math.max(0.3, zooms[0]!.startSec / 2) },
    ...zooms.map((z, i) => ({ name: `zoom-${i}`, t: (z.startSec + z.endSec) / 2 })),
    { name: 'idle-end', t: meta.manifest.durationSec - 0.3 }
  ]
  for (const { name, t } of times) {
    await execFileAsync(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', t.toFixed(2), '-i', result.outPath, '-frames:v', '1',
      join(framesDir, `${name}.png`)
    ])
    console.log(`frame ${name} at t=${t.toFixed(2)}s`)
  }
}

void main()
