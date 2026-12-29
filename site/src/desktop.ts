/**
 * The pretend PC. What is on it depends only on the recorded events up to a
 * moment, so a replay is the recording played again, not a film of it.
 */
import type { RecordedEvent } from './engine/recording/types'
import { C, FONT, box, disc, drawBall, drawDog, track, type Ctx, type Pt } from './art'

export const DESK = { width: 1600, height: 900 }
const FLOOR = 812
const FETCH = { x: 130, y: 120, w: 560, h: 400 }
export const THROW = { x: 190, y: 340, w: 440, h: 120 }
/** the ball on the button; the page dives into this one */
export const THROW_BALL = { x: 252, y: 400, r: 27 }
const SWITCH = { x: 800, y: 96, w: 430, h: 266 }
const SWITCHES = ['Night', 'Long dog', 'Too long dog'] as const
const PAINT = { x: 930, y: 420, w: 540, h: 268, cols: 9, rows: 4 }
const CELL = 54
const PAINTS = [C.ember, C.ball, C.ink, C.sky]

export interface Desk {
  on: [boolean, boolean, boolean]
  /** colour number per square, 0 = empty */
  paint: number[]
  throws: Array<{ t: number; to: number }>
  barks: number[]
  paws: Pt[]
}

const inside = (p: Pt, r: { x: number; y: number; w: number; h: number }): boolean =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
/** The window of the pretend PC at this place. On Windows the app is told this too, and zooms so that all of it is seen. */
export const windowAt = (p: Pt): { x: number; y: number; w: number; h: number } | null => {
  const r = [PAINT, SWITCH, FETCH].find((x) => inside(p, x))
  return r ? { x: r.x, y: r.y, w: r.w, h: r.h } : null
}
const switchRow = (i: number): { x: number; y: number; w: number; h: number } => ({ x: SWITCH.x + 20, y: SWITCH.y + 62 + i * 62, w: SWITCH.w - 40, h: 56 })
const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v))
const ease = (u: number): number => u * u * (3 - 2 * u)

export function deskAt(events: RecordedEvent[], t: number): Desk {
  const d: Desk = { on: [false, false, false], paint: Array<number>(PAINT.cols * PAINT.rows).fill(0), throws: [], barks: [], paws: [] }
  for (const e of events) {
    if (e.t > t) break
    if (e.type !== 'click') continue
    const row = SWITCHES.findIndex((_, i) => inside(e, switchRow(i)))
    if (inside(e, THROW)) {
      // the ball lands left and right in turn, always a good run away
      const spots = [1310, 330, 1100, 520, 1420, 240]
      d.throws.push({ t: e.t, to: spots[d.throws.length % spots.length]! })
    } else if (row >= 0) d.on[row] = !d.on[row]
    else if (inside(e, PAINT)) {
      const col = Math.floor((e.x - PAINT.x - 27) / CELL)
      const line = Math.floor((e.y - PAINT.y - 46) / CELL)
      const i = line * PAINT.cols + col
      if (col >= 0 && col < PAINT.cols && line >= 0 && line < PAINT.rows) d.paint[i] = (d.paint[i]! + 1) % (PAINTS.length + 1)
    } else if (!inside(e, FETCH) && !inside(e, SWITCH)) {
      const dog = dogAt(d, e.t)
      if (Math.abs(e.x - dog.x) < dogLength(d) / 2 + 60 && e.y > FLOOR - 120) d.barks.push(e.t)
      else d.paws.push({ x: e.x, y: e.y })
    }
  }
  return d
}

const dogLength = (d: Desk): number => (d.on[2] ? 640 : d.on[1] ? 330 : 170)

/** Where the dog is: it runs after every ball. */
export function dogAt(d: Desk, t: number): { x: number; dir: 1 | -1; run: number } {
  let x = 420
  let dir: 1 | -1 = 1
  let run = 0
  d.throws.forEach((th, i) => {
    const until = Math.min(t, d.throws[i + 1]?.t ?? Infinity)
    const u = clamp((until - th.t - 0.25) / 1.15)
    if (th.to !== x) dir = th.to > x ? 1 : -1
    const next = x + (th.to - x) * ease(u)
    run = u > 0 && u < 1 ? clamp(Math.sin(u * Math.PI) * 1.8) : 0
    x = next
  })
  return { x, dir, run }
}

