import { describe, expect, it } from 'vitest'
import type { ScreenSize } from '../recording/types'
import type { CameraPath } from './zoomPlanner'
import { bubbleAt, closenessAt, defaultWebcamBubbleOptions, GONE_WIDTH, partFor, planWebcamBubble, type BubbleAction } from './webcamBubble'

const screen: ScreenSize = { width: 1920, height: 1080 }
const D = 10

/** flat camera at zoom 1 the whole time */
const idlePath = (): CameraPath => ({
  version: 1,
  screen,
  durationSec: D,
  keyframes: [
    { t: 0, cx: 960, cy: 540, zoom: 1 },
    { t: D, cx: 960, cy: 540, zoom: 1 }
  ]
})

/**
 * zoom 2.5 held on [2,6] with the camera clamped to the given corner of the
 * screen (clampCenter limits for zoom 2.5: cx in [384,1536], cy in [216,864])
 */
const zoomPath = (cx: number, cy: number): CameraPath => ({
  version: 1,
  screen,
  durationSec: D,
  keyframes: [
    { t: 0, cx: 960, cy: 540, zoom: 1 },
    { t: 2, cx: 960, cy: 540, zoom: 1 },
    { t: 2.5, cx, cy, zoom: 2.5 },
    { t: 5.5, cx, cy, zoom: 2.5 },
    { t: 6, cx: 960, cy: 540, zoom: 1 },
    { t: D, cx: 960, cy: 540, zoom: 1 }
  ]
})

const opts = (over: Partial<ReturnType<typeof defaultWebcamBubbleOptions>> = {}) => ({
  ...defaultWebcamBubbleOptions(screen, D, 1920 / 1080, 4 / 3),
  ...over
})

