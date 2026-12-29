import type { CaptionOverlay } from '../captions/captions'
import type { Rect } from '../recording/types'
import { GLASS_SIZE, type GlassState } from '../planner/magnifier'
import type { CursorState } from './cursor'
import { partFor, type Closeness } from '../planner/webcamBubble'
import type { Layout } from './layout'
import { hiding } from './hide'
import { drawMarks, type SceneMark } from './marks'
import { inside } from './overlays'
import { drawText, type SceneText } from './texts'
import { sweep, type ComposeClick, type ComposeInput, type Optics, type Shot, type Texture } from './optics'
import { drawWallpaper, wallpaperOf } from './wallpapers'
import { gradientOf, type RenderStyle, type Rgb } from './style'

/**
 * The one drawing routine of Zoomies. The live preview, the exporter and the
 * tests all call drawScene with a normal 2D canvas, so what is reviewed is
 * what is exported. In the app the canvas is Chromium's (graphics card when
 * there is one); in tests it is @napi-rs/canvas, which wraps the same Skia
 * library.
 */

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** A picture the scene can draw a part of: a video element, a decoded frame, a canvas. */
export interface Picture {
  width: number
  height: number
  /** the picture as a canvas, if it is one: shapes can be filled with that directly */
  image?: () => CanvasImageSource | null
  /** the picture for the graphics card; null when there is none yet */
  texture?: () => Texture | null
  draw(ctx: Ctx2D, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void
}

export interface Layer {
  ctx: Ctx2D
  image: CanvasImageSource
}

/** One for the screen or the camera alone, one for both next to each other, and the bare background for the way between. */
const BACK_LAYERS = 3
const KEPT_LAYERS = 24
const SCRATCH_LAYERS = 8

/** Release a canvas's backing pixels right away instead of waiting for garbage collection. */
function releaseLayer(layer: Layer | undefined): void {
  const img = layer?.image as { width?: number; height?: number } | undefined
  if (img && typeof img.width === 'number' && typeof img.height === 'number') {
    try {
      img.width = 0
      img.height = 0
    } catch {
      // read-only image source
    }
  }
}

/** Creates helper canvases and keeps the parts of the picture that never change between frames. */
export class SceneKit {
  private back = new Map<string, Layer>()
  private keep = 1
  private scratch = new Map<string, Layer>()
  private kept = new Map<string, Layer>()
  captionCache = new Map<string, { w: number; h: number; bw: number; bh: number }>()

  /** `optics`: enlarging and motion blur on the graphics card, where there is one */
  constructor(
    readonly createLayer: (w: number, h: number) => Layer,
    readonly optics: Optics | null = null,
    readonly cacheBare = false
  ) {}

  dispose(): void {
    for (const l of this.back.values()) releaseLayer(l)
    for (const l of this.kept.values()) releaseLayer(l)
    for (const l of this.scratch.values()) releaseLayer(l)
    for (const { layer } of this.hidden.values()) releaseLayer(layer)
    this.hidden.clear()
    this.back.clear()
    this.kept.clear()
    this.scratch.clear()
    this.captionCache.clear()
    this.optics?.dispose()
  }

  /**
   * what lies behind the content (background, drop shadow): painted once, then
   * reused. They are as large as the video, so only one stays, and a few where
   * the views change (`several`), or each change would paint them again.
   */
  backLayer(key: string, w: number, h: number, several: boolean, paint: (ctx: Ctx2D) => void): Layer {
    let layer = this.back.get(key)
    if (!layer) {
      layer = this.createLayer(w, h)
      paint(layer.ctx)
    }
    this.back.delete(key)
    this.back.set(key, layer) // the one used last comes last
    if (several) this.keep = BACK_LAYERS
    while (this.back.size > this.keep) {
      const oldest = this.back.keys().next().value!
      releaseLayer(this.back.get(oldest))
      this.back.delete(oldest)
    }
    return layer
  }

  /** Return a cached kept layer and mark it recently used, without invoking paint. */
  getKept(key: string): Layer | undefined {
    const layer = this.kept.get(key)
    if (!layer) return undefined
    this.kept.delete(key)
    this.kept.set(key, layer)
    return layer
  }

  /** a small picture that is painted once; only the latest few are kept */
  keptLayer(key: string, w: number, h: number, paint: (ctx: Ctx2D) => void): Layer {
    let layer = this.kept.get(key)
    if (!layer) {
      layer = this.createLayer(w, h)
      paint(layer.ctx)
    } else {
      this.kept.delete(key)
    }
    this.kept.set(key, layer)
    while (this.kept.size > KEPT_LAYERS) {
      const oldest = this.kept.keys().next().value!
      releaseLayer(this.kept.get(oldest))
      this.kept.delete(oldest)
      this.captionCache.delete(oldest)
    }
    return layer
  }

  /** Drop a cached back layer once its pixels have been uploaded to the GPU texture. */
  dropBackLayer(key: string): void {
    const layer = this.back.get(key)
    if (!layer) return
    releaseLayer(layer)
    this.back.delete(key)
  }

  private readonly hidden = new Map<string, { layer: Layer; w: number; h: number }>()
  /**
   * For hiding places of the screen: the `screen` without them, and two smaller ones on the way there. Of their own,
   * because scenes are drawn from it into the others.
   */
  hiddenLayer(which: 'screen' | 'one' | 'other', w: number, h: number): Layer {
    let has = this.hidden.get(which)
    if (has?.w !== w || has.h !== h) {
      releaseLayer(has?.layer)
      this.hidden.set(which, has = { layer: this.createLayer(w, h), w, h })
    }
    return has.layer
  }

