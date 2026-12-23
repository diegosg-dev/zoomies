import type { ScreenSize } from '../recording/types'
import type { CameraPath, CameraState } from '../planner/zoomPlanner'
import { cameraAt, visibleRect } from '../planner/zoomPlanner'
import { portraitRect } from '../planner/verticalPlanner'
import type { CaptionOverlay } from '../captions/captions'
import { GLYPH_ADVANCE, GLYPH_H, GLYPH_LINE_H, glyphFor, textWidthGlyphs } from '../captions/font'
import type { CursorState } from './cursor'

export interface Rgb {
  r: number
  g: number
  b: number
}

export interface RenderStyle {
  background: Rgb
  /** 'blur' = darkened blurred copy of the frame behind the video; 'solid' = flat color */
  backdrop: 'blur' | 'solid'
  /** fraction of brightness removed from the blurred backdrop (0..1) */
  backdropDarken: number
  paddingPx: number
  cornerRadiusPx: number
  shadowColor: Rgb
  shadowAlpha: number
  shadowBlurPx: number
  shadowOffsetYPx: number
  /** rendered cursor height in screen pixels (the cursor is enlarged) */
  cursorScalePx: number
  clickColor: Rgb
  clickEffectSec: number
  /** caption cap height in screen pixels */
  captionFontPx: number
  captionColor: Rgb
  /** karaoke highlight color for the word being spoken */
  captionHighlightColor: Rgb
  captionBgColor: Rgb
  captionBgAlpha: number
  /** gap between the caption pill and the bottom edge of the content area, in screen pixels */
  captionBottomMarginPx: number
  /** webcam bubble corner radius in screen pixels */
  webcamCornerRadiusPx: number
  /** webcam bubble border width in screen pixels (0 = no border) */
  webcamBorderPx: number
  webcamBorderColor: Rgb
  webcamBorderAlpha: number
}

export interface SpringOpts {
  amplitude: number
  decay: number
  freq: number
}

export const defaultSpring = (): SpringOpts => ({ amplitude: 0.35, decay: 6, freq: 14 })

export interface RenderOptions {
  screen: ScreenSize
  out: ScreenSize
  style: RenderStyle
  spring: SpringOpts
  /** portrait view aspect (w/h) for vertical Shorts exports; omit for landscape */
  viewAspect?: number
}

export const defaultRenderStyle = (): RenderStyle => ({
  background: { r: 15, g: 17, b: 21 },
  backdrop: 'blur',
  backdropDarken: 0.55,
  paddingPx: 48,
  cornerRadiusPx: 24,
  shadowColor: { r: 0, g: 0, b: 0 },
  shadowAlpha: 0.4,
  shadowBlurPx: 24,
  shadowOffsetYPx: 12,
  cursorScalePx: 30,
  clickColor: { r: 255, g: 213, b: 79 },
  clickEffectSec: 0.45,
  captionFontPx: 30,
  captionColor: { r: 245, g: 245, b: 247 },
  captionHighlightColor: { r: 255, g: 213, b: 79 },
  captionBgColor: { r: 0, g: 0, b: 0 },
  captionBgAlpha: 0.66,
  captionBottomMarginPx: 44,
  webcamCornerRadiusPx: 16,
  webcamBorderPx: 2,
  webcamBorderColor: { r: 255, g: 255, b: 255 },
  webcamBorderAlpha: 0.35
})

/**
 * Zoom with a small damped-spring overshoot on top of the planned camera path.
 * Never below 1, so the visible rect can never leave the screen. Preview and
 * export both go through renderFrame, so they match.
 */
export function renderZoom(path: CameraPath, t: number, spring: SpringOpts): number {
  let z = cameraAt(path, t).zoom
  const kfs = path.keyframes
  for (let i = 1; i < kfs.length; i++) {
    const k = kfs[i]!
    const p = kfs[i - 1]!
    const dz = k.zoom - p.zoom
    const u = t - k.t
    if (dz === 0 || u <= 0) continue
    z += dz * spring.amplitude * Math.exp(-spring.decay * u) * Math.sin(spring.freq * u)
  }
  return Math.max(1, z)
}

export interface FrameInput {
  width: number
  height: number
  data: Uint8Array
}

