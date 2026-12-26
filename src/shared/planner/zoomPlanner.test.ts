import { describe, expect, it } from 'vitest'
import type { RecordedEvent, ScreenSize } from '../recording/types'
import { mulberry32 } from '../generator/prng'
import {
  buildCameraPath,
  buildPathFromSegments,
  cameraAt,
  clampCenter,
  collectClickActions,
  defaultPlannerOptions,
  glide,
  planZoomSegments,
  visibleRect
} from './zoomPlanner'

const screen: ScreenSize = { width: 1920, height: 1080 }
const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
const move = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'move', x, y })
const opts = (durationSec = 12) => defaultPlannerOptions(screen, durationSec)

describe('collectClickActions', () => {
  it('groups nearby clicks in time and space into one action', () => {
    const actions = collectClickActions([click(2, 100, 100), click(2.3, 150, 120), click(2.6, 120, 90)], opts())
    expect(actions).toHaveLength(1)
    expect(actions[0]?.clicks).toBe(3)
  })

  it('separates clicks that are far apart in time', () => {
    const actions = collectClickActions([click(2, 100, 100), click(5, 100, 100)], opts())
    expect(actions).toHaveLength(2)
  })

  it('separates clicks that are far apart in space even at nearly the same time', () => {
    const actions = collectClickActions([click(2, 100, 100), click(2.1, 1500, 900)], opts())
    expect(actions).toHaveLength(2)
  })
})

describe('planZoomSegments', () => {
  it('starts before the first click (anticipation) and holds after the last', () => {
    const o = opts()
    const segs = planZoomSegments(collectClickActions([click(3, 500, 400), click(3.4, 520, 420)], o), o)
    expect(segs).toHaveLength(1)
    expect(segs[0]!.start).toBeLessThan(3)
    expect(segs[0]!.end).toBeGreaterThan(3.4)
  })

  it('never makes a zoom shorter than minZoomSec', () => {
    const o = opts()
    for (const t of [2, 5.5, 9]) {
      const segs = planZoomSegments(collectClickActions([click(t, 500, 400)], o), o)
      for (const s of segs) expect(s.end - s.start).toBeGreaterThanOrEqual(o.minZoomSec - 1e-9)
    }
  })

  it('merges zoom windows whose transitions overlap', () => {
    const o = opts()
    // far apart in space -> two actions, but their zoom windows overlap in time
    const segs = planZoomSegments(collectClickActions([click(2, 100, 100), click(2.8, 900, 700)], o), o)
    expect(segs).toHaveLength(1)
  })
})

