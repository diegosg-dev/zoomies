/** One finished picture: background, rounded frame, zoomed content, click glow, big pointer, captions. */
import { C, FONT, box, drawPointer, type Ctx } from './art'
import { DESK, drawDesk } from './desktop'
import { portraitRect } from './engine/planner/verticalPlanner'
import { cameraAt, visibleRect, type CameraPath } from './engine/planner/zoomPlanner'
import type { RecordedEvent, Rect } from './engine/recording/types'
import { cursorStateAt, defaultCursorOptions, type CursorState } from './engine/render/cursor'

export interface Take {
  events: RecordedEvent[]
  durationSec: number
}

/** The shape of a video: its size, and where the screen sits in it. */
export interface Shape {
  w: number
  h: number
  screen: Rect
  upright: boolean
}
const PAD = 60
const wideH = ((DESK.width - PAD * 2) * DESK.height) / DESK.width
export const WIDE: Shape = { w: DESK.width, h: DESK.height, screen: { x: PAD, y: (DESK.height - wideH) / 2, w: DESK.width - PAD * 2, h: wideH }, upright: false }
export const UPRIGHT: Shape = { w: 506, h: 900, screen: { x: 24, y: 24, w: 458, h: 852 }, upright: true }
export const UPRIGHT_ASPECT = UPRIGHT.screen.w / UPRIGHT.screen.h

/** Words that belong together, and which of them is being said. */
export interface Caption {
  words: string[]
  lit: number
}

export function drawBackdrop(c: Ctx, w: number, h: number): void {
  const g = c.createLinearGradient(0, 0, w, h)
  g.addColorStop(0, '#ffb27a')
  g.addColorStop(1, '#c2185b')
  c.fillStyle = g
  c.fillRect(0, 0, w, h)
}

export function drawShadow(c: Ctx, r: Rect): void {
  for (let i = 5; i > 0; i--) box(c, r.x - i * 3, r.y + 14 - i * 3, r.w + i * 6, r.h + i * 6, 24 + i * 3, 'rgb(29 10 3 / 0.07)')
}

/** The part `view` of the pretend PC, filling `r`, with the big pointer on it. */
export function drawScreen(c: Ctx, r: Rect, view: Rect, zoom: number, events: RecordedEvent[], t: number, cursor: CursorState): void {
  const k = r.w / view.w
  c.save()
  c.beginPath()
  c.roundRect(r.x, r.y, r.w, r.h, 24)
  c.clip()
  c.translate(r.x, r.y)
  c.scale(k, k)
  c.translate(-view.x, -view.y)
  drawDesk(c, events, t)
  for (const click of cursor.clicks) {
    const u = (t - click.t) / 0.45
    if (u >= 1) continue
    c.globalAlpha = (1 - u) * 0.75
    c.strokeStyle = C.ball
    c.lineWidth = 12 * (1 - u) + 2
    c.beginPath()
    c.arc(click.x, click.y, 14 + 46 * (1 - (1 - u) ** 2), 0, Math.PI * 2)
    c.stroke()
    c.globalAlpha = 1
  }
  if (cursor.visible) drawPointer(c, cursor.x, cursor.y, 66 / Math.sqrt(zoom))
  c.restore()
}

function drawCaption(c: Ctx, shape: Shape, caption: Caption): void {
  const size = shape.upright ? 34 : 46
  c.font = `750 ${size}px ${FONT}`
  c.textAlign = 'left'
  c.textBaseline = 'alphabetic'
  const space = size * 0.27
  const widths = caption.words.map((w) => c.measureText(w).width)
  // on as many lines as it needs
  const most = shape.screen.w - (shape.upright ? 60 : 300)
  const lines: number[][] = [[]]
  let used = 0
  widths.forEach((w, i) => {
    if (used > 0 && used + space + w > most) {
      lines.push([])
      used = 0
    }
    lines.at(-1)!.push(i)
    used += (used > 0 ? space : 0) + w
  })
  const tall = size * 1.55
  const top = shape.h * (shape.upright ? 0.72 : 0.9) - lines.length * tall
  lines.forEach((line, n) => {
    const width = line.reduce((s, i) => s + widths[i]!, 0) + space * (line.length - 1)
    let x = (shape.w - width) / 2
    box(c, x - 20, top + n * tall, width + 40, tall + 1, 14, C.ink)
    for (const i of line) {
      c.fillStyle = i === caption.lit ? C.ball : C.white
      c.fillText(caption.words[i]!, x, top + n * tall + size * 1.12)
      x += widths[i]! + space
    }
  })
}

export function drawFilm(c: Ctx, take: Take, path: CameraPath, t: number, shape: Shape, caption: Caption | null = null): void {
  const cam = cameraAt(path, t)
  const view = shape.upright ? portraitRect(cam.cx, cam.cy, cam.zoom, DESK, UPRIGHT_ASPECT) : visibleRect(cam, DESK)
  drawBackdrop(c, shape.w, shape.h)
  drawShadow(c, shape.screen)
  drawScreen(c, shape.screen, view, shape.upright ? 2 : cam.zoom, take.events, t, cursorStateAt(take.events, t, defaultCursorOptions()))
  if (caption) drawCaption(c, shape, caption)
}
