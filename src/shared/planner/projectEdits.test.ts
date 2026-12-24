import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import type { ProjectFile, RecordedEvent } from '../recording/types'
import { makeTimelineMap } from '../audio/silence'
import { planRecording } from '../pipeline'
import { cameraAt, visibleRect } from './zoomPlanner'
import { autoZoomSegments, effectiveCameraPath, editZoom, effectiveZoomSegments, finishedPointer, finishedZooms, freeSpan, removeZoom, yieldToOwnZooms, zoomBlocks, zoomGapSec } from './projectEdits'

const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
const move = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'move', x, y })

const meta = (events: RecordedEvent[], project: Partial<ProjectFile> = {}, durationSec = 12): RecordingMeta => ({
  manifest: {
    version: 1,
    app: 'zoomies',
    createdAt: new Date(0).toISOString(),
    durationSec,
    screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events },
  project: { ...defaultProjectFile(), ...project }
})

/** max planned zoom over a time window (cameraAt, no spring) */
const maxZoomIn = (path: ReturnType<typeof effectiveCameraPath>, t0: number, t1: number): number => {
  let m = 0
  for (let t = t0; t <= t1; t += 0.05) m = Math.max(m, cameraAt(path, t).zoom)
  return m
}

// two clicks far apart in time and space -> two separate zoom segments
const twoClicks = [click(2, 300, 300), move(2.5, 320, 310), click(8, 1500, 800), move(8.5, 1480, 790)]

describe('autoZoomSegments', () => {
  it('lists the automatic zooms with stable ids', () => {
    const m = meta(twoClicks)
    const zooms = autoZoomSegments(m)
    expect(zooms.length).toBe(2)
    expect(zooms.map((z) => z.id)).toEqual(['auto-0', 'auto-1'])
    expect(zooms[0]!.clicks).toBe(1)
    expect(zooms[0]!.scale).toBeGreaterThan(1)
    // ids are deterministic across calls
    expect(autoZoomSegments(m).map((z) => z.id)).toEqual(['auto-0', 'auto-1'])
  })

  it('lists nothing when there are no clicks', () => {
    expect(autoZoomSegments(meta([move(1, 100, 100)]))).toEqual([])
  })
})

describe('yieldToOwnZooms', () => {
  it('ends planned zooms where the user took over, and switches later ones off', () => {
    const m = meta(twoClicks)
    const [first, second] = autoZoomSegments(m)
    const during = first!.startSec + 1.2
    const p = yieldToOwnZooms(m, during)
    expect(p.zooms.find((z) => z.id === first!.id)).toMatchObject({ startSec: first!.startSec, endSec: during, moved: true })
    expect(p.zooms.find((z) => z.id === second!.id)).toMatchObject({ disabled: true })
    expect(yieldToOwnZooms(m).zooms).toEqual([])
  })
})