  /** small scratch canvas, reused between frames */
  scratchLayer(w: number, h: number): Layer {
    const key = `${w}x${h}`
    let layer = this.scratch.get(key)
    if (!layer) {
      layer = this.createLayer(w, h)
    } else {
      this.scratch.delete(key)
    }
    this.scratch.set(key, layer)
    while (this.scratch.size > SCRATCH_LAYERS) {
      const oldest = this.scratch.keys().next().value!
      releaseLayer(this.scratch.get(oldest))
      this.scratch.delete(oldest)
    }
    return layer
  }
}

export interface SceneOverlay {
  id: string
  picture: Picture
  /** pixels of the video; null = it fills all of it */
  rect: Rect | null
  alpha: number
  transparent: boolean
  /** the small camera is drawn over it */
  underCamera: boolean
}

export interface SceneFrame {
  /** output canvas size */
  out: { width: number; height: number }
  /** size the recorded coordinates refer to */
  screen: { width: number; height: number }
  /** part of the screen the camera shows */
  view: Rect
  /** screen and camera are not in their normal places; pixels of the video */
  layout?: Layout | null
  /** what it shows when the shutter opens and when it closes; absent = no motion blur */
  motion?: { from: Rect; to: Rect } | null
  /** where the pointer is at those two moments */
  trail?: { from: Point; to: Point } | null
  glass?: GlassState | null
  style: RenderStyle
  /** output pixels per style pixel (style sizes are meant for a 1080p video) */
  uiScale: number
  /** original-timeline time, for click effects */
  t: number
  picture: Picture
  /** places of the screen that nobody may read */
  hidden?: Rect[]
  cursor: CursorState | null
  caption: CaptionOverlay | null
  /** rect in fractions of the content area */
  webcam: { picture: Picture; rect: Rect; /** absent = all of its picture */ near?: Closeness } | null
  /** pictures on top, the lowest first */
  overlays?: SceneOverlay[]
  /** words on top of everything but the captions, the lowest first */
  texts?: SceneText[]
  /** what points at places of the screen */
  marks?: SceneMark[]
  /** the user's own background picture; `key` names it */
  backdropImage?: (Picture & { key: string }) | null
}

export interface Point {
  x: number
  y: number
}

export const CAPTION_FONT = 'Zoomies Caption'
export const captionFont = (size: number): string => `700 ${size}px "${CAPTION_FONT}", "Segoe UI", system-ui, sans-serif`

const css = (c: Rgb, a = 1): string => `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`

/**
 * Where the video sits on the canvas: as large as the padding allows, in the
 * middle, and with the proportions of what the camera shows — never stretched.
 */
export function contentRect(out: { width: number; height: number }, aspect: number, padding: number): Rect {
  const pad = Math.max(0, Math.min(padding, out.width / 2 - 1, out.height / 2 - 1))
  const maxW = out.width - 2 * pad
  const maxH = out.height - 2 * pad
  let w = Math.min(maxW, maxH * aspect)
  let h = w / aspect
  // absorb rounding, so an unpadded video covers the canvas to the last pixel
  if (out.width - w < 2 && pad === 0) w = out.width
  if (out.height - h < 2 && pad === 0) h = out.height
  return { x: Math.round((out.width - w) / 2), y: Math.round((out.height - h) / 2), w: Math.round(w), h: Math.round(h) }
}

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)))
}

// arrow pointer, tip at (0,0), unit height
const ARROW: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, 0.84],
  [0.2, 0.66],
  [0.33, 0.97],
  [0.46, 0.915],
  [0.33, 0.61],
  [0.6, 0.61]
]

function arrowPath(ctx: Ctx2D, x: number, y: number, size: number): void {
  ctx.beginPath()
  ctx.moveTo(x + ARROW[0]![0] * size, y + ARROW[0]![1] * size)
  for (let i = 1; i < ARROW.length; i++) {
    const pt = ARROW[i]!
    ctx.lineTo(x + pt[0] * size, y + pt[1] * size)
  }
  ctx.closePath()
}

const PRESS_SEC = 0.22

function drawCursor(ctx: Ctx2D, cursor: CursorState, x: number, y: number, size: number, t: number): void {
  const click = cursor.clicks[cursor.clicks.length - 1]
  const age = click ? t - click.t : Infinity
  // a short dip in size makes the press itself visible
  const press = age >= 0 && age < PRESS_SEC ? Math.sin((age / PRESS_SEC) * Math.PI) * 0.16 : 0
  const s = size * (1 - press)
  ctx.save()
  ctx.lineJoin = 'round'
  arrowPath(ctx, x + s * 0.03, y + s * 0.07, s)
  ctx.lineWidth = s * 0.16
  ctx.fillStyle = 'rgba(0, 0, 0, 0.16)'
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.16)'
  ctx.stroke()
  ctx.fill()
  arrowPath(ctx, x, y, s)
  ctx.lineWidth = s * 0.11
  ctx.strokeStyle = 'rgb(20, 20, 22)'
  ctx.stroke()
  ctx.fillStyle = 'rgb(255, 255, 255)'
  ctx.fill()
  ctx.restore()
}

function drawBlurredFrame(ctx: Ctx2D, kit: SceneKit, f: SceneFrame): void {
  const { width: W, height: H } = f.out
  // Shrink the frame in two steps and stretch it over the canvas in two more: a
  // very wide blur for almost no work, where a real blur filter costs more than
  // the rest of the frame together.
  const scratch = (width: number) => {
    const w = Math.min(W, width)
    const h = Math.max(2, Math.round((w * H) / W))
    const layer = kit.scratchLayer(w, h)
    layer.ctx.imageSmoothingEnabled = true
    layer.ctx.imageSmoothingQuality = 'high'
    return { ...layer, w, h }
  }
  const mid = scratch(96)
  const tiny = scratch(20)
  const wide = scratch(240)
  f.picture.draw(mid.ctx, 0, 0, f.picture.width, f.picture.height, 0, 0, mid.w, mid.h)
  tiny.ctx.drawImage(mid.image, 0, 0, mid.w, mid.h, 0, 0, tiny.w, tiny.h)
  // overscan by half a tiny pixel, whose outer half has nothing to blend with
  const ex = wide.w / tiny.w / 2
  const ey = wide.h / tiny.h / 2
  wide.ctx.drawImage(tiny.image, -ex, -ey, wide.w + 2 * ex, wide.h + 2 * ey)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'low'
  ctx.drawImage(wide.image, 0.5, 0.5, wide.w - 1, wide.h - 1, 0, 0, W, H)
  ctx.fillStyle = `rgba(0, 0, 0, ${f.style.backdropDarken})`
  ctx.fillRect(0, 0, W, H)
}

/** Fill an area with a picture without stretching it: whatever is too long is left out. */
function drawCover(ctx: Ctx2D, p: Picture, x: number, y: number, w: number, h: number, near?: Closeness): void {
  const s = partFor(p, w, h, near)
  p.draw(ctx, s.x, s.y, s.w, s.h, x, y, w, h)
}

function fillBackground(ctx: Ctx2D, W: number, H: number, f: SceneFrame): void {
  const { style } = f
  if (style.backdrop === 'wallpaper') return drawWallpaper(ctx, W, H, wallpaperOf(style.wallpaper))
  if (style.backdrop === 'image' && f.backdropImage) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    return drawCover(ctx, f.backdropImage, 0, 0, W, H)
  }
  ctx.fillStyle = css(style.background)
  if (style.backdrop === 'gradient') {
    const { from, to } = gradientOf(style.background)
    const g = ctx.createLinearGradient(0, 0, W, H)
    g.addColorStop(0, css(from))
    g.addColorStop(0.5, css(style.background))
    g.addColorStop(1, css(to))
    ctx.fillStyle = g
  }
  ctx.fillRect(0, 0, W, H)
}