export interface FrameOutput {
  width: number
  height: number
  data: Uint8ClampedArray
}

function sampleBilinear(input: FrameInput, x: number, y: number): [number, number, number] {
  const W = input.width
  const H = input.height
  const d = input.data
  const x0 = Math.max(0, Math.min(W - 1, Math.floor(x)))
  const y0 = Math.max(0, Math.min(H - 1, Math.floor(y)))
  const x1 = Math.min(W - 1, x0 + 1)
  const y1 = Math.min(H - 1, y0 + 1)
  const fx = Math.max(0, Math.min(1, x - x0))
  const fy = Math.max(0, Math.min(1, y - y0))
  const i00 = (y0 * W + x0) * 4
  const i10 = (y0 * W + x1) * 4
  const i01 = (y1 * W + x0) * 4
  const i11 = (y1 * W + x1) * 4
  const top0 = d[i00]! * (1 - fx) + d[i10]! * fx
  const top1 = d[i00 + 1]! * (1 - fx) + d[i10 + 1]! * fx
  const top2 = d[i00 + 2]! * (1 - fx) + d[i10 + 2]! * fx
  const bot0 = d[i01]! * (1 - fx) + d[i11]! * fx
  const bot1 = d[i01 + 1]! * (1 - fx) + d[i11 + 1]! * fx
  const bot2 = d[i01 + 2]! * (1 - fx) + d[i11 + 2]! * fx
  return [top0 * (1 - fy) + bot0 * fy, top1 * (1 - fy) + bot1 * fy, top2 * (1 - fy) + bot2 * fy]
}

/** Alpha of a rounded rectangle at pixel (px, py): 1 inside, 0 outside, soft 1px edge. */
export function roundedRectAlpha(
  px: number,
  py: number,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): number {
  const qx = Math.max(x, Math.min(px, x + w))
  const qy = Math.max(y, Math.min(py, y + h))
  const d = Math.hypot(px - qx, py - qy)
  if (d > 0) return d >= r ? 0 : 1 - d / r
  const cx = Math.max(x + r, Math.min(px, x + w - r))
  const cy = Math.max(y + r, Math.min(py, y + h - r))
  const dc = Math.hypot(px - cx, py - cy)
  return dc <= r ? 1 : 0
}

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return src
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const n = 2 * radius + 1
  for (let y = 0; y < h; y++) {
    let acc = 0
    for (let x = -radius; x <= radius; x++) acc += src[y * w + Math.max(0, Math.min(w - 1, x))]!
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n
      const xa = Math.max(0, x - radius)
      const xb = Math.min(w - 1, x + radius + 1)
      acc += src[y * w + xb]! - src[y * w + xa]!
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let y = -radius; y <= radius; y++) acc += tmp[Math.max(0, Math.min(h - 1, y)) * w + x]!
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n
      const ya = Math.max(0, y - radius)
      const yb = Math.min(h - 1, y + radius + 1)
      acc += tmp[yb * w + x]! - tmp[ya * w + x]!
    }
  }
  return out
}

function blurRgb(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const out = new Float32Array(src.length)
  for (let c = 0; c < 3; c++) {
    const channel = new Float32Array(w * h)
    for (let i = 0; i < w * h; i++) channel[i] = src[i * 3 + c]!
    const blurred = boxBlur(boxBlur(channel, w, h, radius), w, h, radius)
    for (let i = 0; i < w * h; i++) out[i * 3 + c] = blurred[i]!
  }
  return out
}

// classic arrow cursor outline, tip at (0,0), unit height
const ARROW: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, 0.75],
  [0.18, 0.58],
  [0.32, 0.9],
  [0.42, 0.85],
  [0.28, 0.53],
  [0.5, 0.53]
]

