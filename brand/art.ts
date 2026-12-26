/** Everything drawn by hand: colours, the lettering, the dog, the ball, the pointer. */
export const C = {
  ember: '#ff5b2e',
  emberDeep: '#d93a12',
  ink: '#1d0a03',
  white: '#ffffff',
  ball: '#e6f23a',
  ballDeep: '#bfd010',
  sky: '#8fd3ff',
  coat: '#4a1a0a',
  coatLight: '#7c3415',
  coatFar: '#321005',
  tan: '#f2a65e',
  tongue: '#ff8fa3'
} as const

export type Ctx = CanvasRenderingContext2D
export interface Pt {
  x: number
  y: number
}

export const FONT = '"Mona Sans", "Segoe UI", system-ui, sans-serif'

export function disc(c: Ctx, x: number, y: number, r: number, fill: string): void {
  c.fillStyle = fill
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.fill()
}

function oval(c: Ctx, x: number, y: number, rx: number, ry: number, turn: number, fill: string): void {
  c.fillStyle = fill
  c.beginPath()
  c.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2)
  c.fill()
}

export function box(c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string): void {
  c.fillStyle = fill
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fill()
}

/** A tennis ball. */
export function drawBall(c: Ctx, x: number, y: number, r: number, turn = 0): void {
  c.save()
  c.translate(x, y)
  c.rotate(turn)
  disc(c, 0, 0, r, C.ball)
  c.beginPath()
  c.arc(0, 0, r, 0, Math.PI * 2)
  c.clip()
  c.strokeStyle = C.ballDeep
  c.lineWidth = r * 0.5
  c.beginPath()
  c.arc(-r * 0.2, -r * 0.25, r * 1.05, 0, Math.PI * 2)
  c.stroke()
  c.strokeStyle = C.white
  c.lineWidth = r * 0.17
  for (const side of [-1, 1]) {
    c.beginPath()
    c.arc(side * r * 1.35, 0, r * 0.95, 0, Math.PI * 2)
    c.stroke()
  }
  c.restore()
}

const ARROW = [[0, 0], [0, 0.78], [0.19, 0.61], [0.33, 0.93], [0.46, 0.87], [0.32, 0.56], [0.57, 0.56]] as const

/** The big mouse pointer, tip at x, y. */
export function drawPointer(c: Ctx, x: number, y: number, h: number): void {
  const trace = (dx: number, dy: number): void => {
    c.beginPath()
    for (const [px, py] of ARROW) c.lineTo(x + px * h + dx, y + py * h + dy)
    c.closePath()
  }
  c.lineJoin = 'round'
  c.fillStyle = 'rgb(29 10 3 / 0.28)'
  trace(h * 0.05, h * 0.08)
  c.fill()
  trace(0, 0)
  c.strokeStyle = C.ink
  c.lineWidth = h * 0.13
  c.stroke()
  c.fillStyle = C.white
  c.fill()
}

/* ---------- lettering: one line width, round ends, drawn around y = 0 ---------- */

export const LETTER = { stroke: 48, r: 78 }
const GLYPH: Record<string, string> = {
  z: 'M0-78H120L0 78H120',
  o: 'M78 0A78 78 0 1 1-78 0A78 78 0 1 1 78 0Z',
  m: 'M0 78V-78M0-18A60 60 0 0 1 120-18V78M120-18A60 60 0 0 1 240-18V78',
  i: 'M0 78V-78',
  e: 'M-76 2H78A78 78 0 1 0 50 60',
  s: 'M56-54C38-88-56-92-56-40C-56 8 60-10 60 40C60 92-42 90-62 52'
}

export interface Glyph {
  ch: string
  x: number
  y: number
}

export interface Lettering {
  glyphs: Glyph[]
  /** the hole that is dived into */
  portal: Pt
  /** the hole the dog runs through */
  ring: Pt
  dot: Pt
  lap: Pt[]
  bounds: { x0: number; y0: number; x1: number; y1: number }
}

