import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'
import { exportRecording } from '../src/shared/render/export'

/**
 * Export speed benchmark: generates a short recording at a given size and
 * measures export throughput. Usage:
 *   npx vite-node scripts/bench-export.ts [width height seconds]
 */
async function main(): Promise<void> {
  const W = Number(process.argv[2] ?? 1280)
  const H = Number(process.argv[3] ?? 720)
  const secs = Number(process.argv[4] ?? 5)
  const dir = await mkdtemp(join(tmpdir(), 'zoomies-bench-'))
  try {
    const ffmpeg = resolveFfmpegPath()
    await generateTestRecording({
      outDir: join(dir, 'rec'),
      screen: { width: W, height: H },
      durationSec: secs,
      fps: 30,
      seed: 11,
      webcam: false,
      ffmpegPath: ffmpeg
    })
    const t0 = Date.now()
    let rssMin = Infinity
    let rssMax = 0
    const result = await exportRecording({
      recordingDir: join(dir, 'rec'),
      outPath: join(dir, 'out.mp4'),
      outScale: 1,
      cutSilences: false,
      ffmpegPath: ffmpeg,
      onProgress: (done) => {
        if (done % 15 === 0) {
          const rss = process.memoryUsage.rss() / 1024 / 1024
          rssMin = Math.min(rssMin, rss)
          rssMax = Math.max(rssMax, rss)
        }
      }
    })
    const elapsed = (Date.now() - t0) / 1000
    const fps = result.frames / elapsed
    console.log(
      `${W}x${H} ${secs}s @30fps out: ${result.frames} frames in ${elapsed.toFixed(1)}s = ${fps.toFixed(2)} fps render ` +
        `(realtime factor ${(fps / 30).toFixed(2)}x). A 10-min 1080p60 export at this rate: ` +
        `${((36000 / fps) / 3600).toFixed(1)} h`
    )
    console.log(`RSS during export: min ${rssMin.toFixed(0)} MB, max ${rssMax.toFixed(0)} MB (flat if max-min is small)`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

void main()