function pointInPolygon(px: number, py: number, poly: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!
    const [xj, yj] = poly[j]!
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function drawPolygon(
  out: FrameOutput,
  poly: ReadonlyArray<readonly [number, number]>,
  fill: Rgb,
  outline: Rgb | null,
  outlineScale: number,
  alpha = 1
): void {
  const W = out.width
  const H = out.height
  const data = out.data
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of poly) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  const x0 = Math.max(0, Math.floor(minX))
  const y0 = Math.max(0, Math.floor(minY))
  const x1 = Math.min(W - 1, Math.ceil(maxX))
  const y1 = Math.min(H - 1, Math.ceil(maxY))
  // outline scales around the polygon's first point (the cursor tip), not the origin
  const tipX = poly[0]![0]
  const tipY = poly[0]![1]
  const blend = (p: number, c: Rgb): void => {
    data[p] = data[p]! * (1 - alpha) + c.r * alpha
    data[p + 1] = data[p + 1]! * (1 - alpha) + c.g * alpha
    data[p + 2] = data[p + 2]! * (1 - alpha) + c.b * alpha
  }
  for (let oy = y0; oy <= y1; oy++) {
    for (let ox = x0; ox <= x1; ox++) {
      const p = (oy * W + ox) * 4
      if (
        outline &&
        pointInPolygon(ox, oy, poly.map(([x, y]) => [tipX + (x - tipX) * outlineScale, tipY + (y - tipY) * outlineScale]) as never)
      ) {
        blend(p, outline)
      }
      if (pointInPolygon(ox, oy, poly)) {
        blend(p, fill)
      }
    }
  }
}

/** Rounded-rect mask + blurred shadow are static per style — cache them across frames. */
const maskCache = new Map<string, { mask: Float32Array; blurred: Float32Array }>()

/**
 * Draw the caption overlay: a rounded translucent pill near the bottom of the
 * content area with the caption text, the currently-spoken word in the
 * highlight color (karaoke). Text comes from the shared 5x7 bitmap font so
 * preview and export draw identical glyphs at any resolution. Pure function
 * of (output frame, overlay, style, content geometry).
 */
export function drawCaption(
  out: FrameOutput,
  caption: CaptionOverlay,
  style: RenderStyle,
  scale: number,
  cx0: number,
  cy0: number,
  cw: number,
  ch: number
): void {
  const lines = caption.lines.filter((l) => l.text.length > 0)
  if (lines.length === 0) return
  const W = out.width
  const H = out.height
  const data = out.data
  const gs = Math.max(1, Math.round((style.captionFontPx * scale) / GLYPH_H))
  const lineH = GLYPH_LINE_H * gs
  const blockW = Math.max(...lines.map((l) => textWidthGlyphs(l.text))) * gs
  const blockH = (lines.length * GLYPH_LINE_H - (GLYPH_LINE_H - GLYPH_H)) * gs
  const padX = Math.max(2, Math.round(0.5 * style.captionFontPx * scale))
  const padY = Math.max(2, Math.round(0.32 * style.captionFontPx * scale))
  const pillW = blockW + 2 * padX
  const pillH = blockH + 2 * padY
  const radius = pillH / 2
  const centerX = cx0 + cw / 2
  const pillBottom = cy0 + ch - Math.round(style.captionBottomMarginPx * scale)
  const pillTop = pillBottom - pillH
  const pillLeft = Math.max(cx0, Math.min(centerX - pillW / 2, cx0 + cw - pillW))

  // translucent pill behind the text
  const bg = style.captionBgColor
  const x0 = Math.max(0, Math.floor(pillLeft))
  const y0 = Math.max(0, Math.floor(pillTop))
  const x1 = Math.min(W - 1, Math.ceil(pillLeft + pillW))
  const y1 = Math.min(H - 1, Math.ceil(pillTop + pillH))
  for (let oy = y0; oy <= y1; oy++) {
    for (let ox = x0; ox <= x1; ox++) {
      const a = roundedRectAlpha(ox + 0.5, oy + 0.5, pillLeft, pillTop, pillW, pillH, radius) * style.captionBgAlpha
      if (a <= 0.004) continue
      const p = (oy * W + ox) * 4
      data[p] = data[p]! * (1 - a) + bg.r * a
      data[p + 1] = data[p + 1]! * (1 - a) + bg.g * a
      data[p + 2] = data[p + 2]! * (1 - a) + bg.b * a
    }
  }

  // glyphs, line by line; the active word's columns get the highlight color
  const normal = style.captionColor
  const highlight = style.captionHighlightColor
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!
    const lineW = textWidthGlyphs(line.text) * gs
    const startX = Math.round(centerX - lineW / 2)
    const topY = Math.round(pillTop + padY + li * lineH)
    const active = caption.activeWord && caption.activeWord.line === li ? line.words[caption.activeWord.word] : undefined
    for (let ci = 0; ci < line.text.length; ci++) {
      const isActive = active !== undefined && ci >= active.colStart && ci < active.colEnd
      const color = isActive ? highlight : normal
      const glyph = glyphFor(line.text[ci]!)
      const gx = startX + ci * GLYPH_ADVANCE * gs
      for (let row = 0; row < GLYPH_H; row++) {
        const bits = glyph[row]!
        for (let col = 0; col < bits.length; col++) {
          if (bits[col] !== '#') continue
          const px0 = gx + col * gs
          const py0 = topY + row * gs
          for (let oy = Math.max(0, py0); oy < Math.min(H, py0 + gs); oy++) {
            for (let ox = Math.max(0, px0); ox < Math.min(W, px0 + gs); ox++) {
              const p = (oy * W + ox) * 4
              data[p] = color.r
              data[p + 1] = color.g
              data[p + 2] = color.b
            }
          }
        }
      }
    }
  }
}