describe('effectiveCameraPath', () => {
  it('equals the automatic plan when the project has no edits', () => {
    const m = meta(twoClicks)
    expect(effectiveCameraPath(m)).toEqual(planRecording(m))
  })

  it('disabling a zoom keeps the camera at full screen during that action', () => {
    const zooms = autoZoomSegments(meta(twoClicks))
    const first = zooms[0]!
    const m = meta(twoClicks, {
      zooms: [{ id: first.id, startSec: first.startSec, endSec: first.endSec, center: first.center, scale: first.scale, disabled: true }]
    })
    const path = effectiveCameraPath(m)
    // during the first action the camera never zooms...
    expect(maxZoomIn(path, first.startSec, first.endSec)).toBe(1)
    // ...but the second zoom still happens
    const second = zooms[1]!
    expect(maxZoomIn(path, second.startSec, second.endSec)).toBeCloseTo(second.scale, 5)
  })

  it('a per-zoom scale override wins over zoom strength', () => {
    const zooms = autoZoomSegments(meta(twoClicks))
    const m = meta(twoClicks, {
      zoomStrength: 2,
      zooms: [
        { id: zooms[0]!.id, startSec: 0, endSec: 0, center: { x: 0, y: 0 }, scale: 1.5 }
      ]
    })
    const path = effectiveCameraPath(m)
    expect(maxZoomIn(path, zooms[0]!.startSec, zooms[0]!.endSec)).toBeCloseTo(1.5, 5)
    // the non-overridden zoom is scaled by strength
    expect(maxZoomIn(path, zooms[1]!.startSec, zooms[1]!.endSec)).toBeCloseTo(zooms[1]!.scale * 2, 5)
  })

  it('zoom strength below 1 never zooms out past full screen', () => {
    const m = meta(twoClicks, { zoomStrength: 0.2 })
    const path = effectiveCameraPath(m)
    expect(maxZoomIn(path, 0, 12)).toBe(1)
  })

  it('a center override moves the camera but never outside the screen', () => {
    const zooms = autoZoomSegments(meta(twoClicks))
    const m = meta(twoClicks, {
      zooms: [
        { id: zooms[0]!.id, startSec: 0, endSec: 0, center: { x: 99999, y: -5000 }, scale: 4 }
      ]
    })
    const path = effectiveCameraPath(m)
    const screen = { width: 1920, height: 1080 }
    for (let t = 0; t <= 12; t += 0.1) {
      const cam = cameraAt(path, t)
      const r = visibleRect(cam, screen)
      expect(r.x).toBeGreaterThanOrEqual(-1e-6)
      expect(r.y).toBeGreaterThanOrEqual(-1e-6)
      expect(r.x + r.w).toBeLessThanOrEqual(screen.width + 1e-6)
      expect(r.y + r.h).toBeLessThanOrEqual(screen.height + 1e-6)
    }
    // and the camera actually moved toward the requested corner
    let maxCx = 0
    for (let t = zooms[0]!.startSec; t <= zooms[0]!.endSec; t += 0.05) {
      maxCx = Math.max(maxCx, cameraAt(path, t).cx)
    }
    expect(maxCx).toBeGreaterThan(1600)
  })

  it('still ends at full screen with edits applied', () => {
    const zooms = autoZoomSegments(meta(twoClicks))
    const m = meta(twoClicks, {
      zoomStrength: 1.5,
      zooms: [{ id: zooms[1]!.id, startSec: 0, endSec: 0, center: { x: 100, y: 100 }, scale: 3 }]
    })
    const path = effectiveCameraPath(m)
    const last = path.keyframes[path.keyframes.length - 1]!
    expect(last.zoom).toBe(1)
    expect(last.t).toBe(12)
  })

  it('ignores edits for unknown zoom ids', () => {
    const m = meta(twoClicks, {
      zooms: [{ id: 'auto-99', startSec: 0, endSec: 0, center: { x: 0, y: 0 }, scale: 4, disabled: true }]
    })
    expect(effectiveCameraPath(m)).toEqual(planRecording(meta(twoClicks)))
  })
})

describe('zooms edited by hand', () => {
  const edited = (change: (p: ReturnType<typeof meta>) => ReturnType<typeof meta>['project']) => {
    const m = meta(twoClicks)
    return { ...m, project: change(m) }
  }
  it('takes the times of a moved zoom and keeps the other', () => {
    const [first, second] = zoomBlocks(meta(twoClicks))
    const m = edited((x) => editZoom(x.project, first!, { startSec: first!.startSec + 0.3, endSec: first!.endSec + 0.3, moved: true }))
    const after = zoomBlocks(m)
    expect(after[0]!.startSec).toBeCloseTo(first!.startSec + 0.3, 6)
    expect(after[1]).toEqual(second)
  })
  it('never lets two zooms run into each other', () => {
    const [first, second] = zoomBlocks(meta(twoClicks))
    const m = edited((x) => editZoom(x.project, first!, { endSec: second!.startSec + 1, moved: true }))
    const [a, b] = effectiveZoomSegments(m)
    expect(b!.start - a!.end).toBeGreaterThanOrEqual(zoomGapSec(m) - 1e-9)
  })
  it('adds an own zoom in free space, and removing it leaves no trace', () => {
    const [first] = zoomBlocks(meta(twoClicks))
    expect(freeSpan(meta(twoClicks), first!.startSec + 0.1)).toBeNull()
    const m = edited((x) => ({ ...x.project, zooms: [{ id: 'own-1', startSec: 9.5, endSec: 11, center: { x: 100, y: 100 }, scale: 1.8, added: true }] }))
    const own = zoomBlocks(m).find((z) => z.id === 'own-1')!
    expect(own).toMatchObject({ added: true, scale: 1.8 })
    expect(removeZoom(m.project, own).zooms).toEqual([])
    expect(removeZoom(m.project, first!).zooms.find((z) => z.id === first!.id)?.disabled).toBe(true)
  })
})