/** "zoomies" on one line, with the lap the dog runs around it. */
export const WORD_WIDE: Lettering = {
  glyphs: [
    { ch: 'z', x: 0, y: 0 }, { ch: 'o', x: 264, y: 0 }, { ch: 'o', x: 482, y: 0 }, { ch: 'm', x: 632, y: 0 },
    { ch: 'i', x: 942, y: 0 }, { ch: 'e', x: 1088, y: 0 }, { ch: 's', x: 1290, y: 0 }
  ],
  ring: { x: 264, y: 0 },
  portal: { x: 482, y: 0 },
  dot: { x: 942, y: -152 },
  lap: [
    { x: 264, y: 70 }, { x: 264, y: 0 }, { x: 264, y: -80 }, { x: 272, y: -170 }, { x: 330, y: -232 }, { x: 420, y: -210 },
    { x: 520, y: -168 }, { x: 680, y: -164 }, { x: 810, y: -190 }, { x: 890, y: -268 }, { x: 960, y: -286 }, { x: 1040, y: -230 },
    { x: 1140, y: -168 }, { x: 1290, y: -164 }, { x: 1405, y: -120 }, { x: 1446, y: 0 }, { x: 1405, y: 120 }, { x: 1290, y: 164 },
    { x: 1000, y: 166 }, { x: 700, y: 166 }, { x: 440, y: 168 }, { x: 310, y: 142 }
  ],
  bounds: { x0: -128, y0: -300, x1: 1476, y1: 200 }
}

/** "zoo / mies" for tall screens. */
export const WORD_TALL: Lettering = {
  glyphs: [
    { ch: 'z', x: 0, y: 0 }, { ch: 'o', x: 264, y: 0 }, { ch: 'o', x: 482, y: 0 },
    { ch: 'm', x: 0, y: 400 }, { ch: 'i', x: 310, y: 400 }, { ch: 'e', x: 456, y: 400 }, { ch: 's', x: 658, y: 400 }
  ],
  ring: { x: 264, y: 0 },
  portal: { x: 482, y: 0 },
  dot: { x: 310, y: 250 },
  lap: [
    { x: 264, y: 70 }, { x: 264, y: 0 }, { x: 264, y: -80 }, { x: 272, y: -170 }, { x: 330, y: -232 }, { x: 420, y: -210 },
    { x: 530, y: -164 }, { x: 620, y: -110 }, { x: 655, y: 0 }, { x: 680, y: 130 }, { x: 760, y: 240 }, { x: 806, y: 400 },
    { x: 760, y: 530 }, { x: 640, y: 566 }, { x: 330, y: 566 }, { x: 60, y: 560 }, { x: -72, y: 490 }, { x: -92, y: 360 },
    { x: -50, y: 230 }, { x: 70, y: 178 }, { x: 200, y: 150 }
  ],
  bounds: { x0: -128, y0: -262, x1: 842, y1: 600 }
}

const paths = new Map<string, Path2D>()
export function drawLettering(c: Ctx, word: Lettering, color: string): void {
  c.strokeStyle = color
  c.lineWidth = LETTER.stroke
  c.lineCap = 'round'
  c.lineJoin = 'round'
  for (const g of word.glyphs) {
    let p = paths.get(g.ch)
    if (!p) paths.set(g.ch, (p = new Path2D(GLYPH[g.ch])))
    c.save()
    c.translate(g.x, g.y)
    c.stroke(p)
    c.restore()
  }
  drawBall(c, word.dot.x, word.dot.y, 33, 0.5)
}

/** The same lettering as an inline picture, for the menu. */
export function letteringSvg(): string {
  const d = WORD_WIDE.glyphs.map((g) => `<path transform="translate(${g.x} ${g.y})" d="${GLYPH[g.ch]}"/>`).join('')
  return `<svg viewBox="-30 -195 1410 305" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="${LETTER.stroke}" stroke-linecap="round" stroke-linejoin="round">${d}</g><circle cx="942" cy="-152" r="33" fill="${C.ember}"/></svg>`
}

