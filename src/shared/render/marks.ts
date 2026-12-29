import { DEFAULT_MARK_COLOR, type Mark, type Rect, type ScreenSize } from '../recording/types'
import type { Ctx2D } from './scene'

/** What points at a place of the recorded screen: a frame, an arrow, or everything else gets darker. */
export type SceneMark = Mark & { alpha: number }

/** how dark the rest is under a spotlight */
const SHADE = 0.62
/** pixels of a 1080p video */
const LINE_PX = 6
const ROOM_PX = 8
const ROUND_PX = 12
const ARROW_PX = 170

interface Point {
  x: number
  y: number
}

/** Where an arrow to this place begins and ends. It comes from the side of the screen's middle, where there is always room. */
export function arrowTo(place: Rect, screen: ScreenSize): { from: Point; dir: Point } {
  const middle = { x: place.x + place.w / 2, y: place.y + place.h / 2 }
  const way = { x: screen.width / 2 - middle.x, y: screen.height / 2 - middle.y }
  // slanted in any case: along an edge it would look like a part of a table
  const dir = { x: way.x >= 0 ? 0.72 : -0.72, y: way.y >= 0 ? 0.69 : -0.69 }
  // from the middle outwards until the edge of the place
  const out = Math.min(place.w / 2 / Math.abs(dir.x), place.h / 2 / Math.abs(dir.y))
  return { from: { x: middle.x + dir.x * out, y: middle.y + dir.y * out }, dir }
}

/** `c`: where the screen is in the video, `view`: the part of it that is seen, `k`: pixels of the video per pixel of a 1080p one. */
export function drawMarks(ctx: Ctx2D, marks: readonly SceneMark[], c: Rect, view: Rect, screen: ScreenSize, k: number): void {
  const scale = c.w / view.w
  const placeOf = (m: Rect, room = 0): Rect => ({
    x: c.x + (m.x - view.x) * scale - room, y: c.y + (m.y - view.y) * (c.h / view.h) - room, w: m.w * scale + 2 * room, h: m.h * (c.h / view.h) + 2 * room
  })
  const rounded = ({ x, y, w, h }: Rect, r: number): void => ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)))
  // like the pointer they grow with the zoom, but less than the picture does
  const grow = k * Math.sqrt(Math.max(1, screen.height / view.h))
  ctx.save()
  ctx.beginPath()
  ctx.rect(c.x, c.y, c.w, c.h)
  ctx.clip()

  const lights = marks.filter((m) => m.kind === 'spotlight')
  if (lights.length > 0) {
    // one shade with a hole for each of them, or two would make each other darker
    ctx.fillStyle = `rgba(0, 0, 0, ${SHADE * Math.max(...lights.map((m) => m.alpha))})`
    const holes = lights.map((m) => placeOf(m, ROOM_PX * grow))
    const touch = holes.some((a, i) => holes.some((b, j) => j > i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h))
    if (touch) {
      // whole pixels, or a line would be seen where two parts meet
      const whole = ({ x, y, w, h }: Rect): Rect => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) })
      for (const part of outside(c, holes.map(whole))) ctx.fillRect(part.x, part.y, part.w, part.h)
    } else {
      ctx.beginPath()
      ctx.rect(c.x, c.y, c.w, c.h)
      for (const h of holes) rounded(h, ROUND_PX * grow)
      ctx.fill('evenodd')
    }
  }
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  for (const m of marks) {
    if (m.kind === 'spotlight') continue
    const line = LINE_PX * grow
    const paint = (path: () => void): void => {
      ctx.globalAlpha = m.alpha
      // a light edge keeps it visible on a ground of its own colour
      for (const [style, width] of [['rgba(255, 255, 255, 0.85)', line * 1.7], [m.color ?? DEFAULT_MARK_COLOR, line]] as const) {
        ctx.beginPath()
        path()
        ctx.strokeStyle = style
        ctx.lineWidth = width
        ctx.stroke()
      }
    }
    if (m.kind === 'box') paint(() => rounded(placeOf(m, ROOM_PX * grow), ROUND_PX * grow))
    else {
      const { from, dir } = arrowTo(m, screen)
      const tip = { x: c.x + (from.x - view.x) * scale + dir.x * ROOM_PX * 1.5 * grow, y: c.y + (from.y - view.y) * scale + dir.y * ROOM_PX * 1.5 * grow }
      // it comes in along its own way
      const long = ARROW_PX * grow * (0.75 + 0.25 * m.alpha)
      const wing = 44 * grow
      const turned = (a: number): Point => ({ x: tip.x + (dir.x * Math.cos(a) - dir.y * Math.sin(a)) * wing, y: tip.y + (dir.x * Math.sin(a) + dir.y * Math.cos(a)) * wing })
      const [left, right] = [turned(0.55), turned(-0.55)]
      paint(() => {
        ctx.moveTo(tip.x + dir.x * long, tip.y + dir.y * long)
        ctx.lineTo(tip.x, tip.y)
        ctx.moveTo(left.x, left.y)
        ctx.lineTo(tip.x, tip.y)
        ctx.lineTo(right.x, right.y)
      })
    }
  }
  ctx.restore()
}

/** What is left of an area without these places, as rectangles that do not overlap. */
export function outside(area: Rect, places: readonly Rect[]): Rect[] {
  return places.reduce<Rect[]>((left, p) => left.flatMap((r) => {
    const [x0, y0] = [Math.max(r.x, p.x), Math.max(r.y, p.y)]
    const [x1, y1] = [Math.min(r.x + r.w, p.x + p.w), Math.min(r.y + r.h, p.y + p.h)]
    if (x1 <= x0 || y1 <= y0) return [r]
    return [
      { x: r.x, y: r.y, w: r.w, h: y0 - r.y }, { x: r.x, y: y1, w: r.w, h: r.y + r.h - y1 },
      { x: r.x, y: y0, w: x0 - r.x, h: y1 - y0 }, { x: x1, y: y0, w: r.x + r.w - x1, h: y1 - y0 }
    ].filter((q) => q.w > 0 && q.h > 0)
  }), [area])
}