describe('staying zoomed in', () => {
  const least = (path: ReturnType<typeof effectiveCameraPath>, t0: number, t1: number): number => {
    let m = 9
    for (let t = t0; t <= t1; t += 0.05) m = Math.min(m, cameraAt(path, t).zoom)
    return m
  }
  const apart = [click(3, 300, 300), click(13, 1500, 800)]

  it('stays between planned zooms, but leaves where the user made a zoom end', () => {
    expect(least(effectiveCameraPath(meta(twoClicks, {}, 14)), 2, 8)).toBeGreaterThan(1.7)
    const [first] = zoomBlocks(meta(twoClicks, {}, 14))
    const project = editZoom(defaultProjectFile(), first!, { startSec: 1, endSec: 3, moved: true })
    expect(least(effectiveCameraPath(meta(twoClicks, project, 14)), 4.5, 6)).toBe(1)
  })
  it('stays when a cut brings two zooms close together', () => {
    const m = meta(apart, {}, 20)
    expect(least(effectiveCameraPath(m), 3, 13)).toBe(1)
    const timeline = makeTimelineMap([{ start: 5, end: 10 }], 20)
    expect(least(effectiveCameraPath(m, timeline), 3, timeline.toNew(13))).toBeGreaterThan(1.7)
  })
  it('does not change the strength from zoom to zoom, unless the user did', () => {
    const wide = [click(3, 300, 300), click(3.8, 1500, 800), click(8, 400, 400)]
    const [a, b] = effectiveZoomSegments(meta(wide, {}, 14))
    expect(b!.zoom).toBe(a!.zoom)
    const own = editZoom(defaultProjectFile(), zoomBlocks(meta(wide, {}, 14))[1]!, { scale: 3 })
    expect(effectiveZoomSegments(meta(wide, own, 14)).map((z) => z.zoom)).toEqual([a!.zoom, 3])
  })
})

describe('camera in a video with cuts', () => {
  const screen = { width: 1920, height: 1080 }
  const viewsAt = (m: RecordingMeta, cuts: Array<{ start: number; end: number }>) => {
    const timeline = makeTimelineMap(cuts, m.manifest.durationSec)
    const path = effectiveCameraPath(m, timeline)
    return { timeline, path }
  }
  it('does not jump where a pause was cut out in the middle of a zoom', () => {
    // the second cut takes away most of the time the camera has to zoom in
    const { timeline, path } = viewsAt(meta(twoClicks), [{ start: 3, end: 5 }, { start: 7, end: 7.8 }])
    for (let t = 1 / 60; t < timeline.durationNew; t += 1 / 60) {
      expect(Math.abs(Math.log(cameraAt(path, t).zoom / cameraAt(path, t - 1 / 60).zoom)) * 60).toBeLessThan(3)
    }
    expect(cameraAt(path, timeline.toNew(8)).zoom).toBeCloseTo(2, 3)
    expect(cameraAt(path, timeline.durationNew).zoom).toBe(1)
  })
  it('keeps the pointer in sight and leaves out zooms whose action was cut out', () => {
    const { timeline, path } = viewsAt(meta(twoClicks), [{ start: 0.5, end: 6 }])
    const r = visibleRect(cameraAt(path, timeline.toNew(8)), screen)
    expect(1500).toBeGreaterThan(r.x)
    expect(1500).toBeLessThan(r.x + r.w)
    expect(finishedZooms(meta(twoClicks), timeline)).toHaveLength(1)
  })
  it('puts the pointer where the timeline puts it', () => {
    const timeline = makeTimelineMap([{ start: 2, end: 3 }, { start: 5, end: 7.5 }], 12)
    const events = Array.from({ length: 120 }, (_, i) => move(i / 10, i, i))
    finishedPointer(events, timeline).forEach((e, i) => expect(e.t).toBeCloseTo(timeline.toNew(events[i]!.t), 9))
  })
})