/** The background alone, for while something moves over it. */
function bareBackground(kit: SceneKit, f: SceneFrame): Layer {
  const { style, out } = f
  const key = `bare,${out.width},${out.height},${style.backdrop},${style.wallpaper},${f.backdropImage?.key ?? ''},${style.background.r},${style.background.g},${style.background.b}`
  return kit.backLayer(key, out.width, out.height, true, (s) => fillBackground(s, out.width, out.height, f))
}

/** The drop shadow of the video for something that moves: painted small for steps in size, and stretched. */
function movingShadowOf(kit: SceneKit, f: SceneFrame, r: Rect, radius: number, strength: number): { key: string; layer: Layer; rect: Rect; alpha: number } | null {
  const { style, uiScale: k } = f
  if (style.shadowAlpha <= 0 || strength <= 0) return null
  // a soft shadow has no details, so a quarter of the size is enough
  const small = Math.min(1, Math.max(0.25, 3 / Math.max(1, style.shadowBlurPx * k)))
  const step = (v: number): number => Math.max(1, Math.round((v * small) / 8)) * 8
  const [w, h] = [step(r.w), step(r.h)]
  const blur = style.shadowBlurPx * k * small
  const room = Math.ceil(blur * 3)
  const round = Math.round(radius * small)
  const key = `shadow,${w},${h},${round},${blur},${style.shadowColor.r},${style.shadowColor.g},${style.shadowColor.b}`
  const layer = kit.keptLayer(key, w + 2 * room, h + 2 * room, (s) => {
    if (blur > 0) s.filter = `blur(${blur}px)`
    s.fillStyle = css(style.shadowColor)
    roundRect(s, room, room, w, h, round)
    s.fill()
    s.filter = 'none'
  })
  const [rx, ry] = [(room * r.w) / w, (room * r.h) / h]
  return {
    key,
    layer,
    rect: { x: r.x - rx, y: r.y - ry + style.shadowOffsetYPx * k, w: r.w + 2 * rx, h: r.h + 2 * ry },
    alpha: style.shadowAlpha * strength
  }
}

function drawMovingShadow(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, r: Rect, radius: number, strength: number): void {
  const s = movingShadowOf(kit, f, r, radius, strength)
  if (!s) return
  ctx.save()
  ctx.globalAlpha = s.alpha
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'low'
  ctx.drawImage(s.layer.image, s.rect.x, s.rect.y, s.rect.w, s.rect.h)
  ctx.restore()
}

/**
 * What surrounds the video: background and shadow. Apart from a blurred frame
 * it never changes, so it is painted once, with a hole where the video goes, and
 * laid over it. That also rounds the corners of the video; clipping every frame
 * to a rounded shape looks the same and takes much longer.
 */
function surroundingsKey(f: SceneFrame, c: Rect, radius: number): string {
  const { style, uiScale: k } = f
  const { width: W, height: H } = f.out
  const blur = style.shadowBlurPx * k
  const offY = style.shadowOffsetYPx * k
  const moving = style.backdrop === 'blur'
  const sc = style.shadowColor
  const bc = style.background
  return `${moving ? 1 : 0},${W},${H},${c.x},${c.y},${c.w},${c.h},${radius},${blur},${offY},${style.shadowAlpha},${sc.r},${sc.g},${sc.b},${style.backdrop},${style.wallpaper},${f.backdropImage?.key ?? ''},${bc.r},${bc.g},${bc.b}`
}

function surroundingsOf(kit: SceneKit, f: SceneFrame, c: Rect, radius: number): { key: string; layer: Layer } {
  const { style } = f
  const { width: W, height: H } = f.out
  const moving = style.backdrop === 'blur'
  const key = surroundingsKey(f, c, radius)
  const layer = kit.backLayer(key, W, H, !!f.layout, (s) => {
    // In the editor, reuse the cached bare background so margin/corner sliders stay instant;
    // in live/export, paint directly to avoid holding a second full-resolution 1080p/4K canvas.
    if (!moving) {
      if (kit.cacheBare) s.drawImage(bareBackground(kit, f).image, 0, 0)
      else fillBackground(s, W, H, f)
    }
    if (style.shadowAlpha > 0) drawMovingShadow(s, kit, f, c, radius, 1)
    if (moving) return // laid under the video, see drawScene
    s.globalCompositeOperation = 'destination-out'
    s.fillStyle = 'rgb(0, 0, 0)'
    roundRect(s, c.x, c.y, c.w, c.h, radius)
    s.fill()
    s.globalCompositeOperation = 'source-over'
  })
  return { key, layer }
}

/** Movements shorter than this many pixels do not blur anything. */
const SHARP_PX = 0.6

/** without the graphics card every step of the blur is a whole picture */
const PLAIN_STEP_PX = 3
const PLAIN_SAMPLES = 10

/** Draw the part of the recorded picture that `shot` describes, in pixels of the picture, to (x, y). */
function drawPicture(ctx: Ctx2D, kit: SceneKit, p: Picture, shot: Shot, x: number, y: number): void {
  const { view, from, to, width, height } = shot
  const scale = width / view.w
  const way = sweep(shot)
  if (kit.optics && p.texture && (way > SHARP_PX / 2 || scale > 1.01)) {
    const texture = p.texture()
    const image = texture && kit.optics.draw(texture, shot)
    if (image) return ctx.drawImage(image, 0, 0, width, height, x, y, width, height)
  }
  ctx.imageSmoothingEnabled = true
  // 'medium' adds mipmaps, which only matter when shrinking a lot (preview)
  ctx.imageSmoothingQuality = scale < 0.7 ? 'medium' : 'low'
  const n = way > SHARP_PX ? Math.min(PLAIN_SAMPLES, Math.max(2, Math.ceil(way / PLAIN_STEP_PX))) : 1
  if (n === 1) return p.draw(ctx, view.x, view.y, view.w, view.h, x, y, width, height)
  const step = kit.scratchLayer(width, height)
  step.ctx.imageSmoothingQuality = ctx.imageSmoothingQuality
  ctx.save()
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n
    const at = (key: keyof Rect): number => from[key] + (to[key] - from[key]) * u
    // on the way over another canvas: mixing while scaling rounds down each time and would darken the picture
    p.draw(step.ctx, at('x'), at('y'), at('w'), at('h'), 0, 0, width, height)
    ctx.globalAlpha = 1 / (i + 1) // each one counts the same in the end
    ctx.drawImage(step.image, 0, 0, width, height, x, y, width, height)
  }
  ctx.restore()
}

