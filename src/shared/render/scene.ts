import type { CaptionOverlay } from '../captions/captions'
import type { Rect } from '../recording/types'
import type { CursorState } from './cursor'
import { drawWallpaper, wallpaperOf } from './wallpapers'
import { gradientOf, type RenderStyle, type Rgb } from './style'

/**
 * The one drawing routine of PunchIn. The live preview, the exporter and the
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
  draw(ctx: Ctx2D, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void
}

export interface Layer {
  ctx: Ctx2D
  image: CanvasImageSource
}

/** Creates helper canvases and keeps the parts of the picture that never change between frames. */
export class SceneKit {
  private back: { key: string; layer: Layer } | null = null
  private scratch = new Map<string, Layer>()
  private kept = new Map<string, Layer>()

  constructor(readonly createLayer: (w: number, h: number) => Layer) {}

  /** what lies behind the content (background, drop shadow): painted once, then reused */
  backLayer(key: string, w: number, h: number, paint: (ctx: Ctx2D) => void): Layer {
    if (this.back?.key !== key) {
      const layer = this.createLayer(w, h)
      paint(layer.ctx)
      this.back = { key, layer }
    }
    return this.back.layer
  }

  /** a small picture that is painted once; only the latest few are kept */
  keptLayer(key: string, w: number, h: number, paint: (ctx: Ctx2D) => void): Layer {
    let layer = this.kept.get(key)
    if (!layer) {
      layer = this.createLayer(w, h)
      paint(layer.ctx)
      this.kept.set(key, layer)
      if (this.kept.size > 24) this.kept.delete(this.kept.keys().next().value!)
    }
    return layer
  }

  /** small scratch canvas, reused between frames */
  scratchLayer(w: number, h: number): Layer {
    const key = `${w}x${h}`
    let layer = this.scratch.get(key)
    if (!layer) this.scratch.set(key, (layer = this.createLayer(w, h)))
    return layer
  }
}

export interface SceneFrame {
  /** output canvas size */
  out: { width: number; height: number }
  /** size the recorded coordinates refer to */
  screen: { width: number; height: number }
  /** part of the screen the camera shows */
  view: Rect
  style: RenderStyle
  /** output pixels per style pixel (style sizes are meant for a 1080p video) */
  uiScale: number
  /** original-timeline time, for click effects */
  t: number
  picture: Picture
  cursor: CursorState | null
  caption: CaptionOverlay | null
  /** rect in fractions of the content area */
  webcam: { picture: Picture; rect: Rect } | null
  /** the user's own background picture; `key` names it */
  backdropImage?: (Picture & { key: string }) | null
}