describe('buildCameraPath', () => {
  it('produces strictly increasing keyframes starting at t=0 with zoom 1', () => {
    const path = buildCameraPath([click(3, 500, 400), move(3.2, 520, 420)], opts())
    expect(path.keyframes[0]).toMatchObject({ t: 0, zoom: 1 })
    for (let i = 1; i < path.keyframes.length; i++) {
      expect(path.keyframes[i]!.t).toBeGreaterThan(path.keyframes[i - 1]!.t)
    }
  })

  it('is fully zoomed in at the moment of the click', () => {
    const o = opts()
    const path = buildCameraPath([click(4, 500, 400)], o)
    expect(cameraAt(path, 4).zoom).toBeCloseTo(o.maxZoom, 6)
  })

  it('starts zooming in just before the action', () => {
    const o = opts()
    const path = buildCameraPath([click(4, 500, 400)], o)
    const mid = cameraAt(path, 4 - o.anticipationSec / 2)
    expect(mid.zoom).toBeGreaterThan(1.05)
    expect(mid.zoom).toBeLessThan(o.maxZoom)
  })

  it('zooms back out when idle and ends at zoom 1', () => {
    const o = opts()
    const path = buildCameraPath([click(4, 500, 400)], o)
    expect(cameraAt(path, o.durationSec).zoom).toBe(1)
    const after = 4 + o.holdSec + o.lingerSec + o.rampSec + 0.2
    expect(cameraAt(path, after).zoom).toBe(1)
  })

  it('keeps every visible rectangle inside the screen, including corner clicks', () => {
    const o = opts(12)
    const events: RecordedEvent[] = [
      click(1, 0, 0),
      click(4, 1919, 1079),
      click(7, 960, 0),
      move(5, 100, 100),
      move(5.2, 1800, 1000),
      ...Array.from({ length: 20 }, (_, i) => move(8 + i * 0.05, (i * 97) % 1920, (i * 61) % 1080))
    ]
    const path = buildCameraPath(events, o)
    for (let t = 0; t <= o.durationSec; t += 1 / 120) {
      const r = visibleRect(cameraAt(path, t), screen)
      expect(r.x).toBeGreaterThanOrEqual(-1e-6)
      expect(r.y).toBeGreaterThanOrEqual(-1e-6)
      expect(r.x + r.w).toBeLessThanOrEqual(screen.width + 1e-6)
      expect(r.y + r.h).toBeLessThanOrEqual(screen.height + 1e-6)
    }
  })

  it('never shows outside the screen for random event streams', () => {
    const rnd = mulberry32(42)
    for (let trial = 0; trial < 5; trial++) {
      const events: RecordedEvent[] = Array.from({ length: 30 }, () => {
        const t = rnd() * 12
        return rnd() < 0.4 ? click(t, rnd() * 1920, rnd() * 1080) : move(t, rnd() * 1920, rnd() * 1080)
      }).sort((a, b) => a.t - b.t)
      const o = opts(12)
      const path = buildCameraPath(events, o)
      for (let t = 0; t <= 12; t += 1 / 60) {
        const r = visibleRect(cameraAt(path, t), screen)
        expect(r.x).toBeGreaterThanOrEqual(-1e-6)
        expect(r.y).toBeGreaterThanOrEqual(-1e-6)
        expect(r.x + r.w).toBeLessThanOrEqual(screen.width + 1e-6)
        expect(r.y + r.h).toBeLessThanOrEqual(screen.height + 1e-6)
      }
    }
  })

  it('never makes a zoom shorter than about a second (sampled)', () => {
    const o = opts(18)
    const path = buildCameraPath([click(2, 100, 100), click(12, 1500, 900)], o)
    let spans = 0
    let inSpan = false
    let spanLen = 0
    let maxSpan = 0
    const dt = 1 / 240
    for (let t = 0; t <= 18; t += dt) {
      if (cameraAt(path, t).zoom > 1.05) {
        if (!inSpan) {
          inSpan = true
          spanLen = 0
          spans++
        }
        spanLen += dt
        maxSpan = Math.max(maxSpan, spanLen)
      } else {
        inSpan = false
      }
    }
    expect(spans).toBe(2)
    expect(maxSpan).toBeGreaterThanOrEqual(o.minZoomSec)
  })

  it('does not jitter: camera is exactly still during a hold with no mouse movement', () => {
    const path = buildCameraPath([click(4, 500, 400)], opts(12))
    const a = cameraAt(path, 4.2)
    const b = cameraAt(path, 4.5)
    const c = cameraAt(path, 4.7)
    expect(a).toEqual(b)
    expect(b).toEqual(c)
  })

  it('is continuous: no jumps between dense samples', () => {
    const o = opts(12)
    const events: RecordedEvent[] = [
      click(3, 300, 300),
      ...Array.from({ length: 40 }, (_, i) => move(3 + i * 0.05, 300 + i * 20, 300 + (i % 7) * 30)),
      click(8, 1500, 800)
    ]
    const path = buildCameraPath(events, o)
    const dt = 1 / 240
    let prev = cameraAt(path, 0)
    for (let t = dt; t <= 12; t += dt) {
      const cur = cameraAt(path, t)
      expect(Math.abs(cur.zoom - prev.zoom)).toBeLessThan(0.05)
      expect(Math.hypot(cur.cx - prev.cx, cur.cy - prev.cy)).toBeLessThan(40)
      prev = cur
    }
  })

  it('follows the mouse gently during a zoom (moves toward it, does not snap)', () => {
    const o = opts(12)
    const events: RecordedEvent[] = [
      click(3, 300, 300),
      ...Array.from({ length: 7 }, (_, i) => move(3.1 + i * 0.1, 300 + (i + 1) * 120, 300 + (i + 1) * 20))
    ]
    const path = buildCameraPath(events, o)
    const cam = cameraAt(path, 3.7)
    expect(cam.cx).toBeGreaterThan(600) // moved substantially toward the mouse
    expect(cam.cx).toBeLessThan(1050) // but did not snap to the last mouse position (1140)
    expect(cam.zoom).toBeCloseTo(o.maxZoom, 6)
    const r = visibleRect(cameraAt(path, 4.6), screen)
    expect(Math.abs(1140 - (r.x + r.w / 2))).toBeLessThan(r.w * 0.1) // it ends up nearly in the middle
  })

  it('stands still while the mouse works inside the picture, or only passes by', () => {
    const at = (events: RecordedEvent[]): number[] => {
      const path = buildCameraPath([move(0, 900, 500), click(3, 900, 500), ...events], opts(12))
      return Array.from({ length: 60 }, (_, i) => cameraAt(path, 3.2 + i / 60).cx)
    }
    const work = Array.from({ length: 30 }, (_, i) => move(3.1 + i * 0.05, 900 + 230 * Math.sin(i), 500 + 120 * Math.cos(i)))
    for (const cx of at(work)) expect(cx).toBeCloseTo(900, 3)
    for (const cx of at([move(3.4, 1100, 500), move(3.5, 1300, 500), move(3.7, 1000, 500)])) expect(cx).toBeCloseTo(900, 3)
  })

  it('goes after the mouse once, without stopping on the way or passing it', () => {
    const events = [move(0, 500, 500), click(3, 500, 500), ...Array.from({ length: 40 }, (_, i) => move(3.5 + i * 0.02, 500 + 15 * i, 500)), move(4.5, 1100, 500)]
    const path = buildCameraPath(events, opts(12))
    let last = cameraAt(path, 3).cx
    for (let t = 3; t < 5.3; t += 1 / 60) { // then it goes back out
      const { cx } = cameraAt(path, t)
      expect(cx).toBeGreaterThanOrEqual(last - 1e-3)
      expect(cx).toBeLessThanOrEqual(1100)
      last = cx
    }
    expect(last).toBeGreaterThan(1000)
  })

  it('stays at zoom 1 for the whole video when there are no clicks', () => {
    const o = opts(6)
    const path = buildCameraPath([move(1, 100, 100), move(2, 200, 200)], o)
    for (let t = 0; t <= 6; t += 0.1) expect(cameraAt(path, t).zoom).toBe(1)
    expect(visibleRect(cameraAt(path, 3), screen)).toEqual({ x: 0, y: 0, w: screen.width, h: screen.height })
  })
})