/** Copies the smeared pointer is made of. A canvas counts in 255ths, and these divide them almost evenly. */
const POINTER_COPIES = [2, 3, 4, 5, 6, 8, 10, 12, 15, 17, 23, 28, 32, 36, 42, 51]
const POINTER_STEP_PX = 1.5
/** The pointer is smeared less than the picture: it has to be found again after a quick move. */
const POINTER_SHARE = 0.6
/** layers are made in steps of this size, so that only a few different ones exist */
const LAYER_STEP = 128

/** Cached cursor arrow sprite for a quantized visual size. */
function cursorSprite(kit: SceneKit, cursor: CursorState, size: number, t: number): { key: string; layer: Layer; side: number; room: number } {
  const click = cursor.clicks[cursor.clicks.length - 1]
  const age = click ? t - click.t : Infinity
  const press = age >= 0 && age < PRESS_SEC ? Math.sin((age / PRESS_SEC) * Math.PI) * 0.16 : 0
  const s = Math.max(1, Math.round(size * (1 - press) * 4) / 4)
  const room = Math.ceil(s * 1.2)
  const side = Math.ceil((2 * room) / LAYER_STEP) * LAYER_STEP
  const key = `cursor-sprite:${s}:${side}`
  const layer = kit.keptLayer(key, side, side, (ctx) => {
    ctx.save()
    ctx.lineJoin = 'round'
    arrowPath(ctx, room + s * 0.03, room + s * 0.07, s)
    ctx.lineWidth = s * 0.16
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)'
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.16)'
    ctx.stroke()
    ctx.fill()
    arrowPath(ctx, room, room, s)
    ctx.lineWidth = s * 0.11
    ctx.strokeStyle = 'rgb(20, 20, 22)'
    ctx.stroke()
    ctx.fillStyle = 'rgb(255, 255, 255)'
    ctx.fill()
    ctx.restore()
  })
  return { key, layer, side, room }
}

/** The pointer, smeared along its way (points in pixels of the video) if it is fast. */
function drawPointer(ctx: Ctx2D, kit: SceneKit, cursor: CursorState, way: [Point, Point, Point], size: number, t: number): void {
  const m = way[1]
  const short = (p: Point): Point => ({ x: m.x + (p.x - m.x) * POINTER_SHARE, y: m.y + (p.y - m.y) * POINTER_SHARE })
  const [a, b] = [short(way[0]), short(way[2])]
  const first = Math.hypot(m.x - a.x, m.y - a.y)
  const length = first + Math.hypot(b.x - m.x, b.y - m.y)
  if (length < POINTER_STEP_PX) return drawCursor(ctx, cursor, m.x, m.y, size, t)
  const n = POINTER_COPIES.find((c) => c >= length / POINTER_STEP_PX) ?? POINTER_COPIES.at(-1)!
  const round = (v: number): number => Math.ceil(v / LAYER_STEP) * LAYER_STEP
  const sprite = cursorSprite(kit, cursor, size, t)
  const { room } = sprite
  const x = Math.floor(Math.min(a.x, m.x, b.x)) - room
  const y = Math.floor(Math.min(a.y, m.y, b.y)) - room
  const w = round(Math.max(a.x, m.x, b.x) - x + room)
  const h = round(Math.max(a.y, m.y, b.y) - y + room)
  const sum = kit.scratchLayer(w, h)
  sum.ctx.clearRect(0, 0, w, h)
  sum.ctx.save()
  sum.ctx.globalCompositeOperation = 'lighter' // add up the copies
  sum.ctx.globalAlpha = 1 / n
  for (let i = 0; i < n; i++) {
    const s = ((i + 0.5) / n) * length
    const [p, q, u] = s < first ? [a, m, s / first] : [m, b, (s - first) / Math.max(1e-6, length - first)]
    sum.ctx.drawImage(sprite.layer.image, p.x + (q.x - p.x) * u - x - room, p.y + (q.y - p.y) * u - y - room)
  }
  sum.ctx.restore()
  ctx.drawImage(sum.image, x, y)
}

function drawClicks(ctx: Ctx2D, f: SceneFrame, toX: (x: number) => number, toY: (y: number) => number, k: number): void {
  const { style, t } = f
  for (const c of f.cursor?.clicks ?? []) {
    const age = t - c.t
    if (age < 0 || age >= style.clickEffectSec) continue
    const p = age / style.clickEffectSec
    const r = (12 + 34 * (1 - (1 - p) * (1 - p))) * k
    const a = (1 - p) * (1 - p) * 0.55
    const x = toX(c.x)
    const y = toY(c.y)
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, css(style.clickColor, a))
    g.addColorStop(0.55, css(style.clickColor, a * 0.6))
    g.addColorStop(1, css(style.clickColor, 0))
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
}

/** The bubble grows and shrinks all the time; its shadow is painted for steps of this many pixels and stretched. */
const SHADOW_STEP = 16

/** The shadow that lifts something round or rounded off the picture behind it. */
function shadowOf(kit: SceneKit, f: SceneFrame, x: number, y: number, w: number, h: number, radius: number, circle: boolean, strength = 1): { key: string; layer: Layer; rect: Rect; alpha: number } | null {
  const { style, uiScale: k } = f
  const alpha = 0.64 * style.shadowAlpha
  if (alpha <= 0 || strength <= 0) return null
  const sw = Math.max(SHADOW_STEP, Math.round(w / SHADOW_STEP) * SHADOW_STEP)
  const sh = Math.max(SHADOW_STEP, Math.round((sw * h) / w))
  const room = Math.ceil(36 * k)
  const round = circle ? Math.min(sw, sh) / 2 : radius
  const key = `webcam shadow,${sw},${sh},${round},${k},${alpha}`
  const layer = kit.keptLayer(key, sw + 2 * room, sh + 2 * room, (s) => {
    s.filter = `blur(${9 * k}px)`
    s.fillStyle = `rgba(0, 0, 0, ${alpha})`
    roundRect(s, room, room, sw, sh, round)
    s.fill()
    s.filter = 'none'
  })
  const rx = (room * w) / sw
  const ry = (room * h) / sh
  return {
    key,
    layer,
    rect: { x: x - rx, y: y - ry + 6 * k, w: w + 2 * rx, h: h + 2 * ry },
    alpha: strength
  }
}

