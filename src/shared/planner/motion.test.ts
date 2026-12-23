import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { ZOOM_SPEEDS, type MotionSettings, type ProjectFile, type RecordedEvent } from '../recording/types'
import { makeTimelineMap } from '../audio/silence'
import { planScene, sceneAt, viewAt } from '../render/scenePlan'
import { glassAt, planGlasses } from './magnifier'
import { effectiveCameraPath, finishedZooms, zoomBlocks } from './projectEdits'
import { cameraAt, type CameraPath } from './zoomPlanner'

const screen = { width: 1920, height: 1080 }
const picture = { ...screen, draw: () => undefined }

const recording = (clicks: Array<[t: number, x: number, y: number]>, project: Partial<ProjectFile> = {}, durationSec = 30): RecordingMeta => ({
  manifest: {
    version: 1, app: 'punchin', createdAt: '2026-01-01T00:00:00Z', durationSec, status: 'complete', screen: { ...screen, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: {
    version: 1, clock: 'seconds-since-record-start',
    events: clicks.flatMap(([t, x, y]): RecordedEvent[] => [{ t: t - 0.1, type: 'move', x, y }, { t, type: 'click', x, y, button: 'left' }])
  },
  project: sanitizeProject({ version: 1, zooms: [], ...project })
})

const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)

/** largest change of the shown width from one sample to the next, in shares of the screen, away from cuts */
const jump = (path: CameraPath): number => {
  let most = 0
  for (let i = 1; i < path.keyframes.length; i++) {
    const [a, b] = [path.keyframes[i - 1]!, path.keyframes[i]!]
    if (path.cuts?.includes(b.t) && a.t === b.t) continue
    most = Math.max(most, Math.abs(1 / a.zoom - 1 / b.zoom))
  }
  return most
}

describe('speed of the camera', () => {
  /** how long it takes from the whole picture to fully zoomed in */
  const rise = (motion: MotionSettings): { secs: number; there: number } => {
    const path = effectiveCameraPath(recording([[8, 900, 500]], { motion }))
    const at = (z: number): number => { for (let t = 0; t < 30; t += 1 / 240) if (cameraAt(path, t).zoom >= z) return t; return NaN }
    return { secs: at(1.99) - at(1.01), there: at(1.99) }
  }

  it('gets quicker from calm to instant and is always there for the click', () => {
    const [calm, normal, quick, instant] = ZOOM_SPEEDS.map((speed) => rise({ speed }))
    expect(calm!.secs).toBeGreaterThan(normal!.secs * 1.3)
    expect(quick!.secs).toBeLessThan(normal!.secs * 0.7)
    expect(instant!.secs).toBeLessThan(1 / 60)
    for (const r of [calm, normal, quick, instant]) expect(r!.there).toBeLessThanOrEqual(8)
  })

  it('is there earlier and stays as long as asked for', () => {
    expect(rise({ leadSec: 1 }).there).toBeCloseTo(rise({}).there - 1, 1)
    const leaves = (staySec: number): number => zoomBlocks(recording([[8, 900, 500]], { motion: { staySec } }))[0]!.endSec
    expect(leaves(0.5)).toBeCloseTo(8.5, 1)
    expect(leaves(5)).toBeCloseTo(13, 1)
  })

  it('never changes which clicks share a zoom, because edits belong to a certain zoom', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = random(seed * 977)
      let t = 0.5
      const clicks = Array.from({ length: 12 }, (): [number, number, number] => [(t += 0.3 + r() * 5), r() * 1900, r() * 1060])
      const zooms = (motion: MotionSettings) => zoomBlocks(recording(clicks, { motion }, 80))
      const normal = zooms({})
      for (const speed of ZOOM_SPEEDS) for (const [leadSec, staySec] of [[0, 0.5], [1.5, 2.5], [0, 6], [1.5, 6]] as const) {
        const other = zooms({ speed, leadSec, staySec })
        expect(other.map((z) => z.clicks)).toEqual(normal.map((z) => z.clicks))
        other.forEach((z, i) => {
          expect(z.endSec).toBeGreaterThan(z.startSec)
          if (i > 0) expect(z.startSec).toBeGreaterThan(other[i - 1]!.endSec)
        })
      }
    }
  })
})

describe('instant zooms', () => {
  const clicks: Array<[number, number, number]> = [[5, 400, 300], [8.5, 1500, 800], [20, 960, 540]]

  it('cut to every place without a single picture in between', () => {
    const path = effectiveCameraPath(recording(clicks, { motion: { speed: 'instant' } }))
    expect(path.cuts!.length).toBe(5) // in, over, out, in, out
    for (const t of path.cuts!) expect(path.keyframes.filter((k) => k.t === t).length).toBe(2)
    expect(jump(path)).toBeLessThan(0.001)
    for (let t = 0; t < 30; t += 1 / 60) {
      const { zoom } = cameraAt(path, t)
      expect(zoom === 1 || Math.abs(zoom - 2) < 1e-3).toBe(true)
    }
  })

  it('can be chosen for one zoom while the others move', () => {
    const base = recording(clicks)
    const last = zoomBlocks(base).at(-1)!
    const zooms = [{ id: last.id, startSec: last.startSec, endSec: last.endSec, center: last.center, scale: 2, instant: true }]
    const path = effectiveCameraPath(recording(clicks, { zooms }))
    expect(path.cuts).toHaveLength(2)
    expect(cameraAt(path, path.cuts![0]! - 0.01).zoom).toBe(1)
    expect(cameraAt(path, path.cuts![0]!).zoom).toBeCloseTo(2, 3)
    expect(jump(path)).toBeLessThan(0.03) // the other ones are as soft as ever
  })

  it('survive cut pauses and the vertical shape', () => {
    const meta = recording(clicks, { motion: { speed: 'instant' }, aspect: '9:16' })
    const timeline = makeTimelineMap([{ start: 10, end: 17 }], 30)
    const plan = planScene(meta, { out: { width: 1080, height: 1920 }, aspect: '9:16', timeline })
    expect(plan.path.cuts!.length).toBeGreaterThan(1)
    expect(jump(plan.path)).toBeLessThan(0.001)
    for (let t = 0; t < 30; t += 0.05) {
      const v = viewAt(plan, t)
      expect(v.x).toBeGreaterThanOrEqual(-1e-6)
      expect(v.x + v.w).toBeLessThanOrEqual(1920 + 1e-6)
    }
  })
})

