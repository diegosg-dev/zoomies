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
    expect(zoomed.zoom).toBeCloseTo(1.6, 1)
    expect(Math.abs(zoomed.cx - 0.7) * zoomed.zoom).toBeLessThan(0.31) // well inside the picture
    expect(run(c, 1.7, 7).at(-1)!.zoom).toBeCloseTo(1, 2)
  })

  it('shows all of the window that was clicked, or the field in it, or else the place', () => {
    const at = (areas: Array<{ x: number; y: number; w: number; h: number }>, x: number, y: number) => {
      const c = new LiveCamera()
      c.input({ type: 'window', areas }, 0)
      c.input({ type: 'click', x, y }, 0)
      return c.aim(0.1)
    }
    const shown = ({ cx, cy, zoom }: { cx: number; cy: number; zoom: number }, r: { x: number; y: number; w: number; h: number }): boolean =>
      cx - 0.5 / zoom <= r.x && cx + 0.5 / zoom >= r.x + r.w && cy - 0.5 / zoom <= r.y && cy + 0.5 / zoom >= r.y + r.h
    const dialog = { x: 0.3, y: 0.3, w: 0.4, h: 0.4 }
    const corner = at([dialog], 0.31, 0.31)
    expect(corner.zoom).toBeCloseTo(2, 5)
    expect(shown(corner, dialog)).toBe(true)
    // larger than the usual zoom shows: a little wider
    const wide = { x: 0.2, y: 0.2, w: 0.6, h: 0.5 }
    const wider = at([wide], 0.75, 0.6)
    expect(wider.zoom).toBeGreaterThan(1.5)
    expect(wider.zoom).toBeLessThan(1.6)
    expect(shown(wider, wide)).toBe(true)
    // nearly the whole screen: the field that was clicked instead
    const field = { x: 0.1, y: 0.8, w: 0.35, h: 0.05 }
    expect(shown(at([{ x: 0, y: 0, w: 1, h: 0.96 }, field], 0.44, 0.82), field)).toBe(true)
    // a window that the click is not in
    expect(at([dialog], 0.8, 0.8)).toEqual(at([], 0.8, 0.8))
  })

  it('stands still in a dialog it shows, and gets wider once for a larger window', () => {
    const c = new LiveCamera()
    const dialog = { x: 0.3, y: 0.3, w: 0.46, h: 0.46 }
    c.input({ type: 'window', areas: [dialog] }, 0)
    c.input({ type: 'click', x: 0.5, y: 0.5 }, 0)
    const before = c.aim(0.1)
    c.input({ type: 'click', x: 0.75, y: 0.75 }, 1)
    expect(c.aim(2)).toEqual(before)
    c.input({ type: 'window', areas: [{ x: 0.3, y: 0.2, w: 0.6, h: 0.6 }] }, 3)
    c.input({ type: 'click', x: 0.6, y: 0.5 }, 3)
    expect(c.aim(3.1).zoom).toBeLessThan(before.zoom)
    c.input({ type: 'window', areas: [dialog] }, 4)
    c.input({ type: 'click', x: 0.6, y: 0.5 }, 4)
    expect(c.aim(4.1).zoom).toBeLessThan(before.zoom) // not in and out all the time
  })

  it('does nothing by itself when automatic zooms are off', () => {
    const c = new LiveCamera()
    c.auto = false
    c.input({ type: 'click', x: 0.7, y: 0.6 }, 0)
    expect(run(c, 0, 1).every((p) => p.zoom === 1)).toBe(true)
  })

  it('stays where the user put it until it is let go', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.3, y: 0.4, still: true, zoom: 2 }, 0)
    c.input({ type: 'click', x: 0.9, y: 0.9 }, 1)
    const held = run(c, 1, 20).at(-1)!
    expect(held.zoom).toBeCloseTo(2, 2)
    expect(held.cx).toBeCloseTo(0.3, 2)
    c.hold(null, 21)
    expect(run(c, 21, 3).at(-1)!.zoom).toBeCloseTo(1, 2)
  })

  it('stands still while the pointer works in the picture, and goes after it once it leaves the middle', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.5, y: 0.5, still: false, zoom: 2 }, 0)
    c.input({ type: 'move', x: 0.62, y: 0.5 }, 0)
    expect(run(c, 0, 2).at(-1)!.cx).toBeCloseTo(0.5, 3)
    c.input({ type: 'move', x: 0.7, y: 0.5 }, 2)
    expect(run(c, 2, 2).at(-1)!.cx).toBeCloseTo(0.5, 3) // still well inside
    c.input({ type: 'move', x: 0.73, y: 0.5 }, 4)
    expect(run(c, 4, 0.2).at(-1)!.cx).toBeCloseTo(0.5, 3) // perhaps it was only passing by
    expect(run(c, 4.2, 2).at(-1)!.cx).toBeCloseTo(0.69, 2) // nearly in the middle of the picture
  })

  it('does not wait when the pointer is about to leave the picture', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.5, y: 0.5, still: false, zoom: 2 }, 0)
    run(c, 0, 2)
    c.input({ type: 'move', x: 0.74, y: 0.5 }, 2)
    expect(run(c, 2, 0.25).at(-1)!.cx).toBeGreaterThan(0.53)
  })

  it('goes closer and wider where it is, not back to where the zoom began', () => {
    const c = new LiveCamera()
    c.hold({ x: 0.3, y: 0.5, still: false, zoom: 2 }, 0)
    c.input({ type: 'move', x: 0.7, y: 0.5 }, 0)
    run(c, 0, 2)
    const { cx } = c.aim(2)
    c.hold({ x: 0.3, y: 0.5, still: false, zoom: 3 }, 2)
    const now = run(c, 2, 2).at(-1)!
    expect(now.zoom).toBeCloseTo(3, 1)
    expect(now.cx).toBeCloseTo(cx, 1)
  })

  it('moves as fast as the user wants', () => {
    const at = (speed: LiveCamera['speed']): number => {
      const c = new LiveCamera()
      c.speed = speed
      c.step(0)
      c.hold({ x: 0.5, y: 0.5, still: true, zoom: 2 }, 0)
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
      if (i > 0) expect(Math.min(...way.map((p) => p.zoom))).toBeGreaterThan(1.55)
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

  const browser = { x: 0, y: 0, w: 1, h: 0.944 }
  const page = { x: 0.003, y: 0.076, w: 0.994, h: 0.864 }

  it('shows a page from its middle and stands still while the user points and clicks around in it', () => {
    const c = new LiveCamera()
    c.input({ type: 'window', areas: [browser, page] }, 0)
    c.input({ type: 'click', x: 0.6, y: 0.5 }, 0)
    const first = c.aim(0.1)
    expect(first).toMatchObject({ cx: 0.5, zoom: 1.6 })
    for (const [i, x] of [0.3, 0.7, 0.4, 0.65].entries()) {
      c.input({ type: 'click', x, y: 0.4 }, 1 + i)
      expect(c.aim(1.5 + i)).toEqual(first)
    }
    // the hand swings out of the picture and back
    c.input({ type: 'move', x: 0.95, y: 0.4 }, 6)
    expect(c.aim(6.5)).toEqual(first)
    c.input({ type: 'move', x: 0.5, y: 0.4 }, 6.6)
    expect(c.aim(8)).toEqual(first)
    // it stays out there
    c.input({ type: 'move', x: 0.95, y: 0.4 }, 8)
    expect(c.aim(8.8).cx).toBeGreaterThan(0.6)
  })

  it('goes back to the whole picture for another tab, the taskbar, or a long scroll', () => {
    const zoomedIn = (): LiveCamera => {
      const c = new LiveCamera()
      c.input({ type: 'window', areas: [browser, page] }, 0)
      c.input({ type: 'click', x: 0.5, y: 0.5 }, 0)
      expect(c.zoomed(1)).toBe(true)
      return c
    }
    const tab = zoomedIn()
    tab.input({ type: 'window', areas: [browser] }, 1)
    tab.input({ type: 'click', x: 0.5, y: 0.02 }, 1)
    expect(tab.zoomed(1)).toBe(false)
    const taskbar = zoomedIn()
    taskbar.input({ type: 'window', areas: [{ x: 0, y: 0.944, w: 1, h: 0.056 }] }, 1)
    taskbar.input({ type: 'click', x: 0.5, y: 0.97 }, 1)
    expect(taskbar.zoomed(1)).toBe(false)
    const long = zoomedIn()
    for (let t = 1; t < 2; t += 0.1) long.input({ type: 'scroll' }, t)
    expect(long.zoomed(2)).toBe(false)
    const short = zoomedIn()
    for (let t = 1; t < 1.5; t += 0.1) short.input({ type: 'scroll' }, t)
    expect(short.zoomed(2)).toBe(true)
  })

  it('leaves the user alone for a while after an automatic zoom was left by hand', () => {
    const c = new LiveCamera()
    c.input({ type: 'click', x: 0.5, y: 0.5 }, 0)
    c.hold(null, 1)
    expect(c.zoomed(1)).toBe(false)
    c.input({ type: 'click', x: 0.5, y: 0.5 }, 3)
    expect(c.zoomed(3)).toBe(false)
    c.input({ type: 'click', x: 0.5, y: 0.5 }, 12)
    expect(c.zoomed(12)).toBe(true)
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