function drawShadow(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, x: number, y: number, w: number, h: number, radius: number, circle: boolean, strength = 1): void {
  const s = shadowOf(kit, f, x, y, w, h, radius, circle, strength)
  if (!s) return
  ctx.save()
  ctx.globalAlpha *= s.alpha
  ctx.drawImage(s.layer.image, s.rect.x, s.rect.y, s.rect.w, s.rect.h)
  ctx.restore()
}

function drawWebcam(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, c: Rect): void {
  if (!f.webcam) return
  const { picture, rect, near } = f.webcam
  if (rect.w <= 0 || rect.h <= 0 || picture.width === 0 || picture.height === 0) return
  const { style, uiScale: k, layout } = f
  const { x, y, w, h } = layout?.webcam ?? { x: c.x + rect.x * c.w, y: c.y + rect.y * c.h, w: rect.w * c.w, h: rect.h * c.h }
  // on its way to a larger place it takes on the look of the screen
  const small = layout?.small ?? 1
  const own = style.webcamCircle ? Math.min(w, h) / 2 : style.webcamCornerRadiusPx * k
  const radius = own * small + style.cornerRadiusPx * k * (1 - small)
  if (layout?.covered) {
    // it takes the place of the screen, whose surroundings give it corners and shadow
    ctx.save()
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'low'
    if (style.webcamMirror) {
      ctx.translate(2 * x + w, 0)
      ctx.scale(-1, 1)
    }
    drawCover(ctx, picture, x, y, w, h, near)
    ctx.restore()
    return
  }
  if (small > 0) drawShadow(ctx, kit, f, x, y, w, h, radius, style.webcamCircle && small === 1, small)
  if (small < 1) drawMovingShadow(ctx, kit, f, { x, y, w, h }, radius, 1 - small)
  ctx.save()
  ctx.imageSmoothingEnabled = true
  // 'medium' first makes a row of smaller copies, which only pays when shrinking a lot
  const seen = partFor(picture, w, h, near)
  ctx.imageSmoothingQuality = h / seen.h < 0.5 ? 'medium' : 'low'
  if (style.webcamMirror) {
    ctx.translate(2 * x + w, 0)
    ctx.scale(-1, 1)
  }
  const image = picture.image?.()
  const fill = image ? ctx.createPattern(image, 'no-repeat') : null
  if (fill) {
    // same result as below without a clip, which costs more than all the rest
    const scale = w / seen.w
    ctx.translate(x - seen.x * scale, y - seen.y * scale)
    ctx.scale(scale, scale)
    ctx.fillStyle = fill
    roundRect(ctx, seen.x, seen.y, seen.w, seen.h, radius / scale)
    ctx.fill()
  } else {
    roundRect(ctx, x, y, w, h, radius)
    ctx.clip()
    drawCover(ctx, picture, x, y, w, h, near)
  }
  ctx.restore()
  const b = style.webcamBorderPx * k
  if (b > 0 && small > 0) {
    ctx.strokeStyle = css(style.webcamBorderColor, style.webcamBorderAlpha * small)
    ctx.lineWidth = b
    roundRect(ctx, x + b / 2, y + b / 2, w - b, h - b, radius - b / 2)
    ctx.stroke()
  }
}

/** A round magnifying glass over the spot, with the pointer in it. */
function drawGlass(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, c: Rect): void {
  const { glass, view, screen, picture, uiScale: k } = f
  if (!glass) return
  const scale = c.w / view.w // pixels of the video per pixel of the screen
  const size = 2 * Math.round((GLASS_SIZE * Math.min(c.w, c.h) * (0.6 + 0.4 * glass.open)) / 2)
  const r = size / 2
  // what it shows stays on the screen, and it stays inside the video
  const w = size / (scale * glass.zoom)
  const inside = (v: number, lo: number, hi: number): number => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)))
  const sx = inside(glass.x, w / 2, screen.width - w / 2)
  const sy = inside(glass.y, w / 2, screen.height - w / 2)
  const edge = r + 10 * k
  const mx = Math.round(inside(c.x + (glass.x - view.x) * scale, c.x + edge, c.x + c.w - edge))
  const my = Math.round(inside(c.y + (glass.y - view.y) * scale, c.y + edge, c.y + c.h - edge))
  const x = mx - r
  const y = my - r
  const circle = (radius: number): void => {
    ctx.beginPath()
    ctx.arc(mx, my, radius, 0, Math.PI * 2)
  }
  ctx.save()
  ctx.globalAlpha = Math.min(1, glass.open * 2.5)
  drawShadow(ctx, kit, f, x, y, size, size, r, true)
  ctx.save()
  circle(r)
  ctx.clip()
  const px = picture.width / screen.width
  const py = picture.height / screen.height
  const part: Rect = { x: (sx - w / 2) * px, y: (sy - w / 2) * py, w: w * px, h: w * py }
  drawPicture(ctx, kit, picture, { view: part, from: part, to: part, width: size, height: size }, x, y)
  const toX = (v: number): number => mx + (v - sx) * scale * glass.zoom
  const toY = (v: number): number => my + (v - sy) * scale * glass.zoom
  const grow = Math.sqrt(Math.max(1, (screen.height / view.h) * glass.zoom))
  drawClicks(ctx, f, toX, toY, k * grow)
  if (f.cursor?.visible) {
    drawCursor(ctx, f.cursor, toX(f.cursor.x), toY(f.cursor.y), f.style.cursorScalePx * k * grow, f.t)
  }
  // light falls on it from the top left
  const shine = ctx.createLinearGradient(x, y, x + size, y + size)
  shine.addColorStop(0, 'rgba(255, 255, 255, 0.13)')
  shine.addColorStop(0.32, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = shine
  ctx.fillRect(x, y, size, size)
  ctx.restore()
  ctx.lineWidth = 1.5 * k
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)'
  circle(r + 0.5 * k)
  ctx.stroke()
  ctx.lineWidth = 3 * k
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)'
  circle(r - 1.5 * k)
  ctx.stroke()
  ctx.restore()
}