describe('motion blur', () => {
  const scenes = (motion: MotionSettings) => {
    const plan = planScene(recording([[8, 900, 500]], { motion }), { out: screen })
    return (t: number) => sceneAt(plan, t, picture)
  }
  const spread = (f: ReturnType<ReturnType<typeof scenes>>): number => (f.motion ? Math.abs(f.motion.from.w - f.motion.to.w) : 0)

  it('is there while the camera moves, stronger with a higher setting, and gone when it stands', () => {
    const [normal, strong, off] = [scenes({}), scenes({ blur: 2 }), scenes({ blur: 0 })]
    expect(spread(normal(7.3))).toBeGreaterThan(5)
    expect(spread(strong(7.3))).toBeCloseTo(2 * spread(normal(7.3)), 0)
    expect(spread(normal(3))).toBe(0)
    expect(spread(normal(9))).toBeLessThan(1e-3)
    expect(off(7.3).motion).toBeUndefined()
  })

  it('does not smear a cut of the camera', () => {
    const plan = planScene(recording([[8, 900, 500]], { motion: { speed: 'instant', blur: 2 } }), { out: screen })
    for (let t = 7; t < 12; t += 1 / 240) expect(spread(sceneAt(plan, t, picture))).toBeLessThan(1e-3)
  })
})

describe('the magnifying glass', () => {
  const click: Array<[number, number, number]> = [[8, 400, 300]]
  const glass = (more: Partial<ProjectFile['zooms'][number]> = {}, project: Partial<ProjectFile> = {}) => {
    const [b] = zoomBlocks(recording(click))
    return recording(click, { ...project, zooms: [{ id: b!.id, startSec: b!.startSec, endSec: b!.endSec, center: b!.center, scale: 2.5, glass: true, ...more }] })
  }

  it('leaves the camera alone and enlarges the spot', () => {
    const meta = glass()
    const plan = planScene(meta, { out: screen })
    for (let t = 0; t < 30; t += 0.1) expect(viewAt(plan, t)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 })
    expect(sceneAt(plan, 8, picture).glass).toMatchObject({ x: 400, y: 300, zoom: 2.5, open: 1 })
    expect(sceneAt(plan, 3, picture).glass).toBeNull()
    expect(sceneAt(plan, 20, picture).glass).toBeNull()
  })

  it('opens and closes without a jump', () => {
    const plan = planScene(glass(), { out: screen })
    let before = 0
    for (let t = 5; t < 15; t += 1 / 60) {
      const open = sceneAt(plan, t, picture).glass?.open ?? 0
      expect(Math.abs(open - before)).toBeLessThan(0.12)
      before = open
    }
  })

  it('follows the pointer unless it is told to stay', () => {
    const events: RecordedEvent[] = [...Array(120)].map((_, i) => ({ t: 8 + i / 60, type: 'move', x: 400 + i * 8, y: 300 }))
    const end = (still: boolean): number => {
      const [z] = finishedZooms(glass({ still, moved: true, startSec: 6, endSec: 12 }), null)
      return glassAt(planGlasses([z!], events, { screen, durationSec: 30 }), 11.5)!.x
    }
    expect(end(true)).toBe(400)
    expect(end(false)).toBeGreaterThan(1250)
  })

  it('sends the camera picture of the user to the far corner', () => {
    const meta = glass({ center: { x: 1700, y: 950 } })
    const plan = planScene(meta, { out: screen, webcam: { width: 640, height: 480 } })
    const face = sceneAt(plan, 8.5, picture, picture).webcam!.rect
    expect(face.x).toBeLessThan(0.1)
    expect(face.y).toBeLessThan(0.1)
  })
})

describe('motion settings on disk', () => {
  it('keeps what is usable, drops what is normal', () => {
    const motion = (m: unknown) => sanitizeProject({ motion: m }).motion
    expect(motion({ speed: 'quick', blur: 9, leadSec: 0.5, staySec: 3 })).toEqual({ speed: 'quick', blur: 2, leadSec: 0.5, staySec: 3 })
    expect(motion({ speed: 'normal', blur: 1, leadSec: 0, staySec: 2.5 })).toBeUndefined()
    expect(motion({ speed: 'warp', blur: 'much' })).toBeUndefined()
    expect(motion({ blur: 0 })).toEqual({ blur: 0 })
  })
})