/* ---------- tracks: a line that can be walked along ---------- */

export interface Track {
  length: number
  at(s: number): Pt & { a: number }
}

/** A smooth line through all points. */
export function track(points: Pt[], closed: boolean): Track {
  const n = points.length
  const get = (i: number): Pt => points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))]!
  const line: Array<Pt & { s: number }> = []
  let s = 0
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, d, e] = [get(i - 1), get(i), get(i + 1), get(i + 2)]
    for (let j = 0; j < 14; j++) {
      const u = j / 14
      const f = (p: number, q: number, r: number, t: number): number =>
        0.5 * (2 * q + (r - p) * u + (2 * p - 5 * q + 4 * r - t) * u * u + (3 * q - p - 3 * r + t) * u * u * u)
      const pt = { x: f(a.x, b.x, d.x, e.x), y: f(a.y, b.y, d.y, e.y) }
      const last = line[line.length - 1]
      if (last) s += Math.hypot(pt.x - last.x, pt.y - last.y)
      line.push({ ...pt, s })
    }
  }
  const end = get(closed ? 0 : n - 1)
  const last = line[line.length - 1]!
  s += Math.hypot(end.x - last.x, end.y - last.y)
  line.push({ ...end, s })
  const length = s
  const where = (q: number): Pt => {
    const v = closed ? ((q % length) + length) % length : Math.max(0, Math.min(length, q))
    let lo = 0
    let hi = line.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (line[mid]!.s <= v) lo = mid
      else hi = mid
    }
    const [p, r] = [line[lo]!, line[hi]!]
    const u = r.s > p.s ? (v - p.s) / (r.s - p.s) : 0
    return { x: p.x + (r.x - p.x) * u, y: p.y + (r.y - p.y) * u }
  }
  return {
    length,
    at(q) {
      const [p, a, b] = [where(q), where(q - 3), where(q + 3)]
      return { ...p, a: Math.atan2(b.y - a.y, b.x - a.x) }
    }
  }
}

/* ---------- the dog: a sausage dog that bends along any track ---------- */

export interface Dog {
  track: Track
  /** where the nose end of the body is on the track */
  head: number
  length: number
  /** thickness of the body */
  size: number
  /** 0 = standing, 1 = flat out */
  run: number
  /** position in the running movement */
  gait: number
  asleep?: boolean
  /** true where the dog is behind something */
  hidden?: (p: Pt) => boolean
}