/**
 * One webcam overlay to draw: the webcam frame plus its bubble rect in
 * CONTENT-FRACTION coordinates (0..1 of the content area), as produced by
 * planWebcamBubble/bubbleAt. Fractions keep preview, landscape and vertical
 * exports identical at any resolution.
 */
export interface WebcamOverlay {
  input: FrameInput
  rect: { x: number; y: number; w: number; h: number }
}

/**
 * Draw the webcam bubble: the webcam frame scaled into its rect with rounded
 * corners and a subtle light border, composited over the content area. The
 * rect is in content fractions, so the bubble keeps its planned size and
 * position regardless of camera zoom.
 */
export function drawWebcamBubble(
  out: FrameOutput,
  overlay: WebcamOverlay,
  style: RenderStyle,
  scale: number,
  cx0: number,
  cy0: number,
  cw: number,
  ch: number
): void {
  const { input, rect } = overlay
  if (rect.w <= 0 || rect.h <= 0 || input.width === 0 || input.height === 0) return
  const W = out.width
  const H = out.height
  const data = out.data
  const bx = cx0 + rect.x * cw
  const by = cy0 + rect.y * ch
  const bw = rect.w * cw
  const bh = rect.h * ch
  const radius = Math.min(style.webcamCornerRadiusPx * scale, Math.min(bw, bh) / 2)
  const border = style.webcamBorderPx * scale
  const bc = style.webcamBorderColor

  const x0 = Math.max(0, Math.floor(bx))
  const y0 = Math.max(0, Math.floor(by))
  const x1 = Math.min(W - 1, Math.ceil(bx + bw))
  const y1 = Math.min(H - 1, Math.ceil(by + bh))
  for (let oy = y0; oy <= y1; oy++) {
    for (let ox = x0; ox <= x1; ox++) {
      const a = roundedRectAlpha(ox + 0.5, oy + 0.5, bx, by, bw, bh, radius)
      if (a <= 0.004) continue
      const p = (oy * W + ox) * 4
      // border ring: inside the outer rounded rect but outside the inset one.
      // roundedRectAlpha bleeds partial alpha outside a rect's bbox, so the
      // inner test is gated on the inner bbox to keep the ring exactly
      // `border` px wide.
      let inner = 0
      if (border > 0) {
        const ix = ox + 0.5
        const iy = oy + 0.5
        if (ix >= bx + border && ix <= bx + bw - border && iy >= by + border && iy <= by + bh - border) {
          inner = roundedRectAlpha(ix, iy, bx + border, by + border, bw - 2 * border, bh - 2 * border, Math.max(0, radius - border))
        }
        if (inner < 1) {
          const ba = a * style.webcamBorderAlpha * (1 - inner)
          data[p] = data[p]! * (1 - ba) + bc.r * ba
          data[p + 1] = data[p + 1]! * (1 - ba) + bc.g * ba
          data[p + 2] = data[p + 2]! * (1 - ba) + bc.b * ba
          if (inner <= 0.004) continue
        }
      }
      // webcam pixels, bilinear from the (possibly downscaled) webcam frame
      const fx = ((ox + 0.5 - bx) / bw) * input.width - 0.5
      const fy = ((oy + 0.5 - by) / bh) * input.height - 0.5
      const [r, g, b] = sampleBilinear(input, fx, fy)
      const m = a * (border > 0 ? inner : 1)
      data[p] = data[p]! * (1 - m) + r * m
      data[p + 1] = data[p + 1]! * (1 - m) + g * m
      data[p + 2] = data[p + 2]! * (1 - m) + b * m
    }
  }
}

