import { describe, expect, it } from 'vitest'
import type { ScreenSize } from '../recording/types'
import { mulberry32 } from '../generator/prng'
import { cameraAt, type CameraPath } from './zoomPlanner'
import { followVertically, planVerticalCamera, portraitRect } from './verticalPlanner'

const screen: ScreenSize = { width: 1920, height: 1080 }
const aspect = 9 / 16

describe('portraitRect', () => {
  it('stays fully inside the screen for corners and seeded random centers and zooms', () => {
    const rnd = mulberry32(7)
    const cases: [number, number, number][] = [
      [0, 0, 1],
      [0, 0, 4],
      [screen.width, screen.height, 1],
      [screen.width, screen.height, 4],
      [0, screen.height, 2.5],
      [screen.width, 0, 2.5]
    ]
    for (let i = 0; i < 300; i++) cases.push([rnd() * screen.width, rnd() * screen.height, 1 + rnd() * 3])
    for (const [cx, cy, zoom] of cases) {
      const r = portraitRect(cx, cy, zoom, screen, aspect)
      expect(r.x).toBeGreaterThanOrEqual(-1e-9)
      expect(r.y).toBeGreaterThanOrEqual(-1e-9)
      expect(r.x + r.w).toBeLessThanOrEqual(screen.width + 1e-9)
      expect(r.y + r.h).toBeLessThanOrEqual(screen.height + 1e-9)
    }
  })

  it('keeps the requested aspect ratio at several zooms', () => {
    for (const zoom of [1, 1.5, 2, 2.5, 3.7, 4]) {
      const r = portraitRect(960, 540, zoom, screen, aspect)
      expect(r.w / r.h).toBeCloseTo(aspect, 6)
    }
  })

  it('is the full screen height at zoom 1', () => {
    const r = portraitRect(960, 540, 1, screen, aspect)
    expect(r.h).toBe(screen.height)
    expect(r.w).toBe(screen.height * aspect)
  })
})

describe('planVerticalCamera', () => {
  const path: CameraPath = {
    version: 1,
    screen,
    durationSec: 10,
    keyframes: [
      { t: 0, cx: 960, cy: 540, zoom: 1 },
      { t: 2, cx: 0, cy: 0, zoom: 2.5 },
      { t: 5, cx: 1920, cy: 1080, zoom: 2.5 },
      { t: 8, cx: 100, cy: 900, zoom: 4 },
      { t: 10, cx: 960, cy: 540, zoom: 1 }
    ]
  }

  it('preserves keyframe count, times and zoom values, and the path header', () => {
    const out = planVerticalCamera(path, aspect)
    expect(out.version).toBe(path.version)
    expect(out.screen).toBe(path.screen)
    expect(out.durationSec).toBe(path.durationSec)
    expect(out.keyframes).toHaveLength(path.keyframes.length)
    for (let i = 0; i < path.keyframes.length; i++) {
      expect(out.keyframes[i]!.t).toBe(path.keyframes[i]!.t)
      expect(out.keyframes[i]!.zoom).toBe(path.keyframes[i]!.zoom)
    }
  })

  it('clamps every keyframe center into the portrait bounds for its zoom', () => {
    const out = planVerticalCamera(path, aspect)
    for (const k of out.keyframes) {
      const h = screen.height / Math.max(1, k.zoom)
      const w = h * aspect
      expect(k.cx).toBeGreaterThanOrEqual(w / 2 - 1e-9)
      expect(k.cx).toBeLessThanOrEqual(screen.width - w / 2 + 1e-9)
      expect(k.cy).toBeGreaterThanOrEqual(h / 2 - 1e-9)
      expect(k.cy).toBeLessThanOrEqual(screen.height - h / 2 + 1e-9)
    }
  })

  it('does not mutate the input path', () => {
    const snapshot = JSON.parse(JSON.stringify(path)) as CameraPath
    planVerticalCamera(path, aspect)
    expect(path).toEqual(snapshot)
  })
})

describe('followVertically', () => {
  it('keeps the pointer in the narrow picture even when nothing is clicked', () => {
    const still: CameraPath = {
      version: 1, screen, durationSec: 8,
      keyframes: [{ t: 0, cx: 960, cy: 540, zoom: 1 }, { t: 8, cx: 960, cy: 540, zoom: 1 }]
    }
    const events = Array.from({ length: 480 }, (_, i) => ({
      t: i / 60, type: 'move' as const, x: 960 + 800 * Math.sin((i / 60) * 1.2), y: 500
    }))
    const path = followVertically(still, events)
    for (const e of events) {
      const cam = cameraAt(path, e.t)
      const r = portraitRect(cam.cx, cam.cy, cam.zoom, screen, aspect)
      expect(e.x).toBeGreaterThanOrEqual(r.x)
      expect(e.x).toBeLessThanOrEqual(r.x + r.w)
    }
  })
})