/** Draw the part of the dog in front of (or behind) whatever `hidden` describes. */
export function drawDog(c: Ctx, dog: Dog, behind = false): void {
  const { track: line, size: T, run } = dog
  const tail = dog.head - dog.length
  const shown = (p: Pt): boolean => (dog.hidden?.(p) ?? false) === behind
  const inFrame = (s: number, draw: () => void): void => {
    const p = line.at(s)
    if (!shown(p)) return
    c.save()
    c.translate(p.x, p.y)
    c.rotate(p.a)
    draw()
    c.restore()
  }
  c.lineCap = 'round'
  c.lineJoin = 'round'

  const leg = (s: number, phase: number, color: string): void =>
    inFrame(s, () => {
      const swing = Math.sin(dog.gait + phase) * 0.95 * run
      const long = T * (0.62 - 0.12 * run)
      const x = Math.sin(swing) * long
      const y = T * 0.36 + Math.cos(swing) * long
      c.strokeStyle = color
      c.lineWidth = T * 0.27
      c.beginPath()
      c.moveTo(0, T * 0.2)
      c.lineTo(x, y)
      c.stroke()
      c.strokeStyle = C.tan
      c.lineWidth = T * 0.25
      c.beginPath()
      c.moveTo(x, y)
      c.lineTo(x + T * 0.14, y)
      c.stroke()
    })
  const legs = !dog.asleep
  if (legs) {
    leg(dog.head - T * 0.75, 2.2, C.coatFar)
    leg(tail + T * 0.75, 0.6, C.coatFar)
  }

  inFrame(tail, () => {
    const wag = run > 0 ? Math.sin(dog.gait * 1.3) * 0.3 : 0
    c.strokeStyle = C.coat
    c.lineWidth = T * 0.2
    c.beginPath()
    c.moveTo(0, -T * 0.2)
    c.quadraticCurveTo(-T * 0.75, -T * 0.25, -T * 1.1, -T * (0.8 + wag))
    c.stroke()
  })

  // the body, in pieces of what is in front and what is behind
  const steps = Math.max(8, Math.ceil(dog.length / 7))
  const strokeBody = (offset: number, width: number, color: string, trim: number): void => {
    c.strokeStyle = color
    c.lineWidth = width
    c.beginPath()
    let pen = false
    for (let i = 0; i <= steps; i++) {
      const s = tail + trim + ((dog.length - 2 * trim) * i) / steps
      const p = line.at(s)
      if (!shown(p)) {
        pen = false
        continue
      }
      const x = p.x - Math.sin(p.a) * offset
      const y = p.y + Math.cos(p.a) * offset
      if (pen) c.lineTo(x, y)
      else c.moveTo(x, y)
      pen = true
    }
    c.stroke()
  }
  strokeBody(0, T, C.coat, 0)
  strokeBody(-T * 0.24, T * 0.2, C.coatLight, T * 0.4)

  if (legs) {
    leg(dog.head - T * 0.35, 0, C.coat)
    leg(tail + T * 0.35, 2.9, C.coat)
  }

  inFrame(dog.head, () => {
    c.strokeStyle = C.ball
    c.lineWidth = T * 0.2
    c.lineCap = 'butt'
    c.beginPath()
    c.moveTo(-T * 0.02, -T * 0.52)
    c.lineTo(-T * 0.12, T * 0.5)
    c.stroke()
    c.translate(T * 0.36, dog.asleep ? 0 : -T * 0.34)
    c.rotate(dog.asleep ? 0.15 : -0.06)
    drawHead(c, T, run, dog.gait, dog.asleep)
  })
}

/** The head alone, looking right, around 0, 0. */
export function drawHead(c: Ctx, T: number, run: number, gait: number, asleep = false): void {
  if (run > 0.25) oval(c, T * 0.72, T * 0.42, T * 0.3, T * 0.12, 0.5, C.tongue)
  oval(c, T * 0.8, T * 0.17, T * 0.56, T * 0.26, 0.08, C.tan)
  oval(c, 0, 0, T * 0.62, T * 0.57, 0, C.coat)
  oval(c, T * 0.62, T * 0.02, T * 0.52, T * 0.2, 0.12, C.coat)
  disc(c, T * 1.32, T * 0.08, T * 0.13, C.ink)
  if (asleep) {
    c.strokeStyle = C.tan
    c.lineWidth = T * 0.07
    c.lineCap = 'round'
    c.beginPath()
    c.arc(T * 0.3, -T * 0.14, T * 0.12, 0.2, Math.PI - 0.2)
    c.stroke()
  } else {
    oval(c, T * 0.3, -T * 0.36, T * 0.12, T * 0.07, -0.3, C.tan)
    disc(c, T * 0.3, -T * 0.13, T * 0.14, C.white)
    disc(c, T * 0.35, -T * 0.12, T * 0.08, C.ink)
  }
  // the ear hangs, or flies back
  const lift = run * (1.25 + Math.sin(gait * 2) * 0.18)
  c.save()
  c.translate(-T * 0.16, -T * 0.24)
  c.rotate(lift)
  oval(c, 0, T * 0.42, T * 0.26, T * 0.52, 0.08, C.coatLight)
  c.restore()
}
