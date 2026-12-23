import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readRecordingMeta } from '../src/shared/recording/io'
import { planRecording } from '../src/shared/pipeline'
import { cameraAt } from '../src/shared/planner/zoomPlanner'

async function main(): Promise<void> {
  const dir = process.argv[2]
  if (!dir) {
    console.error('usage: vite-node scripts/plan.ts <recordingDir>')
    process.exit(1)
  }
  const meta = await readRecordingMeta(dir)
  const path = planRecording(meta)
  await writeFile(join(dir, 'camera.json'), JSON.stringify(path, null, 2) + '\n')
  const mid = cameraAt(path, path.durationSec / 2)
  console.log(`wrote ${join(dir, 'camera.json')}: ${path.keyframes.length} keyframes, camera at mid: zoom=${mid.zoom.toFixed(2)}`)
}

void main()