describe('planWebcamBubble', () => {
  it('sits at the home corner (bottom-right) at full size when idle', () => {
    const path = planWebcamBubble(idlePath(), [], opts())
    for (const t of [0, 2.5, 5, 9.9]) {
      const r = bubbleAt(path, t)
      expect(r.w).toBeCloseTo(0.22, 5)
      expect(r.x).toBeCloseTo(1 - 0.03 - 0.22, 5)
      expect(r.y).toBeCloseTo(1 - 0.03 - r.h, 5)
    }
  })

  it('goes home when the zoom is in the middle, whichever way it is rounded', () => {
    for (const homeCorner of ['br', 'bl', 'tl', 'tr'] as const) {
      for (const off of [-3, -0.4, 0, 0.4, 3]) {
        const actions: BubbleAction[] = [{ start: 2, end: 6, x: 960 + off, y: 540 - off }]
        const r = bubbleAt(planWebcamBubble(zoomPath(960, 540), actions, opts({ homeCorner })), 4)
        expect(r.x < 0.5 ? 'l' : 'r').toBe(homeCorner[1])
        expect(r.y < 0.5 ? 't' : 'b').toBe(homeCorner[0])
      }
    }
  })

  it('covers no text while there is a corner without', () => {
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 960, y: 540 }]
    const covered = (place: { x: number; y: number }): number => (place.x > 0.5 || place.y < 0.5 ? 0.4 : 0)
    const r = bubbleAt(planWebcamBubble(zoomPath(960, 540), actions, opts({ covered })), 4)
    expect(r.x).toBeLessThan(0.5)
    expect(r.y).toBeGreaterThan(0.5)
  })

  it('shrinks and moves to the corner farthest from a top-left action', () => {
    // action at screen (200,150); clamped camera (384,216) -> vis starts at
    // (0,0), so the action appears at fraction (0.26, 0.35): top-left area
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const path = planWebcamBubble(zoomPath(384, 216), actions, opts())
    const r = bubbleAt(path, 4) // steady state, past the transition
    expect(r.w).toBeLessThan(0.22 * 0.7) // shrunk (0.62x)
    expect(r.w).toBeGreaterThan(0.22 * 0.55)
    expect(r.x).toBeGreaterThan(0.5) // right half
    expect(r.y).toBeGreaterThan(0.5) // bottom half
    // and it does not cover the action's output position
    expect(0.26).toBeLessThan(r.x)
    expect(0.35).toBeLessThan(r.y)
  })

  it('moves to the top-left corner for a bottom-right action', () => {
    // action at (1700,950); clamped camera (1536,864) -> vis starts at
    // (1152,648), action appears at fraction (0.71, 0.70): bottom-right area
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 1700, y: 950 }]
    const path = planWebcamBubble(zoomPath(1536, 864), actions, opts())
    const r = bubbleAt(path, 4)
    expect(r.x).toBeLessThan(0.5)
    expect(r.y).toBeLessThan(0.5)
    expect(r.x + r.w).toBeLessThan(0.71)
    expect(r.y + r.h).toBeLessThan(0.7)
  })

  it('returns to the home corner after the zoom ends', () => {
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const path = planWebcamBubble(zoomPath(384, 216), actions, opts())
    const r = bubbleAt(path, 9.5)
    expect(r.w).toBeCloseTo(0.22, 1)
    expect(r.x).toBeGreaterThan(0.6)
    expect(r.y).toBeGreaterThan(0.6)
  })

  it('keeps the bubble fully inside the content area at every keyframe', () => {
    const actions: BubbleAction[] = [
      { start: 2, end: 6, x: 200, y: 150 },
      { start: 7, end: 9, x: 1700, y: 950 }
    ]
    const path = planWebcamBubble(zoomPath(384, 216), actions, opts())
    for (const k of path.keyframes) {
      expect(k.x).toBeGreaterThanOrEqual(0.03 - 1e-9)
      expect(k.y).toBeGreaterThanOrEqual(0.03 - 1e-9)
      expect(k.x + k.w).toBeLessThanOrEqual(1 - 0.03 + 1e-9)
      expect(k.y + k.h).toBeLessThanOrEqual(1 - 0.03 + 1e-9)
      expect(k.w).toBeGreaterThan(0)
      expect(k.h).toBeGreaterThan(0)
    }
  })

  it('moves smoothly: no jump larger than the EMA step between keyframes', () => {
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const o = opts()
    const path = planWebcamBubble(zoomPath(384, 216), actions, o)
    const alpha = 1 / o.sampleHz / o.transitionSec
    for (let i = 1; i < path.keyframes.length; i++) {
      const a = path.keyframes[i - 1]!
      const b = path.keyframes[i]!
      // a target can jump at most ~1 in fraction space; the EMA step bounds
      // the per-keyframe delta (clamping only reduces it)
      expect(Math.abs(b.x - a.x)).toBeLessThanOrEqual(alpha * 1.0001)
      expect(Math.abs(b.y - a.y)).toBeLessThanOrEqual(alpha * 1.0001)
      expect(Math.abs(b.w - a.w)).toBeLessThanOrEqual(alpha * 0.22)
      expect(Math.abs(b.h - a.h)).toBeLessThanOrEqual(alpha * 0.22)
    }
  })

  it('is deterministic', () => {
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const a = planWebcamBubble(zoomPath(384, 216), actions, opts())
    const b = planWebcamBubble(zoomPath(384, 216), actions, opts())
    expect(a).toEqual(b)
  })

  it('works for vertical (9:16) views with rects still inside the content', () => {
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const path = planWebcamBubble(zoomPath(384, 216), actions, opts({ viewAspect: 9 / 16, contentAspect: 9 / 16 }))
    const r = bubbleAt(path, 4)
    expect(r.w).toBeLessThan(0.22)
    expect(r.x).toBeGreaterThanOrEqual(0.03 - 1e-9)
    expect(r.x + r.w).toBeLessThanOrEqual(1 - 0.03 + 1e-9)
    expect(r.y + r.h).toBeLessThanOrEqual(1 - 0.03 + 1e-9)
  })

  it('ignores actions outside the zoom window (idle camera stays home)', () => {
    // action listed but the camera never zooms (e.g. zoom disabled in project)
    const actions: BubbleAction[] = [{ start: 2, end: 6, x: 200, y: 150 }]
    const path = planWebcamBubble(idlePath(), actions, opts())
    const r = bubbleAt(path, 4)
    expect(r.w).toBeCloseTo(0.22, 5)
    expect(r.x).toBeCloseTo(1 - 0.03 - 0.22, 5)
  })
})

