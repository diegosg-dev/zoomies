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
 * Milestone 11 batch: generate VARIED test recordings (seed, duration, screen
 * size), export each at reduced scale, and extract frames at every automatic
 * zoom midpoint plus idle moments for visual judgment.
 * Usage: npx vite-node scripts/judge-batch.ts [count]
 */
async function main(): Promise<void> {
  const count = Number(process.argv[2] ?? 8)
  const root = join('recordings', 'judge')
  const framesDir = join(root, 'frames')
  await mkdir(framesDir, { recursive: true })
  const ffmpeg = resolveFfmpegPath()

  // varied matrix: short recordings stress the planner (min zoom length,
  // end-at-full-screen compression), different screens stress clamping.
  // Kept small/fast: this machine renders ~2-5 fps at 640x360 output.
  const screens = [
    { width: 1280, height: 720 },
    { width: 1366, height: 768 },
    { width: 1280, height: 720 },
    { width: 1024, height: 640 }
  ]
  const durations = [4, 6, 8, 5, 7, 3]

  for (let i = 0; i < count; i++) {
    const seed = i + 1
    const screen = screens[i % screens.length]!
    const durationSec = durations[i % durations.length]!
    const name = `j${String(seed).padStart(2, '0')}-s${seed}-d${durationSec}-${screen.width}x${screen.height}`
    const recDir = join(root, name)
    process.stdout.write(`\n[${name}] generating... `)
    await generateTestRecording({
      outDir: recDir,
      screen,
      durationSec,
      fps: 30,
      seed,
      webcam: false,
      ffmpegPath: ffmpeg
    })
    const meta = await readRecordingMeta(recDir)
    const zooms = autoZoomSegments(meta)
    process.stdout.write(`exporting (${zooms.length} zooms)... `)
    const t0 = Date.now()
    const result = await exportRecording({
      recordingDir: recDir,
      outPath: join(recDir, 'export.mp4'),
      outScale: 0.5,
      outFps: 10,
      cutSilences: false,
      ffmpegPath: ffmpeg
    })
    process.stdout.write(`${((Date.now() - t0) / 1000).toFixed(0)}s. frames: `)
    const times = [
      { tag: 'idle', t: Math.min(0.5, durationSec / 2) },
      ...zooms.map((z, zi) => ({ tag: `zoom${zi}`, t: (z.startSec + z.endSec) / 2 })),
      { tag: 'end', t: Math.max(0, durationSec - 0.3) }
    ]
    for (const { tag, t } of times) {
      await execFileAsync(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', t.toFixed(2), '-i', result.outPath, '-frames:v', '1',
        join(framesDir, `${name}-${tag}.png`)
      ])
      process.stdout.write(`${tag} `)
    }
  }
  console.log(`\ndone. frames in ${framesDir}`)
}

void main()