/** Cached tight-box rendering of the current caption pill (only redrawn when text or active word changes). */
function captionOf(kit: SceneKit, f: SceneFrame, c: Rect): { key: string; layer: Layer; rect: Rect } | null {
  const allLines = f.caption?.lines
  if (!f.caption || !allLines || allLines.length === 0) return null
  const lines = allLines.every((l) => l.text.length > 0) ? allLines : allLines.filter((l) => l.text.length > 0)
  if (lines.length === 0) return null
  const { style, uiScale: k } = f
  const baseSize = style.captionFontPx * k
  const activeWord = f.caption.activeWord
  const bgc = style.captionBgColor
  const fg = style.captionColor
  const hi = style.captionHighlightColor
  let key = `cap\n${Math.round(c.w)}\n${baseSize.toFixed(2)}\n${style.captionBgAlpha}\n${bgc.r},${bgc.g},${bgc.b}\n${fg.r},${fg.g},${fg.b}\n${hi.r},${hi.g},${hi.b}\n${activeWord ? `${activeWord.line}:${activeWord.word}` : ''}`
  for (let i = 0; i < lines.length; i++) key += `\n${lines[i]!.text}`

  // Fast path: skip font setup and measureText completely when this exact caption pill is already cached
  const cachedLayer = kit.getKept(key)
  const cachedSize = cachedLayer ? kit.captionCache.get(key) : undefined
  if (cachedLayer && cachedSize) {
    const x = Math.round(c.x + (c.w - cachedSize.w) / 2) - 1
    const y = Math.round(c.y + c.h - style.captionBottomMarginPx * k - cachedSize.h) - 1
    return { key, layer: cachedLayer, rect: { x, y, w: cachedSize.bw, h: cachedSize.bh } }
  }

  const measureCtx = kit.scratchLayer(16, 16).ctx
  let size = baseSize
  measureCtx.font = captionFont(size)
  let widths = lines.map((l) => measureCtx.measureText(l.text).width)
  let blockW = Math.max(...widths)
  const room = c.w * 0.92 - size
  if (blockW > room && room > 0) {
    size *= room / blockW
    measureCtx.font = captionFont(size)
    widths = lines.map((l) => measureCtx.measureText(l.text).width)
    blockW = Math.max(...widths)
  }
  const lineH = size * 1.24
  const padX = size * 0.5
  const padY = size * 0.32
  const w = blockW + 2 * padX
  const h = lines.length * lineH + 2 * padY
  const bw = Math.max(2, Math.ceil(w) + 2)
  const bh = Math.max(2, Math.ceil(h) + 2)
  const x = Math.round(c.x + (c.w - w) / 2) - 1
  const y = Math.round(c.y + c.h - style.captionBottomMarginPx * k - h) - 1

  const layer = kit.keptLayer(key, bw, bh, (ctx) => {
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    ctx.font = captionFont(size)
    ctx.fillStyle = css(style.captionBgColor, style.captionBgAlpha)
    roundRect(ctx, 1, 1, w, h, size * 0.42)
    ctx.fill()
    lines.forEach((line, i) => {
      const lx = 1 + (w - widths[i]!) / 2
      const ly = 1 + padY + i * lineH + size * 0.97
      const active = activeWord?.line === i ? line.words[activeWord.word] : undefined
      if (!active) {
        ctx.fillStyle = css(style.captionColor)
        ctx.fillText(line.text, lx, ly)
        return
      }
      const before = line.text.slice(0, active.colStart)
      const word = line.text.slice(active.colStart, active.colEnd)
      const wx = lx + ctx.measureText(before).width
      ctx.fillStyle = css(style.captionColor)
      ctx.fillText(before, lx, ly)
      ctx.fillText(line.text.slice(active.colEnd), wx + ctx.measureText(word).width, ly)
      ctx.fillStyle = css(style.captionHighlightColor)
      ctx.fillText(word, wx, ly)
    })
  })
  kit.captionCache.set(key, { w, h, bw, bh })
  return { key, layer, rect: { x, y, w: bw, h: bh } }
}

function drawCaption(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, c: Rect): void {
  const cap = captionOf(kit, f, c)
  if (!cap) return
  ctx.drawImage(cap.layer.image, cap.rect.x, cap.rect.y)
}

/** The recorded screen with everything that belongs to it, filling `c`. */
function drawScreen(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, c: Rect): void {
  const { style, view, uiScale: k, picture } = f
  const px = picture.width / f.screen.width
  const py = picture.height / f.screen.height
  const part = (r: Rect): Rect => ({ x: r.x * px, y: r.y * py, w: r.w * px, h: r.h * py })
  const from = f.motion?.from ?? view
  const to = f.motion?.to ?? view
  // drawn in whole pixels; while it moves or shrinks, its place has fractions
  const [w, h] = [Math.ceil(c.w), Math.ceil(c.h)]
  const shot: Shot = { view: part(view), from: part(from), to: part(to), width: w, height: h }
  if (w === c.w && h === c.h && Number.isInteger(c.x) && Number.isInteger(c.y)) drawPicture(ctx, kit, picture, shot, c.x, c.y)
  else {
    ctx.save()
    ctx.translate(c.x, c.y)
    ctx.scale(c.w / w, c.h / h)
    drawPicture(ctx, kit, picture, shot, 0, 0)
    ctx.restore()
  }

  // the pointer belongs to the screen, so it is clipped with it
  const toX = (x: number): number => c.x + ((x - view.x) / view.w) * c.w
  const toY = (y: number): number => c.y + ((y - view.y) / view.h) * c.h
  // grow with the zoom, but less than the picture does
  const grow = Math.sqrt(Math.max(1, f.screen.height / view.h))
  if (f.marks) drawMarks(ctx, f.marks, c, view, f.screen, k)
  drawClicks(ctx, f, toX, toY, k * grow)
  if (f.cursor?.visible) {
    const seen = (v: Rect, p: Point): Point => ({ x: c.x + ((p.x - v.x) / v.w) * c.w, y: c.y + ((p.y - v.y) / v.h) * c.h })
    const now = seen(view, f.cursor)
    const { trail } = f
    drawPointer(ctx, kit, f.cursor, trail ? [seen(from, trail.from), now, seen(to, trail.to)] : [now, now, now], style.cursorScalePx * k * grow, f.t)
  }
  drawGlass(ctx, kit, f, c)
}

/**
 * Everything is drawn from this picture: the screen, its blurred copy behind it, a zoom, the magnifying glass. So what is
 * hidden is taken out of it here, once, and cannot come through anywhere.
 */
const withoutHidden = (kit: SceneKit, f: SceneFrame): SceneFrame =>
  f.hidden && f.hidden.length > 0 ? { ...f, picture: hiding(kit, f.picture, f.screen, f.hidden), hidden: undefined } : f

/** Where the recorded screen is in the finished picture, in its pixels; null = only the camera is seen. */
export function screenPlace(f: SceneFrame): Rect | null {
  const { layout, view } = f
  if (layout?.covered) return null
  return layout?.screen ?? contentRect(f.out, view.w / view.h, f.style.paddingPx * f.uiScale)
}