describe('bubbleAt', () => {
  it('interpolates between keyframes and clamps outside the range', () => {
    const path = planWebcamBubble(idlePath(), [], opts())
    const first = path.keyframes[0]!
    const last = path.keyframes[path.keyframes.length - 1]!
    expect(bubbleAt(path, -1)).toEqual({ x: first.x, y: first.y, w: first.w, h: first.h })
    expect(bubbleAt(path, 99)).toEqual({ x: last.x, y: last.y, w: last.w, h: last.h })
    const mid = bubbleAt(path, (first.t + path.keyframes[1]!.t) / 2)
    expect(mid.w).toBeGreaterThanOrEqual(Math.min(first.w, path.keyframes[1]!.w) - 1e-9)
    expect(mid.w).toBeLessThanOrEqual(Math.max(first.w, path.keyframes[1]!.w) + 1e-9)
  })

  it('moves evenly between keyframes instead of stopping at each one', () => {
    const path = planWebcamBubble(zoomPath(384, 216), [{ start: 2, end: 6, x: 1700, y: 950 }], opts({ homeCorner: 'tl' }))
    const x = (t: number): number => bubbleAt(path, t).w
    for (let t = 1.8; t < 2.4; t += 1 / 60) {
      const early = Math.abs(x(t + 0.002) - x(t))
      const middle = Math.abs(x(t + 0.01) - x(t + 0.008))
      expect(early).toBeGreaterThan(middle * 0.7)
      expect(early).toBeLessThan(middle * 1.4)
    }
  })
})

describe('the camera for a while', () => {
  it('goes to its other corner and back', () => {
    const path = planWebcamBubble(idlePath(), [], opts({ moves: [{ start: 3, end: 7, corner: 'tl' }] }))
    expect(bubbleAt(path, 1).x).toBeCloseTo(0.75, 2)
    expect(bubbleAt(path, 5)).toMatchObject({ x: expect.closeTo(0.03, 3), y: expect.closeTo(0.03, 3), w: expect.closeTo(0.22, 3) })
    expect(bubbleAt(path, 9).x).toBeCloseTo(0.75, 2)
  })
  it('keeps the chosen corner during a zoom, and only gets smaller', () => {
    const path = planWebcamBubble(zoomPath(1536, 864), [], opts({ moves: [{ start: 1, end: 9, corner: 'br' }] }))
    const r = bubbleAt(path, 4)
    expect(r.w).toBeCloseTo(0.22 * 0.62, 3)
    expect(r.x + r.w).toBeCloseTo(0.97, 3)
  })
  it('takes the size for this part instead of the usual one', () => {
    const path = planWebcamBubble(idlePath(), [], opts({ widthFrac: 0.33, normalSize: 1.5, moves: [{ start: 3, end: 7, size: 1 }] }))
    expect(bubbleAt(path, 1).w).toBeCloseTo(0.33, 3)
    expect(bubbleAt(path, 5).w).toBeCloseTo(0.22, 3)
  })
  it('goes away', () => {
    const path = planWebcamBubble(idlePath(), [], opts({ moves: [{ start: 3, end: 7, hidden: true }] }))
    expect(bubbleAt(path, 5).w).toBeLessThan(GONE_WIDTH)
    expect(bubbleAt(path, 9).w).toBeCloseTo(0.22, 3)
  })
  it('gets closer softly, and at a cut at once', () => {
    const moves = [{ start: 3, end: 7, closer: 1.4 }]
    const at = (t: number, cuts: number[] = []): number => closenessAt(moves, cuts, t, 0.8).closer
    expect([at(2), at(3), at(5), at(8)]).toEqual([1, expect.closeTo(1.2, 5), expect.closeTo(1.4, 5), 1])
    expect([at(2.95, [3]), at(3.01, [3])]).toEqual([1, expect.closeTo(1.4, 5)])
    for (let t = 2; t < 8; t += 0.02) expect(Math.abs(at(t + 0.02) - at(t))).toBeLessThan(0.04)
  })
  it('shows a part of the picture that has the shape of its place and lies in it', () => {
    const cam = { width: 1280, height: 720 }
    expect(partFor(cam, 400, 400)).toEqual({ x: 280, y: 0, w: 720, h: 720 })
    expect(partFor(cam, 1600, 900, { closer: 1.0001, aim: { x: 0, y: 0 } }).x).toBeCloseTo(0, 1)
    for (const x of [0, 0.3, 0.5, 1]) {
      for (const [w, h] of [[400, 400], [1600, 900], [300, 600]] as const) {
        const r = partFor(cam, w, h, { closer: 1.7, aim: { x, y: 0.42 } })
        expect(r.w / r.h).toBeCloseTo(w / h, 6)
        expect(r.x).toBeGreaterThanOrEqual(0)
        expect(r.x + r.w).toBeLessThanOrEqual(1280 + 1e-6)
        expect(r.y + r.h).toBeLessThanOrEqual(720 + 1e-6)
      }
    }
  })
})
