import { describe, expect, it } from 'vitest'
import type { AimAction, ZoomKey } from '../ipc'
import { effectiveZoomSegments } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import { ZoomSteering } from '../planner/steering'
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
type ByHand = { t: number; key: ZoomKey } | { t: number; aim: AimAction }
/** What the app makes of keys and of the mouse while Ctrl and Alt are held, on the clock of the user. */
const steered = (events: StreamInput[], byHand: ByHand[], auto: boolean): StreamInput[] => {
  let now = 0
  const out = [...events]
  const s: ZoomSteering = new ZoomSteering((zoom) => {
    s.hold(zoom)
    out.push({ t: now, type: 'hold', zoom })
  }, () => now)
  s.camera.auto = auto
  for (const e of [...events, ...byHand].sort((a, b) => a.t - b.t)) {
    now = e.t
    if ('key' in e) s.key(e.key)
    else if ('aim' in e) s.aimed(e.aim)
    else if (e.type === 'move' || e.type === 'down' || e.type === 'up') s.input({ type: e.type === 'down' ? 'click' : 'move', x: e.x / screen.width, y: e.y / screen.height })
  }
  return out
}
const at = (f: Frame[], t: number): Frame => f.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
const shows = (f: Frame, x: number, y: number): boolean =>
  x >= f.view.x && x <= f.view.x + f.view.w && y >= f.view.y && y <= f.view.y + f.view.h

describe('StreamDirector', () => {
  it('shows all of a dialog that was clicked at its edge, as the finished video does', () => {
    const dialog = { x: 600, y: 300, w: 760, h: 440 }
    const events: StreamInput[] = [{ t: 2, type: 'window', areas: [dialog] }, ...click(2, 1340, 720)]
    const { view } = play(events, 4).at(-1)!
    expect(view.x).toBeLessThanOrEqual(dialog.x)
    expect(view.y).toBeLessThanOrEqual(dialog.y)
    expect(view.x + view.w).toBeGreaterThanOrEqual(dialog.x + dialog.w)
    expect(view.y + view.h).toBeGreaterThanOrEqual(dialog.y + dialog.h)
    // the same in a recording
    const recorded = effectiveZoomSegments({
      manifest: { screen: { ...screen, scaleFactor: 1 }, durationSec: 10, files: {} }, project: defaultProjectFile(),
      events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 2, type: 'window', id: 'w1', bounds: dialog }, { t: 2, type: 'click', x: 1340, y: 720, button: 'left' }] }
    } as unknown as RecordingMeta)[0]!
    expect(recorded.zoom).toBeCloseTo(screen.width / view.w, 1)
    expect(recorded.x).toBeCloseTo(view.x + view.w / 2, -1)
    expect(recorded.y).toBeCloseTo(view.y + view.h / 2, -1)
  })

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
    const keys: ByHand[] = [{ t: 4, key: 'toggle' }, { t: 8, key: 'closer' }, { t: 12, key: 'toggle' }]
    const f = play(steered(click(2, 600, 400), keys, false), 16, { auto: false })
    expect(at(f, 3).zoom).toBeCloseTo(1)
    expect(at(f, 7).zoom).toBeGreaterThan(1.5)
    expect(shows(at(f, 7), 600, 400)).toBe(true)
    expect(at(f, 11).zoom).toBeGreaterThan(at(f, 7).zoom * 1.2)
    expect(at(f, 15).zoom).toBeLessThan(1.02)
  })

  it('goes where Ctrl+Alt and the mouse say: wheel, an area, back', () => {
    const area = { x: 0.25, y: 0.75, still: true, zoom: 3 }
    const f = play(steered([{ t: 1, type: 'move', x: 960, y: 540 }], [
      { t: 2, aim: { kind: 'wheel', steps: 2, x: 0.8, y: 0.2 } },
      { t: 6, aim: { kind: 'area', zoom: area } },
      { t: 10, aim: { kind: 'click', x: 0.5, y: 0.5 } }
    ], true), 14)
    expect(at(f, 5).zoom).toBeCloseTo(1.25 ** 2, 1)
    expect(at(f, 9).zoom).toBeCloseTo(3, 1)
    const { view } = at(f, 9)
    expect(view.x + view.w / 2).toBeCloseTo(480, -1)
    expect(view.y + view.h / 2).toBeCloseTo(810, -1)
    expect(at(f, 13).zoom).toBeLessThan(1.02)
  })

  it('goes on zooming by itself after a zoom by hand', () => {
    const clicks = [...click(4, 600, 400), ...click(9, 1200, 700)]
    const f = play(steered(clicks, [{ t: 2, aim: { kind: 'area', zoom: { x: 0.8, y: 0.8, still: true, zoom: 3 } } }, { t: 6, key: 'toggle' }], true), 12)
    // the click during the zoom by hand does not take the camera away
    expect(shows(at(f, 5), 600, 400)).toBe(false)
    expect(at(f, 7.9).zoom).toBeLessThan(1.05)
    expect(at(f, 10).zoom).toBeGreaterThan(1.5)
    expect(shows(at(f, 10), 1200, 700)).toBe(true)
  })

  it('goes out of an automatic zoom with the key that goes in', () => {
    const f = play(steered(click(2, 600, 400), [{ t: 4, key: 'toggle' }], true), 8)
    expect(at(f, 3.2).zoom).toBeGreaterThan(1.5)
    expect(at(f, 5.5).zoom).toBeLessThan(1.02)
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

describe('a long stream', () => {
  it('shows the same after minutes of moving and clicking as if it had just begun', () => {
    // enough to pass the point where what is over is thrown away, many times
    const at = (from: number): StreamInput[] => Array.from({ length: 5 * 60 }, (_, i): StreamInput => ({ t: from + i / 60, type: 'move', x: 960 + 300 * Math.sin(i / 20), y: 540 }))
    const busy = [...Array.from({ length: 12 }, (_, k) => at(k * 5)).flat(), ...Array.from({ length: 200 }, (_, i) => click(i * 0.25 + 0.001, 500, 500, 0.05)).flat()]
    const long = play([...busy, ...at(80)], 86)
    const fresh = play(at(80), 86)
    const [a, b] = [long, fresh].map((f) => f.filter((x) => x.t > 81 && x.t < 84))
    expect(a!.map((x) => [x.cursor, x.view])).toEqual(b!.map((x) => [x.cursor, x.view]))
  })
  it('hands out each click for as long as it can be seen, in order', () => {
    const frames = play(Array.from({ length: 300 }, (_, i) => click(1 + i * 0.1, 500, 500, 0.05)).flat(), 30)
    for (const f of frames.filter((x) => x.t > 5)) {
      const times = f.cursor.clicks.map((c) => c.t)
      expect(times).toEqual([...times].sort((x, y) => x - y))
      expect(times.at(-1)).toBeGreaterThan(f.t - 0.12)
      expect(times.at(-1)).toBeLessThanOrEqual(f.t)
    }
  })
})