/** Nothing under it can be seen. */
const hides = (o: SceneOverlay): boolean => o.rect === null && !o.transparent && o.alpha >= 1

function drawOverlay(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, o: SceneOverlay): void {
  const { picture: p, transparent } = o
  if (p.width === 0 || p.height === 0) return
  const { width: W, height: H } = f.out
  const { style, uiScale: k } = f
  const whole: Rect = { x: 0, y: 0, w: W, h: H }
  const aspect = p.width / p.height
  let r = o.rect ?? inside(aspect, whole)
  let radius = 0
  ctx.save()
  ctx.globalAlpha = o.alpha
  if (!o.rect && !transparent) {
    // a hair of another shape is a rounding of its size
    if (Math.abs(aspect / (W / H) - 1) < 0.015) r = whole
    else {
      ctx.drawImage(bareBackground(kit, f).image, 0, 0)
      const room = Math.max(style.paddingPx, 24) * k
      r = inside(aspect, { x: room, y: room, w: W - 2 * room, h: H - 2 * room })
    }
  }
  if (!transparent && r !== whole) {
    radius = Math.min(style.cornerRadiusPx * k, Math.min(r.w, r.h) / 4)
    drawShadow(ctx, kit, f, r.x, r.y, r.w, r.h, radius, false)
  }
  if (radius > 0) {
    roundRect(ctx, r.x, r.y, r.w, r.h, radius)
    ctx.clip()
  }
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = r.w < p.width / 2 ? 'medium' : 'high'
  p.draw(ctx, 0, 0, p.width, p.height, r.x, r.y, r.w, r.h)
  ctx.restore()
}

/** A card that is all there hides everything, too. */
const cardHides = (f: SceneFrame): boolean => f.texts?.some((t) => t.look === 'card' && t.alpha >= 1) ?? false

/** Words in dark letters are easier to read on this background. */
function isBright({ style }: SceneFrame): boolean {
  if (style.backdrop !== 'solid' && style.backdrop !== 'gradient') return false
  const { r, g, b } = style.background
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62
}

function drawTexts(ctx: Ctx2D, kit: SceneKit, f: SceneFrame): void {
  for (const t of f.texts ?? []) {
    drawText(ctx, t, f.out, {
      font: captionFont, measuring: () => kit.scratchLayer(16, 16).ctx, kept: (key, w, h, paint) => kit.keptLayer(key, w, h, paint),
      background: () => bareBackground(kit, f), bright: isBright(f)
    }, kit)
  }
}

/**
 * Try to render the complete frame in one WebGL2 pass. Returns the WebGL2
 * OffscreenCanvas (exact size `f.out`) ready for VideoFrame or a single blit,
 * or null when the frame needs the 2D canvas path (no GPU, magnifying glass,
 * overlays, words or marks on top, or mid-transition layout).
 */
