import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectFile, RecordedEvent, RecordingManifest } from '../src/shared/recording/types'
import { StreamDirector, type StreamInput } from '../src/shared/stream/director'

/**
 * Plays the mouse of a real recording to the live camera and says what viewers would have seen: how often
 * the picture moves, and how well that agrees with the zooms the recording was given afterwards.
 * Only reads. usage: npm run judge:live -- <recordingDir> [--log]
 */
const STEP = 1 / 30

async function main(): Promise<void> {
  const dir = process.argv[2]
  if (!dir) throw new Error('usage: npm run judge:live -- <recordingDir> [--log]')
  const read = async <T>(name: string): Promise<T> => JSON.parse(await readFile(join(dir, name), 'utf8')) as T
  const { events } = await read<{ events: RecordedEvent[] }>('events.json')
  const { screen, durationSec } = await read<RecordingManifest>('recording.json')
  const project = await read<ProjectFile>('project.json')
  const wanted = (project.zooms ?? []).filter((z) => !('deleted' in z && z.deleted) && z.center && z.scale)

  const inputs = events.flatMap((e): StreamInput[] => {
    if (e.type === 'move') return [{ t: e.t, type: 'move', x: e.x, y: e.y }]
    if (e.type === 'down' || e.type === 'up') return [{ t: e.t, type: e.type, x: e.x, y: e.y, button: e.button }]
    if (e.type === 'window') return [{ t: e.t, type: 'window', areas: [e.bounds, ...(e.control ? [e.control] : [])] }]
    if (e.type === 'scroll' || e.type === 'typing') return [{ t: e.t, type: e.type }]
    return []
  })
  const director = new StreamDirector(screen, { auto: true, speed: 'normal' })
  director.push(inputs)

  let zoomIns = 0, pans = 0, zoomedSec = 0, movingSec = 0, agree = 0, both = 0, overlap = 0, pointerLost = 0
  let was = { zoom: 1, cx: screen.width / 2, cy: screen.height / 2 }
  let still = was
  let resting = 0
  for (let t = 0; t < durationSec; t += STEP) {
    const { view, cursor } = director.step(t)
    const now = { zoom: screen.width / view.w, cx: view.x + view.w / 2, cy: view.y + view.h / 2 }
    const speed = (Math.hypot(now.cx - was.cx, now.cy - was.cy) / view.w + Math.abs(Math.log(now.zoom / was.zoom))) / STEP
    resting = speed < 0.02 ? resting + STEP : 0
    if (speed >= 0.02) movingSec += STEP
    if (resting >= 0.2) {
      const went = now.zoom > 1.05 && still.zoom <= 1.05 ? 'in ' : now.zoom <= 1.05 && still.zoom > 1.05 ? 'out'
        : Math.hypot(now.cx - still.cx, now.cy - still.cy) > view.w * 0.03 || Math.abs(now.zoom - still.zoom) > 0.05 ? 'pan' : null
      if (went === 'in ') zoomIns++
      if (went === 'pan') pans++
      if (went && process.argv.includes('--log')) console.log(`${t.toFixed(1).padStart(6)}  ${went}  ${now.zoom.toFixed(2)}x at ${Math.round(now.cx)},${Math.round(now.cy)}`)
      if (went) still = now
    }
    was = now
    const zoomed = now.zoom > 1.1
    if (zoomed) zoomedSec += STEP
    if (cursor.visible && (cursor.x < view.x || cursor.y < view.y || cursor.x > view.x + view.w || cursor.y > view.y + view.h)) pointerLost += STEP
    const z = wanted.find((w) => t >= w.startSec && t < w.endSec)
    if (zoomed === !!z) agree += STEP
    if (zoomed && z) {
      const w = screen.width / z.scale!
      const h = screen.height / z.scale!
      const share = (a: number, al: number, b: number, bl: number): number => Math.max(0, Math.min(a + al, b + bl) - Math.max(a, b))
      both += STEP
      const common = share(view.x, view.w, z.center!.x - w / 2, w) * share(view.y, view.h, z.center!.y - h / 2, h)
      overlap += (STEP * common) / (view.w * view.h + w * h - common)
    }
  }
  const sec = (n: number): string => `${n.toFixed(0)} s`
  console.log(`${sec(durationSec)} long. Live: ${zoomIns} zooms, ${pans} times to another place, zoomed ${sec(zoomedSec)}, moving ${sec(movingSec)}, pointer out of the picture ${pointerLost.toFixed(1)} s`)
  if (wanted.length > 0) console.log(`Edited: ${wanted.length} zooms, ${sec(wanted.reduce((n, w) => n + w.endSec - w.startSec, 0))}. In or out agrees ${Math.round((100 * agree) / durationSec)}% of the time; both zoomed: ${Math.round((100 * overlap) / Math.max(both, STEP))}% the same picture`)
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