function win(c: Ctx, r: { x: number; y: number; w: number; h: number }, title: string): void {
  box(c, r.x + 8, r.y + 14, r.w, r.h, 18, 'rgb(29 10 3 / 0.16)')
  box(c, r.x, r.y, r.w, r.h, 18, C.white)
  text(c, title, r.x + 24, r.y + 34, 20, 650, C.ink)
  c.strokeStyle = C.ink
  c.lineWidth = 2.5
  c.lineCap = 'round'
  c.beginPath()
  c.moveTo(r.x + r.w - 38, r.y + 22)
  c.lineTo(r.x + r.w - 26, r.y + 34)
  c.moveTo(r.x + r.w - 26, r.y + 22)
  c.lineTo(r.x + r.w - 38, r.y + 34)
  c.stroke()
}

export function text(c: Ctx, s: string, x: number, y: number, size: number, weight: number, fill: string, align: CanvasTextAlign = 'left'): void {
  c.font = `${weight} ${size}px ${FONT}`
  c.textAlign = align
  c.textBaseline = 'alphabetic'
  c.fillStyle = fill
  c.fillText(s, x, y)
}

function hill(c: Ctx, x: number, y: number, rx: number, ry: number, fill: string): void {
  c.fillStyle = fill
  c.beginPath()
  c.ellipse(x, y, rx, ry, 0, Math.PI, 0)
  c.fill()
}