describe('clampCenter', () => {
  it('clamps a corner target so the visible rect stays on screen', () => {
    const c = clampCenter(0, 0, 2.5, screen)
    const r = visibleRect(c, screen)
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.y).toBeGreaterThanOrEqual(0)
    expect(r.x + r.w).toBeLessThanOrEqual(screen.width)
    expect(r.y + r.h).toBeLessThanOrEqual(screen.height)
  })
})

describe('a zoom made by hand that touches the end of the video', () => {
  const zoom = { start: 4, end: 10, x: 400, y: 300, zoom: 2.5, actionT0: 4.1, actionT1: 10, clicks: 0, still: true }
  it('stays where it is until the end instead of slowly drifting out', () => {
    const path = buildPathFromSegments([zoom], [], opts(10))
    for (const t of [5.5, 7, 9, 9.9]) expect(cameraAt(path, t).zoom).toBeCloseTo(2.5, 3)
    expect(cameraAt(path, 10).zoom).toBe(1)
  })
  it('costs only a few keyframes while it stands still', () => {
    expect(buildPathFromSegments([zoom], [], opts(10)).keyframes.filter((k) => k.t > 5.5 && k.t < 9.9)).toHaveLength(0)
  })
})

describe('camera motion', () => {
  /** a hand moving at mouse rate: eases between points and rests on them */
  const travel = (stops: Array<{ t: number; x: number; y: number }>): RecordedEvent[] => {
    const ev: RecordedEvent[] = []
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1]!
      const b = stops[i]!
      for (let t = a.t; t < b.t; t += 1 / 125) {
        const u = Math.min(1, (t - a.t) / ((b.t - a.t) * 0.7))
        const e = u * u * (3 - 2 * u)
        ev.push(move(t, a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e))
      }
    }
    return ev
  }

  it('glides while following: it never stops and starts between mouse events', () => {
    const o = opts(12)
    const events = [click(3, 300, 500), ...travel([{ t: 3, x: 300, y: 500 }, { t: 5, x: 1700, y: 500 }]), click(5, 1700, 500)]
      .sort((a, b) => a.t - b.t)
    const path = buildCameraPath(events, o)
    // speed sampled finer than the mouse events, over the middle of the move
    const speed: number[] = []
    for (let t = 3.7; t < 4.2; t += 1 / 480) speed.push((cameraAt(path, t + 1 / 480).cx - cameraAt(path, t).cx) * 480)
    expect(Math.min(...speed)).toBeGreaterThan(100)
    for (let i = 1; i < speed.length; i++) expect(Math.abs(speed[i]! - speed[i - 1]!)).toBeLessThan(120)
  })

  it('has every click on screen, well inside the edge, however far apart they are', () => {
    const rnd = mulberry32(5)
    for (let trial = 0; trial < 40; trial++) {
      const stops = [{ t: 0, x: 960, y: 540 }]
      while (stops[stops.length - 1]!.t < 16) {
        stops.push({ t: stops[stops.length - 1]!.t + 0.9 + rnd() * 2.5, x: 40 + rnd() * 1840, y: 40 + rnd() * 1000 })
      }
      const clicks = stops.slice(1).map((s) => click(s.t, s.x, s.y))
      const path = buildCameraPath([...travel(stops), ...clicks].sort((a, b) => a.t - b.t), opts(20))
      for (const c of clicks) {
        if (c.type !== 'click') continue
        const r = visibleRect(cameraAt(path, c.t), screen)
        // 5% inside the view, unless the screen itself ends there
        expect(c.x).toBeGreaterThanOrEqual(Math.min(c.x, r.x + r.w * 0.05 * (r.x > 1 ? 1 : 0)))
        expect(c.x).toBeGreaterThanOrEqual(r.x)
        expect(c.x).toBeLessThanOrEqual(r.x + r.w)
        expect(c.y).toBeGreaterThanOrEqual(r.y)
        expect(c.y).toBeLessThanOrEqual(r.y + r.h)
      }
    }
  })

  it('stays zoomed in while the user keeps typing, then zooms out', () => {
    const typing = Array.from({ length: 12 }, (_, i): RecordedEvent => ({ t: 3.4 + i * 0.4, type: 'typing' }))
    const path = buildCameraPath([click(3, 500, 400), ...typing], opts(15))
    expect(cameraAt(path, 7.5).zoom).toBeCloseTo(opts().maxZoom, 6) // last key at 7.8
    expect(cameraAt(path, 11.6).zoom).toBe(1)
  })

  it('zooms less when that is what it takes to show clicks that belong together', () => {
    const o = opts()
    const segs = planZoomSegments(collectClickActions([click(3, 500, 300), click(3.6, 1300, 600)], o), o)
    expect(segs).toHaveLength(1)
    expect(segs[0]!.zoom).toBeLessThan(o.maxZoom)
    expect(800).toBeLessThanOrEqual((screen.width / segs[0]!.zoom) * 0.71)
    expect(segs[0]!.x).toBe(900)
  })

  it('glides: soft at both ends, landing softer than it starts, no bounce', () => {
    expect(glide(0)).toBe(0)
    expect(glide(1)).toBe(1)
    let prev = 0
    for (let u = 0.01; u <= 1; u += 0.01) {
      expect(glide(u)).toBeGreaterThan(prev)
      expect(glide(u)).toBeLessThanOrEqual(1)
      prev = glide(u)
    }
    expect(glide(0.05)).toBeLessThan(0.01) // no snap at the start
    expect(glide(0.95)).toBeGreaterThan(0.999)
    expect(glide(0.5)).toBeGreaterThan(0.7)
    const path = buildCameraPath([click(4, 500, 400)], opts(12))
    for (let t = 0; t <= 12; t += 1 / 60) {
      const z = cameraAt(path, t).zoom
      expect(z).toBeGreaterThanOrEqual(1)
      expect(z).toBeLessThanOrEqual(opts().maxZoom + 1e-9)
    }
  })

  /** largest change of the picture's speed from one frame to the next: size (log per second), position (views per second) */
  const roughness = (path: ReturnType<typeof buildCameraPath>, until: number): { zoom: number; pan: number } => {
    const worst = { zoom: 0, pan: 0 }
    let was: { zoom: number; pan: number } | null = null
    for (let k = 1; k < until * 60; k++) {
      const a = cameraAt(path, (k - 1) / 60)
      const b = cameraAt(path, k / 60)
      const now = { zoom: Math.log(b.zoom / a.zoom) * 60, pan: (Math.hypot(b.cx - a.cx, b.cy - a.cy) * 60 * b.zoom) / screen.width }
      if (was) {
        worst.zoom = Math.max(worst.zoom, Math.abs(now.zoom - was.zoom))
        worst.pan = Math.max(worst.pan, Math.abs(now.pan - was.pan))
      }
      was = now
    }
    return worst
  }

  it('never changes speed abruptly, whatever is clicked', () => {
    const rnd = mulberry32(11)
    for (let trial = 0; trial < 20; trial++) {
      const stops = [{ t: 0, x: 960, y: 540 }]
      while (stops[stops.length - 1]!.t < 24) stops.push({ t: stops[stops.length - 1]!.t + 1 + rnd() * 5, x: rnd() * 1920, y: rnd() * 1080 })
      const clicks = stops.slice(1).map((s) => click(s.t, s.x, s.y))
      const r = roughness(buildCameraPath([...travel(stops), ...clicks].sort((a, b) => a.t - b.t), opts(32)), 32)
      expect(r.zoom).toBeLessThan(0.3)
      expect(r.pan).toBeLessThan(0.45)
    }
  })

  it('goes straight from one action to the next instead of out and in again', () => {
    const path = buildCameraPath([click(4, 300, 300), click(7.6, 1600, 800)], opts(14))
    let least = Infinity
    for (let t = 4; t < 7.6; t += 1 / 60) least = Math.min(least, cameraAt(path, t).zoom)
    expect(least).toBeGreaterThan(1.25)
    // there in time: the click is in the free middle of the picture
    const seen = visibleRect(cameraAt(path, 7.6), screen)
    expect(Math.abs(1600 - (seen.x + seen.w / 2))).toBeLessThan(seen.w * 0.3)
    expect(cameraAt(path, 8.4).cx).toBeCloseTo(clampCenter(1600, 800, 2, screen).cx, 0)
    // with more time between them it does return to the full screen
    const apart = buildCameraPath([click(4, 300, 300), click(14, 1600, 800)], opts(20))
    expect(cameraAt(apart, 9).zoom).toBe(1)
  })

  /** how often the camera changes between going in and going out */
  const turns = (path: ReturnType<typeof buildCameraPath>, until: number): number => {
    let count = 0
    let going = 0
    let far = 1
    for (let t = 0; t <= until; t += 1 / 60) {
      const z = cameraAt(path, t).zoom
      if (Math.abs(z - far) > 0.1) {
        if (Math.sign(z - far) !== going) count++
        going = Math.sign(z - far)
        far = z
      } else if ((z - far) * going > 0) far = z
    }
    return count
  }

  it('goes in once and out once while the user keeps clicking, near or far, slowly or fast', () => {
    const rnd = mulberry32(3)
    for (let trial = 0; trial < 20; trial++) {
      const clicks: RecordedEvent[] = []
      for (let t = 3; t < 40; t += 0.5 + rnd() * 5) clicks.push(click(t, rnd() * 1920, rnd() * 1080))
      expect(turns(buildCameraPath(clicks, opts(50)), 50)).toBe(2)
    }
  })
})