/**
 * Render one output frame: background, soft shadow under a rounded-corner
 * content area, the camera-cropped screen content, click ripples and the
 * enlarged smoothed cursor on top. Pure function of (input frame, camera
 * path, time, cursor) — the same renderer backs preview and export.
 */
export function renderFrame(
  input: FrameInput,
  path: CameraPath,
  t: number,
  cursor: CursorState,
  opts: RenderOptions,
  out: FrameOutput,
  caption?: CaptionOverlay | null,
  webcam?: WebcamOverlay | null
): void {
  const { screen, style, spring } = opts
  const W = out.width
  const H = out.height
  const data = out.data
  const zoom = renderZoom(path, t, spring)
  const cam: CameraState = { ...cameraAt(path, t), zoom }
  // portrait exports use a portrait-aspect visible rect (clamped on-screen);
  // landscape uses the classic full-width rect
  const vis = opts.viewAspect
    ? portraitRect(cam.cx, cam.cy, cam.zoom, screen, opts.viewAspect)
    : visibleRect(cam, screen)
  const scale = W / screen.width
  const cx0 = Math.round(style.paddingPx * scale)
  const cy0 = Math.round(style.paddingPx * scale)
  const cw = W - 2 * cx0
  const ch = H - 2 * cy0
  const radius = style.cornerRadiusPx * scale

  const bg = style.background
  if (style.backdrop === 'blur') {
    // Signature look: a small, blurred, darkened copy of the frame fills the
    // area around the video instead of a flat color.
    const sw = Math.max(1, Math.round(W / 8))
    const sh = Math.max(1, Math.round(H / 8))
    const small = new Float32Array(sw * sh * 3)
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const ix = Math.min(input.width - 1, Math.floor(((x + 0.5) / sw) * input.width))
        const iy = Math.min(input.height - 1, Math.floor(((y + 0.5) / sh) * input.height))
        const p = (iy * input.width + ix) * 4
        small[(y * sw + x) * 3] = input.data[p]!
        small[(y * sw + x) * 3 + 1] = input.data[p + 1]!
        small[(y * sw + x) * 3 + 2] = input.data[p + 2]!
      }
    }
    const blurred = blurRgb(small, sw, sh, 2)
    const keep = 1 - style.backdropDarken
    // per-column / per-row sample tables (same math as before, hoisted)
    const bcolX0 = new Int32Array(W)
    const bcolX1 = new Int32Array(W)
    const bcolTx = new Float64Array(W)
    for (let ox = 0; ox < W; ox++) {
      const fx = Math.max(0, Math.min(sw - 1, ((ox + 0.5) / W) * sw - 0.5))
      const x0 = Math.floor(fx)
      bcolX0[ox] = x0
      bcolX1[ox] = Math.min(sw - 1, x0 + 1)
      bcolTx[ox] = fx - x0
    }
    const browY0 = new Int32Array(H)
    const browY1 = new Int32Array(H)
    const browTy = new Float64Array(H)
    for (let oy = 0; oy < H; oy++) {
      const fy = Math.max(0, Math.min(sh - 1, ((oy + 0.5) / H) * sh - 0.5))
      const y0 = Math.floor(fy)
      browY0[oy] = y0
      browY1[oy] = Math.min(sh - 1, y0 + 1)
      browTy[oy] = fy - y0
    }
    for (let oy = 0; oy < H; oy++) {
      const y0 = browY0[oy]!
      const y1 = browY1[oy]!
      const ty = browTy[oy]!
      const rowBase0 = y0 * sw * 3
      const rowBase1 = y1 * sw * 3
      for (let ox = 0; ox < W; ox++) {
        const x0 = bcolX0[ox]!
        const x1 = bcolX1[ox]!
        const tx = bcolTx[ox]!
        const i00 = rowBase0 + x0 * 3
        const i10 = rowBase0 + x1 * 3
        const i01 = rowBase1 + x0 * 3
        const i11 = rowBase1 + x1 * 3
        const p = (oy * W + ox) * 4
        for (let c = 0; c < 3; c++) {
          const top = blurred[i00 + c]! * (1 - tx) + blurred[i10 + c]! * tx
          const bot = blurred[i01 + c]! * (1 - tx) + blurred[i11 + c]! * tx
          data[p + c] = (top * (1 - ty) + bot * ty) * keep
        }
        data[p + 3] = 255
      }
    }
  } else {
    for (let i = 0; i < W * H; i++) {
      data[i * 4] = bg.r
      data[i * 4 + 1] = bg.g
      data[i * 4 + 2] = bg.b
      data[i * 4 + 3] = 255
    }
  }

  // rounded-corner mask of the content area, blurred for the shadow (cached per style)
  const blurR = Math.round(style.shadowBlurPx * scale)
  const cacheKey = `${cw}x${ch}:${radius.toFixed(2)}:${blurR}`
  let cached = maskCache.get(cacheKey)
  if (!cached) {
    const mask = new Float32Array(cw * ch)
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        mask[y * cw + x] = roundedRectAlpha(x + 0.5, y + 0.5, 0, 0, cw, ch, radius)
      }
    }
    const blurred = boxBlur(boxBlur(mask, cw, ch, blurR), cw, ch, blurR)
    if (maskCache.size > 8) maskCache.clear()
    cached = { mask, blurred }
    maskCache.set(cacheKey, cached)
  }
  const { mask, blurred } = cached
  const sc = style.shadowColor
  const offY = Math.round(style.shadowOffsetYPx * scale)
  for (let oy = 0; oy < H; oy++) {
    for (let ox = 0; ox < W; ox++) {
      const mx = ox - cx0
      const my = oy - cy0 - offY
      if (mx < 0 || mx >= cw || my < 0 || my >= ch) continue
      const a = blurred[my * cw + mx]! * style.shadowAlpha
      if (a <= 0) continue
      const p = (oy * W + ox) * 4
      data[p] = data[p]! * (1 - a) + sc.r * a
      data[p + 1] = data[p + 1]! * (1 - a) + sc.g * a
      data[p + 2] = data[p + 2]! * (1 - a) + sc.b * a
    }
  }

  // screen content, camera-cropped, mapped into the content rect.
  // The input may be a downscaled copy of the screen frame (live preview);
  // screen coordinates are mapped into input pixels. Full-resolution input
  // (export) keeps scale 1, so export output is unchanged.
  //
  // Milestone 10: bilinear weights are hoisted into per-column / per-row
  // tables (same math, same operation order as sampleBilinear, so output is
  // bit-identical) — the per-pixel loop no longer floors/clamps or allocates.
  const inScaleX = input.width / screen.width
  const inScaleY = input.height / screen.height
  const iw = input.width
  const ih = input.height
  const id = input.data
  const colX0 = new Int32Array(cw)
  const colX1 = new Int32Array(cw)
  const colFx = new Float64Array(cw)
  for (let i = 0; i < cw; i++) {
    const ix = (vis.x + (i / cw) * vis.w) * inScaleX
    const x0 = Math.max(0, Math.min(iw - 1, Math.floor(ix)))
    colX0[i] = x0
    colX1[i] = Math.min(iw - 1, x0 + 1)
    colFx[i] = Math.max(0, Math.min(1, ix - x0))
  }
  const rowY0 = new Int32Array(ch)
  const rowY1 = new Int32Array(ch)
  const rowFy = new Float64Array(ch)
  for (let j = 0; j < ch; j++) {
    const iy = (vis.y + (j / ch) * vis.h) * inScaleY
    const y0 = Math.max(0, Math.min(ih - 1, Math.floor(iy)))
    rowY0[j] = y0
    rowY1[j] = Math.min(ih - 1, y0 + 1)
    rowFy[j] = Math.max(0, Math.min(1, iy - y0))
  }
  for (let oy = cy0; oy < cy0 + ch; oy++) {
    const j = oy - cy0
    const y0 = rowY0[j]!
    const y1 = rowY1[j]!
    const fy = rowFy[j]!
    const rowBase0 = y0 * iw * 4
    const rowBase1 = y1 * iw * 4
    for (let ox = cx0; ox < cx0 + cw; ox++) {
      const i = ox - cx0
      const m = mask[j * cw + i]!
      if (m <= 0) continue
      const x0 = colX0[i]!
      const x1 = colX1[i]!
      const fx = colFx[i]!
      const i00 = rowBase0 + x0 * 4
      const i10 = rowBase0 + x1 * 4
      const i01 = rowBase1 + x0 * 4
      const i11 = rowBase1 + x1 * 4
      const top0 = id[i00]! * (1 - fx) + id[i10]! * fx
      const top1 = id[i00 + 1]! * (1 - fx) + id[i10 + 1]! * fx
      const top2 = id[i00 + 2]! * (1 - fx) + id[i10 + 2]! * fx
      const bot0 = id[i01]! * (1 - fx) + id[i11]! * fx
      const bot1 = id[i01 + 1]! * (1 - fx) + id[i11 + 1]! * fx
      const bot2 = id[i01 + 2]! * (1 - fx) + id[i11 + 2]! * fx
      const r = top0 * (1 - fy) + bot0 * fy
      const g = top1 * (1 - fy) + bot1 * fy
      const b = top2 * (1 - fy) + bot2 * fy
      const p = (oy * W + ox) * 4
      data[p] = data[p]! * (1 - m) + r * m
      data[p + 1] = data[p + 1]! * (1 - m) + g * m
      data[p + 2] = data[p + 2]! * (1 - m) + b * m
    }
  }

  const mapX = (sx: number): number => cx0 + ((sx - vis.x) / vis.w) * cw
  const mapY = (sy: number): number => cy0 + ((sy - vis.y) / vis.h) * ch

  // click highlight: a soft radial glow that expands and fades
  for (const c of cursor.clicks) {
    const age = t - c.t
    if (age < 0 || age >= style.clickEffectSec) continue
    const frac = age / style.clickEffectSec
    const ease = 1 - (1 - frac) * (1 - frac)
    const r = (10 + 30 * ease) * scale
    const alpha0 = (1 - frac) * (1 - frac) * 0.5
    const ccx = mapX(c.x)
    const ccy = mapY(c.y)
    const box = Math.ceil(r)
    for (let oy = Math.max(0, Math.floor(ccy - box)); oy <= Math.min(H - 1, Math.ceil(ccy + box)); oy++) {
      for (let ox = Math.max(0, Math.floor(ccx - box)); ox <= Math.min(W - 1, Math.ceil(ccx + box)); ox++) {
        const d2 = (ox - ccx) * (ox - ccx) + (oy - ccy) * (oy - ccy)
        if (d2 > r * r) continue
        const a = alpha0 * Math.exp(-d2 / (r * r * 0.3))
        if (a < 0.004) continue
        const p = (oy * W + ox) * 4
        data[p] = data[p]! * (1 - a) + style.clickColor.r * a
        data[p + 1] = data[p + 1]! * (1 - a) + style.clickColor.g * a
        data[p + 2] = data[p + 2]! * (1 - a) + style.clickColor.b * a
      }
    }
  }

  // enlarged smoothed cursor on top, with a soft drop shadow
  if (cursor.visible) {
    const h = style.cursorScalePx * scale
    const ox = mapX(cursor.x)
    const oy = mapY(cursor.y)
    const shadow = ARROW.map(
      ([x, y]) => [ox + x * h * 1.22 + h * 0.06, oy + y * h * 1.22 + h * 0.1] as const
    )
    drawPolygon(out, shadow, { r: 0, g: 0, b: 0 }, null, 1, 0.22)
    const poly = ARROW.map(([x, y]) => [ox + x * h, oy + y * h] as const)
    drawPolygon(out, poly, { r: 255, g: 255, b: 255 }, { r: 20, g: 20, b: 20 }, 1.18)
  }

  // webcam bubble overlay (fixed in output space, planned independently of
  // the camera zoom), then burned-in captions on top of everything
  if (webcam) drawWebcamBubble(out, webcam, style, scale, cx0, cy0, cw, ch)
  if (caption) drawCaption(out, caption, style, scale, cx0, cy0, cw, ch)
}