export function composeScene(kit: SceneKit, scene: SceneFrame): HTMLCanvasElement | OffscreenCanvas | null {
  const f = withoutHidden(kit, scene)
  const { optics } = kit
  if (!optics || f.glass || (f.overlays && f.overlays.length > 0) || f.texts || f.marks) return null
  const { style, view, uiScale: k, layout } = f
  if (layout && !layout.still) return null
  const covered = layout?.covered === true
  const screenTex = !covered || style.backdrop === 'blur' ? f.picture.texture?.() ?? null : null
  if ((!covered || style.backdrop === 'blur') && !screenTex) return null

  const frame = layout?.frame ?? contentRect(f.out, view.w / view.h, style.paddingPx * k)
  const c = !layout || covered ? frame : layout.screen
  const radius = style.cornerRadiusPx * k
  const padded = c.w < f.out.width || c.h < f.out.height
  const blurred = style.backdrop === 'blur'
  const needBack = padded || radius > 0
  let backOverlay: { key: string; image: TexImageSource | null } | null = null
  let dropKey: string | null = null
  if (needBack) {
    const key = surroundingsKey(f, c, radius)
    if (optics.hasBackOverlay(key)) {
      backOverlay = { key, image: null }
    } else {
      const around = surroundingsOf(kit, f, c, radius)
      backOverlay = { key: around.key, image: around.layer.image as TexImageSource }
      if (!kit.cacheBare && !f.layout) dropKey = around.key
    }
  }

  let screenPart: ComposeInput['screen'] = null
  if (screenTex) {
    const px = f.picture.width / f.screen.width
    const py = f.picture.height / f.screen.height
    const part = (r: Rect): Rect => ({ x: r.x * px, y: r.y * py, w: r.w * px, h: r.h * py })
    const from = f.motion?.from ?? view
    const to = f.motion?.to ?? view
    screenPart = {
      texture: screenTex,
      shot: { view: part(view), from: part(from), to: part(to), width: Math.ceil(c.w), height: Math.ceil(c.h) }
    }
  }

  let webcamPart: ComposeInput['webcam'] = null
  if (f.webcam && f.webcam.rect.w > 0 && f.webcam.rect.h > 0 && f.webcam.picture.width > 0 && f.webcam.picture.height > 0) {
    const camTex = f.webcam.picture.texture?.() ?? null
    if (!camTex) return null // cannot compose without GPU texture for webcam
    const { picture: wp, rect } = f.webcam
    const camRect = covered
      ? frame
      : (layout?.webcam ?? { x: c.x + rect.x * c.w, y: c.y + rect.y * c.h, w: rect.w * c.w, h: rect.h * c.h })
    const small = layout?.small ?? 1
    const own = style.webcamCircle ? Math.min(camRect.w, camRect.h) / 2 : style.webcamCornerRadiusPx * k
    const camRadius = covered ? radius : own * small + style.cornerRadiusPx * k * (1 - small)
    const seen = partFor(wp, camRect.w, camRect.h, f.webcam.near)
    const shrinkRatio = camRect.h / seen.h
    const camShadow = covered
      ? null
      : small > 0
        ? shadowOf(kit, f, camRect.x, camRect.y, camRect.w, camRect.h, camRadius, style.webcamCircle && small === 1, small)
        : movingShadowOf(kit, f, camRect, camRadius, 1)
    const borderPx = covered || small <= 0 ? 0 : style.webcamBorderPx * k
    webcamPart = {
      texture: camTex,
      rect: camRect,
      radius: camRadius,
      mirror: style.webcamMirror,
      uv: { x: seen.x / wp.width, y: seen.y / wp.height, w: seen.w / wp.width, h: seen.h / wp.height },
      lod: shrinkRatio < 0.5 ? -Math.log2(shrinkRatio) : 0,
      borderPx,
      borderColor: [style.webcamBorderColor.r, style.webcamBorderColor.g, style.webcamBorderColor.b],
      borderAlpha: style.webcamBorderAlpha * small,
      shadow: camShadow
        ? { overlay: { key: camShadow.key, image: camShadow.layer.image as TexImageSource }, rect: camShadow.rect, alpha: camShadow.alpha }
        : null
    }
  } else if (covered) {
    return null
  }

  let clicksPart: ComposeInput['clicks'] = null
  let cursorPart: ComposeInput['cursor'] = null
  if (!covered) {
    const toX = (x: number): number => c.x + ((x - view.x) / view.w) * c.w
    const toY = (y: number): number => c.y + ((y - view.y) / view.h) * c.h
    const grow = Math.sqrt(Math.max(1, f.screen.height / view.h))
    if (f.cursor && style.clickEffectSec > 0 && f.cursor.clicks.length > 0) {
      const items: ComposeClick[] = []
      for (const cl of f.cursor.clicks) {
        const age = f.t - cl.t
        if (age < 0 || age >= style.clickEffectSec) continue
        const p = age / style.clickEffectSec
        items.push({
          x: toX(cl.x),
          y: toY(cl.y),
          radius: (12 + 34 * (1 - (1 - p) * (1 - p))) * k * grow,
          alpha: (1 - p) * (1 - p) * 0.55
        })
      }
      if (items.length > 0) clicksPart = { color: [style.clickColor.r, style.clickColor.g, style.clickColor.b], items }
    }
    if (f.cursor?.visible) {
      const from = f.motion?.from ?? view
      const to = f.motion?.to ?? view
      const seen = (v: Rect, p: Point): Point => ({ x: c.x + ((p.x - v.x) / v.w) * c.w, y: c.y + ((p.y - v.y) / v.h) * c.h })
      const m = seen(view, f.cursor)
      const short = (p: Point): Point => ({ x: m.x + (p.x - m.x) * POINTER_SHARE, y: m.y + (p.y - m.y) * POINTER_SHARE })
      const [a, b] = f.trail ? [short(seen(from, f.trail.from)), short(seen(to, f.trail.to))] : [m, m]
      const first = Math.hypot(m.x - a.x, m.y - a.y)
      const length = first + Math.hypot(b.x - m.x, b.y - m.y)
      const steps = length < POINTER_STEP_PX ? 1 : (POINTER_COPIES.find((n) => n >= length / POINTER_STEP_PX) ?? POINTER_COPIES.at(-1)!)
      const sprite = cursorSprite(kit, f.cursor, style.cursorScalePx * k * grow, f.t)
      const bx0 = Math.min(a.x, m.x, b.x) - sprite.room
      const by0 = Math.min(a.y, m.y, b.y) - sprite.room
      const bx1 = Math.max(a.x, m.x, b.x) - sprite.room + sprite.side
      const by1 = Math.max(a.y, m.y, b.y) - sprite.room + sprite.side
      cursorPart = {
        overlay: { key: sprite.key, image: sprite.layer.image as TexImageSource },
        side: sprite.side,
        room: sprite.room,
        a: [a.x, a.y],
        m: [m.x, m.y],
        b: [b.x, b.y],
        first,
        length,
        steps,
        bounds: { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 }
      }
    }
  }

  const cap = captionOf(kit, f, frame)
  const result = optics.compose({
    out: f.out,
    content: c,
    radius,
    covered,
    blurred,
    darken: style.backdropDarken,
    screen: screenPart,
    back: backOverlay,
    webcam: webcamPart,
    clicks: clicksPart,
    cursor: cursorPart,
    caption: cap ? { overlay: { key: cap.key, image: cap.layer.image as TexImageSource }, rect: cap.rect } : null
  })
  // Once uploaded to WebGL2 in non-editor mode (live/export), release the duplicate full-res 2D canvas
  if (result && dropKey) kit.dropBackLayer(dropKey)
  return result
}

/** Draw one finished video frame. */
export function drawScene(ctx: Ctx2D, kit: SceneKit, scene: SceneFrame): void {
  const f = withoutHidden(kit, scene)
  const composed = composeScene(kit, f)
  if (composed) {
    ctx.drawImage(composed, 0, 0)
    return
  }
  const { style, view, uiScale: k, layout } = f
  const frame = layout?.frame ?? contentRect(f.out, view.w / view.h, style.paddingPx * k)
  /** where the main picture is: the screen, or the camera in its place */
  const c = !layout || layout.covered ? frame : layout.screen
  const radius = style.cornerRadiusPx * k
  const padded = c.w < f.out.width || c.h < f.out.height
  const blurred = style.backdrop === 'blur'

  const overlays = f.overlays ?? []
  const covered = overlays.some(hides) || cardHides(f)
  ctx.save()
  if (covered) {
    // the screen under it would be drawn for nothing
  } else if (layout && !layout.still) {
    if (blurred) drawBlurredFrame(ctx, kit, f)
    else ctx.drawImage(bareBackground(kit, f).image, 0, 0)
    drawMovingShadow(ctx, kit, f, c, radius, 1)
    ctx.save()
    roundRect(ctx, c.x, c.y, c.w, c.h, radius)
    ctx.clip()
    drawScreen(ctx, kit, f, c)
    ctx.restore()
  } else {
    const around = padded || radius > 0 ? surroundingsOf(kit, f, c, radius).layer : null
    // a blurred copy of the video changes all the time and has to be under it
    const under = around !== null && blurred
    ctx.save()
    if (under) {
      drawBlurredFrame(ctx, kit, f)
      ctx.drawImage(around.image, 0, 0)
      roundRect(ctx, c.x, c.y, c.w, c.h, radius)
      ctx.clip()
    }
    if (layout?.covered) drawWebcam(ctx, kit, f, frame)
    else drawScreen(ctx, kit, f, c)
    ctx.restore()
    if (around && !under) ctx.drawImage(around.image, 0, 0)
  }

  // with the camera in another place than its corner there is no small camera to keep
  const under = (o: SceneOverlay): boolean => o.underCamera && !layout && f.webcam !== null
  for (const o of overlays) if (under(o)) drawOverlay(ctx, kit, f, o)
  if (!layout?.covered && !overlays.some((o) => hides(o) && !under(o))) drawWebcam(ctx, kit, f, frame)
  for (const o of overlays) if (!under(o)) drawOverlay(ctx, kit, f, o)
  drawTexts(ctx, kit, f)
  drawCaption(ctx, kit, f, frame)
  ctx.restore()
}
