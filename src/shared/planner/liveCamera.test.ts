import { describe, expect, it } from 'vitest'
import { CLOSEST_ZOOM, LiveCamera, zoomOnArea } from './liveCamera'

/** let `sec` seconds pass at 60 pictures per second; returns every camera position */
const run = (c: LiveCamera, from: number, sec: number) =>
  Array.from({ length: Math.round(sec * 60) + 1 }, (_, i) => c.step(from + i / 60))

describe('LiveCamera', () => {
  it('zooms in on a click and out again when nothing follows', () => {
    const c = new LiveCamera()
    run(c, 0, 0.5)
    c.input({ type: 'click', x: 0.7, y: 0.6 }, 0.5)
    const zoomed = run(c, 0.5, 1.15).at(-1)!
    expect(zoomed.zoom).toBeGreaterThan(1.9)
    expect(zoomed.cx).toBeCloseTo(0.7, 1)
    expect(run(c, 1.7, 7).at(-1)!.zoom).toBeCloseTo(1, 2)
  })

  it('does nothing by itself when automatic zooms are off', () => {
    const c = new LiveCamera()
    c.auto = false
    c.input({ type: 'click', x: 0.7, y: 0.6 }, 0)
    expect(run(c, 0, 1).every((p) => p.zoom === 1)).toBe(true)
  })

  it('stays where the user put it until it is let go', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.3, y: 0.4, still: true, zoom: 2 })
    c.input({ type: 'click', x: 0.9, y: 0.9 }, 1)
    const held = run(c, 1, 20).at(-1)!
    expect(held.zoom).toBeCloseTo(2, 2)
    expect(held.cx).toBeCloseTo(0.3, 2)
    c.hold(null)
    expect(run(c, 21, 3).at(-1)!.zoom).toBeCloseTo(1, 2)
  })

  it('stands still while the pointer works in the picture, and goes after it once it leaves the middle', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.5, y: 0.5, still: false, zoom: 2 })
    c.input({ type: 'move', x: 0.62, y: 0.5 }, 0)
    expect(run(c, 0, 2).at(-1)!.cx).toBeCloseTo(0.5, 3)
    c.input({ type: 'move', x: 0.7, y: 0.5 }, 2)
    expect(run(c, 2, 0.2).at(-1)!.cx).toBeCloseTo(0.5, 3) // perhaps it was only passing by
    expect(run(c, 2.2, 2).at(-1)!.cx).toBeCloseTo(0.66, 2) // nearly in the middle of the picture
  })

  it('does not wait when the pointer is about to leave the picture', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.5, y: 0.5, still: false, zoom: 2 })
    run(c, 0, 2)
    c.input({ type: 'move', x: 0.74, y: 0.5 }, 2)
    expect(run(c, 2, 0.25).at(-1)!.cx).toBeGreaterThan(0.53)
  })

  it('goes closer and wider where it is, not back to where the zoom began', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.3, y: 0.5, still: false, zoom: 2 })
    c.input({ type: 'move', x: 0.7, y: 0.5 }, 0)
    run(c, 0, 2)
    const { cx } = c.aim(2)
    c.hold({ x: 0.3, y: 0.5, still: false, zoom: 3 })
    const now = run(c, 2, 2).at(-1)!
    expect(now.zoom).toBeCloseTo(3, 1)
    expect(now.cx).toBeCloseTo(cx, 1)
  })

  it('moves as fast as the user wants', () => {
    const at = (speed: LiveCamera['speed']): number => {
      const c = new LiveCamera()
      c.speed = speed
      c.step(0)
      c.hold({ x: 0.5, y: 0.5, still: true, zoom: 2 })
      return run(c, 0, 0.4).at(-1)!.zoom
    }
    expect(at('calm')).toBeLessThan(at('normal') - 0.1)
    expect(at('quick')).toBeGreaterThan(at('normal') + 0.1)
    expect(at('instant')).toBe(2)
  })

  it('shows all of an area that was drawn, in any direction and at the edge', () => {
    expect(zoomOnArea({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.5 })).toEqual({ x: 0.4, y: 0.6, still: true, zoom: 2.5 })
    expect(zoomOnArea({ x: 0, y: 0 }, { x: 0.5, y: 0.1 })).toMatchObject({ x: 0.25, y: 0.25, zoom: 2 })
    expect(zoomOnArea({ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.5 })!.zoom).toBe(CLOSEST_ZOOM)
    expect(zoomOnArea({ x: 0.01, y: 0 }, { x: 1, y: 1 })).toBeNull()
  })

  it('does not go out between clicks that follow each other', () => {
    const c = new LiveCamera()
    for (let i = 0; i < 8; i++) {
      c.input({ type: 'click', x: 0.2 + 0.07 * i, y: 0.5 }, i * 4)
      const way = run(c, i * 4, 4)
      if (i > 0) expect(Math.min(...way.map((p) => p.zoom))).toBeGreaterThan(1.95)
    }
  })

  it('goes on while the user types, but typing alone starts nothing', () => {
    const c = new LiveCamera()
    c.input({ type: 'active' }, 0)
    expect(c.zoomed(0.1)).toBe(false)
    c.input({ type: 'click', x: 0.5, y: 0.5 }, 5)
    for (let t = 5.5; t < 12; t += 0.5) c.input({ type: 'active' }, t)
    expect(c.zoomed(12)).toBe(true)
    expect(c.zoomed(17)).toBe(false)
  })

  it('never jumps and never shows more than the screen', () => {
    const c = new LiveCamera()
    const way = [...run(c, 0, 0.2)]
    for (let i = 0; i < 12; i++) {
      c.input({ type: 'click', x: (i * 0.37) % 1, y: (i * 0.61) % 1 }, 0.2 + i * 0.9)
      way.push(...run(c, 0.2 + i * 0.9, 0.9))
    }
    for (let i = 1; i < way.length; i++) expect(Math.abs(way[i]!.zoom - way[i - 1]!.zoom)).toBeLessThan(0.06)
    for (const p of way) {
      expect(p.cx - 0.5 / p.zoom).toBeGreaterThanOrEqual(-1e-9)
      expect(p.cx + 0.5 / p.zoom).toBeLessThanOrEqual(1 + 1e-9)
    }
  })
})