export const CAPTION_FONT = 'PunchIn Caption'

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
  ARROW.forEach(([ax, ay], i) => {
    if (i === 0) ctx.moveTo(x + ax * size, y + ay * size)
    else ctx.lineTo(x + ax * size, y + ay * size)
  })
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
function drawCover(ctx: Ctx2D, p: Picture, x: number, y: number, w: number, h: number): void {
  const sw = Math.min(p.width, (p.height * w) / h)
  const sh = Math.min(p.height, (p.width * h) / w)
  p.draw(ctx, (p.width - sw) / 2, (p.height - sh) / 2, sw, sh, x, y, w, h)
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

/**
 * What surrounds the video: background and shadow. Apart from a blurred frame
 * it never changes, so it is painted once, with a hole where the video goes, and
 * laid over it. That also rounds the corners of the video; clipping every frame
 * to a rounded shape looks the same and takes much longer.
 */
function surroundings(kit: SceneKit, f: SceneFrame, c: Rect, radius: number): Layer {
  const { style, uiScale: k } = f
  const { width: W, height: H } = f.out
  const blur = style.shadowBlurPx * k
  const offY = style.shadowOffsetYPx * k
  const moving = style.backdrop === 'blur'
  const key = [moving, W, H, c.x, c.y, c.w, c.h, radius, blur, offY, style.shadowAlpha, css(style.shadowColor), style.backdrop, style.wallpaper, f.backdropImage?.key, css(style.background)].join()
  return kit.backLayer(key, W, H, (s) => {
    if (!moving) fillBackground(s, W, H, f)
    if (style.shadowAlpha > 0) {
      if (blur > 0) s.filter = `blur(${blur}px)`
      s.fillStyle = css(style.shadowColor, style.shadowAlpha)
      roundRect(s, c.x, c.y + offY, c.w, c.h, radius)
      s.fill()
      s.filter = 'none'
    }
    if (moving) return // laid under the video, see drawScene
    s.globalCompositeOperation = 'destination-out'
    s.fillStyle = 'rgb(0, 0, 0)'
    roundRect(s, c.x, c.y, c.w, c.h, radius)
    s.fill()
    s.globalCompositeOperation = 'source-over'
  })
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

function drawWebcamShadow(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, x: number, y: number, w: number, h: number, radius: number): void {
  const { style, uiScale: k } = f
  const alpha = 0.64 * style.shadowAlpha
  if (alpha <= 0) return
  const sw = Math.max(SHADOW_STEP, Math.round(w / SHADOW_STEP) * SHADOW_STEP)
  const sh = Math.max(SHADOW_STEP, Math.round((sw * h) / w))
  const room = Math.ceil(36 * k)
  const round = style.webcamCircle ? Math.min(sw, sh) / 2 : radius
  const layer = kit.keptLayer(['webcam shadow', sw, sh, round, k, alpha].join(), sw + 2 * room, sh + 2 * room, (s) => {
    s.filter = `blur(${9 * k}px)`
    s.fillStyle = `rgba(0, 0, 0, ${alpha})`
    roundRect(s, room, room, sw, sh, round)
    s.fill()
    s.filter = 'none'
  })
  const rx = (room * w) / sw
  const ry = (room * h) / sh
  ctx.drawImage(layer.image, x - rx, y - ry + 6 * k, w + 2 * rx, h + 2 * ry)
}

function drawWebcam(ctx: Ctx2D, kit: SceneKit, f: SceneFrame, c: Rect): void {
  if (!f.webcam) return
  const { picture, rect } = f.webcam
  if (rect.w <= 0 || rect.h <= 0 || picture.width === 0 || picture.height === 0) return
  const { style, uiScale: k } = f
  const x = c.x + rect.x * c.w
  const y = c.y + rect.y * c.h
  const w = rect.w * c.w
  const h = rect.h * c.h
  const radius = style.webcamCircle ? Math.min(w, h) / 2 : style.webcamCornerRadiusPx * k
  drawWebcamShadow(ctx, kit, f, x, y, w, h, radius) // lifts it off the picture behind
  ctx.save()
  ctx.imageSmoothingEnabled = true
  // 'medium' first makes a row of smaller copies, which only pays when shrinking a lot
  ctx.imageSmoothingQuality = h / Math.min(picture.height, (picture.width * h) / w) < 0.5 ? 'medium' : 'low'
  if (style.webcamMirror) {
    ctx.translate(2 * x + w, 0)
    ctx.scale(-1, 1)
  }
  const image = picture.image?.()
  const fill = image ? ctx.createPattern(image, 'no-repeat') : null
  if (fill) {
    // same result as below without a clip, which costs more than all the rest
    const scale = Math.max(w / picture.width, h / picture.height)
    ctx.translate(x + (w - picture.width * scale) / 2, y + (h - picture.height * scale) / 2)
    ctx.scale(scale, scale)
    ctx.fillStyle = fill
    roundRect(ctx, (picture.width - w / scale) / 2, (picture.height - h / scale) / 2, w / scale, h / scale, radius / scale)
    ctx.fill()
  } else {
    roundRect(ctx, x, y, w, h, radius)
    ctx.clip()
    drawCover(ctx, picture, x, y, w, h)
  }
  ctx.restore()
  const b = style.webcamBorderPx * k
  if (b > 0) {
    ctx.strokeStyle = css(style.webcamBorderColor, style.webcamBorderAlpha)
    ctx.lineWidth = b
    roundRect(ctx, x + b / 2, y + b / 2, w - b, h - b, radius - b / 2)
    ctx.stroke()
  }
}

function drawCaption(ctx: Ctx2D, f: SceneFrame, c: Rect): void {
  const lines = (f.caption?.lines ?? []).filter((l) => l.text.length > 0)
  if (!f.caption || lines.length === 0) return
  const { style, uiScale: k } = f
  let size = style.captionFontPx * k
  const setFont = (): void => {
    ctx.font = `700 ${size}px "${CAPTION_FONT}", "Segoe UI", system-ui, sans-serif`
  }
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  setFont()
  let blockW = Math.max(...lines.map((l) => ctx.measureText(l.text).width))
  const room = c.w * 0.92 - size
  if (blockW > room && room > 0) {
    size *= room / blockW
    setFont()
    blockW = Math.max(...lines.map((l) => ctx.measureText(l.text).width))
  }
  const lineH = size * 1.24
  const padX = size * 0.5
  const padY = size * 0.32
  const w = blockW + 2 * padX
  const h = lines.length * lineH + 2 * padY
  const x = c.x + (c.w - w) / 2
  const y = c.y + c.h - style.captionBottomMarginPx * k - h
  ctx.fillStyle = css(style.captionBgColor, style.captionBgAlpha)
  roundRect(ctx, x, y, w, h, size * 0.42)
  ctx.fill()
  lines.forEach((line, i) => {
    const lx = c.x + (c.w - ctx.measureText(line.text).width) / 2
    const ly = y + padY + i * lineH + size * 0.97
    const active = f.caption?.activeWord?.line === i ? line.words[f.caption.activeWord.word] : undefined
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
  ctx.restore()
}

/** Draw one finished video frame. */
export function drawScene(ctx: Ctx2D, kit: SceneKit, f: SceneFrame): void {
  const { style, view, uiScale: k, picture } = f
  const c = contentRect(f.out, view.w / view.h, style.paddingPx * k)
  const radius = style.cornerRadiusPx * k
  const padded = c.w < f.out.width || c.h < f.out.height

  const around = padded || radius > 0 ? surroundings(kit, f, c, radius) : null
  // a blurred copy of the video changes all the time and has to be under it
  const under = around !== null && style.backdrop === 'blur'

  ctx.save()
  ctx.save()
  if (under) {
    drawBlurredFrame(ctx, kit, f)
    ctx.drawImage(around.image, 0, 0)
    roundRect(ctx, c.x, c.y, c.w, c.h, radius)
    ctx.clip()
  }
  const px = picture.width / f.screen.width
  const py = picture.height / f.screen.height
  ctx.imageSmoothingEnabled = true
  // 'medium' adds mipmaps, which only matter when shrinking a lot (preview)
  ctx.imageSmoothingQuality = c.w / (view.w * px) < 0.7 ? 'medium' : 'low'
  picture.draw(ctx, view.x * px, view.y * py, view.w * px, view.h * py, c.x, c.y, c.w, c.h)

  // the pointer belongs to the screen, so it is clipped with it
  const toX = (x: number): number => c.x + ((x - view.x) / view.w) * c.w
  const toY = (y: number): number => c.y + ((y - view.y) / view.h) * c.h
  // grow with the zoom, but less than the picture does
  const grow = Math.sqrt(Math.max(1, f.screen.height / view.h))
  drawClicks(ctx, f, toX, toY, k * grow)
  if (f.cursor?.visible) {
    drawCursor(ctx, f.cursor, toX(f.cursor.x), toY(f.cursor.y), style.cursorScalePx * k * grow, f.t)
  }
  ctx.restore()
  if (around && !under) ctx.drawImage(around.image, 0, 0)

  drawWebcam(ctx, kit, f, c)
  drawCaption(ctx, f, c)
  ctx.restore()
}