export function drawDesk(c: Ctx, events: RecordedEvent[], t: number): void {
  const d = deskAt(events, t)
  const night = d.on[0]
  c.save()
  c.beginPath()
  c.rect(0, 0, DESK.width, DESK.height)
  c.clip()
  c.fillStyle = night ? '#2a1a4a' : C.sky
  c.fillRect(0, 0, DESK.width, DESK.height)
  if (night) {
    for (let i = 0; i < 40; i++) disc(c, (i * 397) % 1600, (i * 211) % 560, 2 + (i % 3), '#ffe9c7')
    disc(c, 1420, 150, 62, '#ffe9c7')
    disc(c, 1392, 134, 56, '#2a1a4a')
  } else {
    disc(c, 1420, 150, 74, '#fff3b0')
    disc(c, 1420, 150, 54, '#ffe14d')
  }
  hill(c, 1240, 900, 900, 420, night ? '#3a2a63' : '#b7e4a0')
  hill(c, 260, 900, 820, 330, night ? '#443273' : '#8fd07a')
  c.fillStyle = night ? '#51408a' : '#64b85a'
  c.fillRect(0, FLOOR - 34, DESK.width, 200)

  for (const p of d.paws) {
    const ink = night ? '#ffe9c7' : C.ink
    disc(c, p.x, p.y + 5, 12, ink)
    for (const [dx, dy] of [[-15, -8], [-5, -16], [7, -16], [16, -7]] as const) disc(c, p.x + dx, p.y + dy, 5.5, ink)
  }

  win(c, FETCH, 'Fetch')
  text(c, String(d.throws.length), FETCH.x + 60, FETCH.y + 166, 116, 850, C.ink)
  const wide = c.measureText(String(d.throws.length)).width
  text(c, d.throws.length === 1 ? 'ball thrown' : 'balls thrown', FETCH.x + 78 + wide, FETCH.y + 164, 30, 550, C.ink)
  const lastThrow = d.throws[d.throws.length - 1]
  const push = lastThrow && t - lastThrow.t < 0.16 ? 6 : 0
  box(c, THROW.x, THROW.y + 10, THROW.w, THROW.h, 30, '#a82606')
  box(c, THROW.x, THROW.y + push, THROW.w, THROW.h, 30, C.ember)
  drawBall(c, THROW_BALL.x, THROW_BALL.y + push, THROW_BALL.r, 0.5)
  text(c, 'Throw the ball', THROW.x + 108, THROW.y + 73 + push, 38, 750, C.ink)

  win(c, SWITCH, 'Settings')
  SWITCHES.forEach((name, i) => {
    const r = switchRow(i)
    text(c, name, r.x + 6, r.y + 38, 28, 550, C.ink)
    const on = d.on[i]
    box(c, r.x + r.w - 82, r.y + 8, 76, 40, 20, on ? C.ember : '#d9d2cd')
    disc(c, r.x + r.w - (on ? 26 : 62), r.y + 28, 15, C.white)
  })

  win(c, PAINT, 'Paint')
  d.paint.forEach((n, i) => {
    const x = PAINT.x + 27 + (i % PAINT.cols) * CELL
    const y = PAINT.y + 46 + Math.floor(i / PAINT.cols) * CELL
    box(c, x + 3, y + 3, CELL - 6, CELL - 6, 9, n ? PAINTS[n - 1]! : '#f1ece8')
  })

  const dog = dogAt(d, t)
  const len = dogLength(d)
  // the ball flies from the button, bounces, and is caught
  if (lastThrow) {
    const u = clamp((t - lastThrow.t) / 0.95)
    if (u < 1) {
      const x = THROW_BALL.x + (lastThrow.to + dog.dir * 60 - THROW_BALL.x) * u
      const y = u < 0.62 ? THROW_BALL.y + (FLOOR - THROW_BALL.y) * (u / 0.62) ** 2 - Math.sin((u / 0.62) * Math.PI) * 190 : FLOOR - Math.sin(((u - 0.62) / 0.38) * Math.PI) * 110
      drawBall(c, x, y, 26, u * 9)
    }
  }
  const lastBark = d.barks[d.barks.length - 1]
  const bark = lastBark === undefined ? 9 : t - lastBark
  const hop = bark < 0.45 ? Math.sin((bark / 0.45) * Math.PI) * 60 : 0
  const size = 62
  c.save()
  c.translate(dog.x, FLOOR - size * 0.42 - hop)
  if (dog.dir < 0) c.scale(-1, 1)
  // a very long dog sags a little
  const sag = len > 300 && dog.run === 0 ? len * 0.035 : 0
  const line = track([{ x: -len / 2 - 40, y: 0 }, { x: -len / 4, y: sag * 0.7 }, { x: 0, y: sag }, { x: len / 4, y: sag * 0.7 }, { x: len / 2 + 40, y: 0 }], false)
  drawDog(c, { track: line, head: len / 2 + len / 2 + 40, length: len, size, run: dog.run, gait: t * 26 })
  c.restore()
  if (bark < 0.9) {
    const x = clamp(dog.x + dog.dir * (len / 2 + 60), 110, DESK.width - 110)
    box(c, x - 78, FLOOR - 220, 156, 66, 33, C.white)
    text(c, 'Woof!', x, FLOOR - 176, 32, 800, C.ink, 'center')
  }

  c.fillStyle = C.ink
  c.fillRect(0, 852, DESK.width, 48)
  drawBall(c, 36, 876, 13, 0.5)
  for (let i = 0; i < 4; i++) box(c, 70 + i * 40, 863, 26, 26, 7, [C.ember, C.sky, C.ball, C.white][i]!)
  c.restore()
}

/** A made-up recording: throw a ball, stretch the dog, throw again. */
export function exampleRecording(): { events: RecordedEvent[]; durationSec: number } {
  const stops: Array<{ t: number; x: number; y: number; click?: boolean }> = [
    { t: 0, x: 830, y: 640 },
    { t: 1.5, x: 330, y: 410, click: true },
    { t: 2.4, x: 350, y: 414 },
    { t: 4.3, x: 1168, y: 250, click: true },
    { t: 5.0, x: 1166, y: 312, click: true },
    { t: 5.8, x: 1150, y: 330 },
    { t: 8.2, x: 400, y: 408, click: true },
    { t: 9, x: 420, y: 430 },
    { t: 11.5, x: 420, y: 430 }
  ]
  const events: RecordedEvent[] = []
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1]!, stops[i]!]
    const n = Math.round((b.t - a.t) * 30)
    for (let k = 1; k <= n; k++) {
      const u = ease(clamp((k / n) * 1.15))
      const bow = Math.sin(u * Math.PI) * Math.min(60, Math.abs(b.x - a.x) * 0.1)
      events.push({ t: a.t + ((b.t - a.t) * k) / n, type: 'move', x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u + bow })
    }
    if (b.click) events.push({ t: b.t, type: 'click', x: b.x, y: b.y, button: 'left' })
  }
  return { events, durationSec: 11.5 }
}
