import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { effectiveTimeline } from '../src/shared/edit/cuts'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { cutBy } from '../src/shared/planner/sections'
import { effectiveCameraPath, zoomBlocks } from '../src/shared/planner/projectEdits'
import { cameraAt, type CameraPath } from '../src/shared/planner/zoomPlanner'
import type { RecordingMeta } from '../src/shared/recording/io'
import type { ProjectFile, RecordedEvent, RecordingManifest, Rect } from '../src/shared/recording/types'
import type { ScreenLayout } from '../src/shared/screen/layout'
import { readLayout } from '../src/shared/screen/read'

/**
 * The zooms Zoomies makes by itself, before and after it could read the screen: how often they move, whether they cut
 * through text, and how well they agree with zooms the recording was given by hand or by an AI program.
 * Only reads the recording. usage: npm run judge:zooms -- <recordingDir> [--log] [--layout=<file to use instead of reading>]
 */
const STEP = 0.1

async function main(): Promise<void> {
  const dir = process.argv[2]
  if (!dir) throw new Error('usage: npm run judge:zooms -- <recordingDir> [--log]')
  const read = async <T>(name: string): Promise<T> => JSON.parse(await readFile(join(dir, name), 'utf8')) as T
  const { events } = await read<{ events: RecordedEvent[] }>('events.json')
  const manifest = await read<RecordingManifest>('recording.json')
  const project = await read<ProjectFile>('project.json')
  const { screen, durationSec } = manifest
  const given = process.argv.find((a) => a.startsWith('--layout='))?.slice(9)
  const layout: ScreenLayout = given && existsSync(given) ? JSON.parse(await readFile(given, 'utf8')) as ScreenLayout
    : await readLayout(resolveFfmpegPath(), join(dir, manifest.files.video), screen, durationSec, events)
  const wanted = project.zooms.filter((z) => z.added && !z.disabled)
  const timeline = effectiveTimeline([], project, durationSec)
  const alone: ProjectFile = { ...project, zooms: [], autoZoom: true }
  const meta = (l?: ScreenLayout, words = true): RecordingMeta =>
    ({ manifest, events: { version: 1, clock: 'seconds-since-record-start', events }, project: words ? alone : { ...alone, captions: undefined }, ...(l ? { layout: l } : {}) })

  const judge = (path: CameraPath, log = false): string[] => {
    let [ins, moves, zoomed, moving, agree, agreeKept, kept, both, overlap, cut, cutSec, resting] = Array<number>(12).fill(0) as [number, number, number, number, number, number, number, number, number, number, number, number]
    let was = cameraAt(path, 0)
    let still = was
    let cutting = false
    for (let t = 0; t < durationSec; t += STEP) {
      const now = cameraAt(path, t)
      const speed = (Math.hypot(now.cx - was.cx, now.cy - was.cy) / (screen.width / now.zoom) + Math.abs(Math.log(now.zoom / was.zoom))) / STEP
      const at: Rect = { x: now.cx - screen.width / now.zoom / 2, y: now.cy - screen.height / now.zoom / 2, w: screen.width / now.zoom, h: screen.height / now.zoom }
      resting = speed < 0.02 ? resting + STEP : 0
      if (speed >= 0.02) moving += STEP
      if (resting >= 0.2) {
        if (now.zoom > 1.05 && still.zoom <= 1.05) ins++
        else if (now.zoom > 1.05 && (Math.hypot(now.cx - still.cx, now.cy - still.cy) > at.w * 0.03 || Math.abs(now.zoom - still.zoom) > 0.05)) moves++
        still = now
      }
      was = now
      const isIn = now.zoom > 1.1
      if (isIn) zoomed += STEP
      const look = layout.looks.find((l) => t >= l.start && t < l.end)
      if (isIn && look && resting >= 0.2 && cutBy(at, look.lines).length > 0) {
        cutSec += STEP
        if (!cutting) {
          cut++
          if (log) console.log(`cut at ${t.toFixed(1)}: ${JSON.stringify(cutBy(at, look.lines)[0])} by ${JSON.stringify(at)}`)
        }
        cutting = true
      } else if (!isIn || !look) cutting = false
      const seen = !timeline?.cuts.some((c) => t >= c.start && t < c.end)
      const z = wanted.find((w) => t >= w.startSec && t < w.endSec)
      if (seen) kept += STEP
      if (isIn === !!z) {
        agree += STEP
        if (seen) agreeKept += STEP
      }
      if (isIn && z) {
        const [w, h] = [screen.width / z.scale, screen.height / z.scale]
        const share = (a: number, al: number, b: number, bl: number): number => Math.max(0, Math.min(a + al, b + bl) - Math.max(a, b))
        const common = share(at.x, at.w, z.center.x - w / 2, w) * share(at.y, at.h, z.center.y - h / 2, h)
        both += STEP
        overlap += (STEP * common) / (at.w * at.h + w * h - common)
      }
    }
    const per = (a: number, b: number): string => (wanted.length > 0 ? `${Math.round((100 * a) / Math.max(b, STEP))}%` : '-')
    return [`${ins} / ${moves}`, `${zoomed.toFixed(0)} s`, `${moving.toFixed(0)} s`, `${cut} (${cutSec.toFixed(0)} s)`, per(agree, durationSec), per(agreeKept, kept), per(overlap, both)]
  }
  const columns = [judge(effectiveCameraPath(meta())), judge(effectiveCameraPath(meta(layout, false))), judge(effectiveCameraPath(meta(layout)), process.argv.includes('--log')),
    ...(wanted.length > 0 ? [judge(effectiveCameraPath({ ...meta(layout), project: { ...alone, zooms: wanted, autoZoom: false } }))] : [])]
  const rows = ['Zooms / moves inside', 'Zoomed in', 'Picture in motion', 'Text cut at the edge', 'In or out as in the edit', '... in what was kept', 'Same part, both in']
  console.log(`\n${durationSec.toFixed(0)} s\n| | Before | Now, no captions | Now | ${wanted.length > 0 ? 'The edit |' : ''}\n|---|---|---|---|${wanted.length > 0 ? '---|' : ''}`)
  rows.forEach((r, i) => console.log(`| ${r} | ${columns.map((c) => c[i]).join(' | ')} |`))
  if (process.argv.includes('--log')) {
    for (const z of zoomBlocks(meta(layout))) console.log(`${z.id.padEnd(8)} ${z.startSec.toFixed(1).padStart(6)}-${z.endSec.toFixed(1).padEnd(6)} ${z.scale.toFixed(2)}x at ${z.center.x},${z.center.y}`)
    for (const z of [...wanted].sort((a, b) => a.startSec - b.startSec)) console.log(`edit     ${z.startSec.toFixed(1).padStart(6)}-${z.endSec.toFixed(1).padEnd(6)} ${z.scale.toFixed(2)}x at ${z.center.x},${z.center.y}`)
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
