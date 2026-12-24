import { describe, expect, it } from 'vitest'
import { STREAM_DELAY_SEC, StreamDirector, type StreamInput, type StreamPicture } from './director'

const screen = { width: 1920, height: 1080 }
const click = (t: number, x: number, y: number, holdFor = 0.08): StreamInput[] => [
  { t: t - 0.01, type: 'move', x, y },
  { t, type: 'down', x, y, button: 'left' },
  { t: t + holdFor, type: 'up', x, y, button: 'left' }
]
type Frame = StreamPicture & { t: number; zoom: number }

/** Plays events like the window does: each is only known STREAM_DELAY_SEC ahead of the picture, less the time it needs to arrive. */
const play = (events: StreamInput[], until: number, how: { auto?: boolean; fps?: number } = {}): Frame[] => {
  const d = new StreamDirector(screen, { auto: how.auto ?? true, speed: 'normal' })
  const fps = how.fps ?? 60
  const queue = [...events].sort((a, b) => a.t - b.t)
  const out: Frame[] = []
  for (let i = 0; i <= until * fps; i++) {
    const t = i / fps
    const known: StreamInput[] = []
    while (queue[0] && queue[0].t <= t + STREAM_DELAY_SEC - 0.1) known.push(queue.shift()!)
    d.push(known)
    const p = d.step(t)
    out.push({ t, ...p, zoom: screen.width / p.view.w })
  }
  return out
}
const at = (f: Frame[], t: number): Frame => f.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
const shows = (f: Frame, x: number, y: number): boolean =>
  x >= f.view.x && x <= f.view.x + f.view.w && y >= f.view.y && y <= f.view.y + f.view.h

describe('StreamDirector', () => {
  it('shows the whole picture without clicks', () => {
    const f = play([{ t: 1, type: 'move', x: 5, y: 5 }], 4)
    expect(Math.max(...f.map((x) => x.zoom))).toBeCloseTo(1)
  })

  it('is nearly there when the click happens, stays, then goes back', () => {
    const f = play(click(3, 600, 400), 12)
    const most = Math.max(...f.map((x) => x.zoom))
    expect(most).toBeGreaterThan(1.5)
    expect(at(f, 2.2).zoom).toBeCloseTo(1)
    expect(at(f, 3).zoom).toBeGreaterThan(1 + (most - 1) * 0.8)
    expect(at(f, 6).zoom).toBeCloseTo(most, 1)
    expect(at(f, 11).zoom).toBeLessThan(1.01)
  })

  it('does not go in and out between clicks that belong together', () => {
    const f = play([...click(3, 600, 400), ...click(6, 700, 450)], 9)
    const between = f.filter((x) => x.t > 4 && x.t < 9).map((x) => x.zoom)
    expect(Math.max(...between) - Math.min(...between)).toBeLessThan(0.05)
  })

  it('stays for as long as a drag lasts and keeps the pointer in the picture', () => {
    const drag = click(2, 300, 300, 9)
    for (let t = 2; t < 11; t += 0.016) drag.push({ t, type: 'move', x: 300 + (t - 2) * 150, y: 300 })
    for (const x of play(drag, 10.5).filter((f) => f.t > 2.5 && f.t < 10.4)) {
      expect(x.zoom).toBeGreaterThan(1.5)
      expect(shows(x, x.cursor.x, x.cursor.y)).toBe(true)
    }
  })

  it('has every click in the picture by the time it happens, even across the screen', () => {
    const spots = [[3, 100, 100], [5, 1800, 1000], [7, 150, 950]] as const
    const f = play(spots.flatMap(([t, x, y]) => click(t, x, y)), 9)
    for (const [t, x, y] of spots) expect(shows(at(f, t + 0.05), x, y)).toBe(true)
  })

  it('never shows outside the screen and never jumps, for random input', () => {
    let seed = 42
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
    const ev: StreamInput[] = []
    for (let t = 1; t < 60; t += 0.2 + rnd() * 6) ev.push(...click(t, rnd() * 1920, rnd() * 1080, rnd() * 0.15))
    const f = play(ev, 62)
    for (let i = 1; i < f.length; i++) {
      const { view } = f[i]!
      expect(view.x).toBeGreaterThanOrEqual(-1e-6)
      expect(view.y).toBeGreaterThanOrEqual(-1e-6)
      expect(view.x + view.w).toBeLessThanOrEqual(1920 + 1e-6)
      expect(view.y + view.h).toBeLessThanOrEqual(1080 + 1e-6)
      expect(Math.abs(f[i]!.zoom - f[i - 1]!.zoom)).toBeLessThan(0.12)
      expect(Math.abs(view.x + view.w / 2 - f[i - 1]!.view.x - f[i - 1]!.view.w / 2)).toBeLessThan(90)
    }
  })

  it('zooms only by hand when automatic zooms are off', () => {
    const keys: StreamInput[] = [{ t: 4, type: 'key', key: 'toggle' }, { t: 8, type: 'key', key: 'closer' }, { t: 12, type: 'key', key: 'toggle' }]
    const f = play([...click(2, 600, 400), ...keys], 16, { auto: false })
    expect(at(f, 3).zoom).toBeCloseTo(1)
    expect(at(f, 7).zoom).toBeGreaterThan(1.5)
    expect(shows(at(f, 7), 600, 400)).toBe(true)
    expect(at(f, 11).zoom).toBeGreaterThan(at(f, 7).zoom * 1.2)
    expect(at(f, 15).zoom).toBeLessThan(1.02)
  })

  it('smooths the pointer without trailing behind it, and hides it off the picture', () => {
    const ev: StreamInput[] = []
    for (let t = 1; t < 2; t += 0.016) ev.push({ t, type: 'move', x: (t - 1) * 1000, y: 50 })
    ev.push({ t: 2.5, type: 'leave' })
    const f = play(ev, 4)
    expect(at(f, 0.5).cursor.visible).toBe(false)
    expect(Math.abs(at(f, 1.5).cursor.x - 500)).toBeLessThan(12)
    expect(at(f, 2.2).cursor.visible).toBe(true)
    expect(at(f, 3).cursor.visible).toBe(false)
  })
})
