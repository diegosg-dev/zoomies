import { CORNERS, FACE_AT, type CameraMove, type Corner, type Rect, type ScreenSize } from '../recording/types'
import { smoothInPlace } from './smooth'
import type { CameraPath } from './zoomPlanner'

/**
 * Webcam bubble planner (milestone 8): the optional webcam plays as a small
 * rounded overlay on the exported video. While the camera is zoomed in on an
 * action, the bubble shrinks and moves to the corner FARTHEST from the action
 * so it never covers it; when idle it returns to its home corner at full size.
 *
 * Pure function like the zoom planner: camera path in, bubble path out.
 * Bubble rects are stored in CONTENT-FRACTION coordinates (0..1 relative to
 * the video content area), so the same path drives preview, landscape export
 * and vertical Shorts export at any resolution and they all match.
 */

export interface BubbleKeyframe {
  t: number
  /** content-fraction rect */
  x: number
  y: number
  w: number
  h: number
}

export interface BubblePath {
  version: 1
  durationSec: number
  keyframes: BubbleKeyframe[]
}

/**
 * One zoom action the bubble must stay clear of, in SCREEN coordinates (a
 * ZoomSegment from the planner/project edits). The bubble moves to the corner
 * farthest from where the action appears in the output while it is zoomed.
 */
export interface BubbleAction {
  start: number
  end: number
  x: number
  y: number
  /** shown in a magnifying glass, which needs the same room */
  glass?: boolean
}

export interface WebcamBubbleOptions {
  screen: ScreenSize
  durationSec: number
  /** portrait view aspect (w/h) for vertical exports; omit for landscape */
  viewAspect?: number
  /** content area aspect (w/h) of the output, for correct bubble pixel aspect */
  contentAspect: number
  /** webcam video aspect (w/h) */
  webcamAspect: number
  /** idle bubble width as a fraction of the content width */
  widthFrac: number
  /** margin from the content edges, as a fraction of the content width */
  marginFrac: number
  /** size multiplier while the camera is zoomed in */
  shrinkDuringZoom: number
  /** camera zoom above which the bubble shrinks and moves away */
  zoomThreshold: number
  /** smoothing time constant for moves/shrinks, seconds */
  transitionSec: number
  /** planning sample rate, Hz */
  sampleHz: number
  /** where the bubble rests while the camera is not zoomed in */
  homeCorner: Corner
  /** where it is somewhere else than in the rest of the video; same clock as the camera path, sorted */
  moves?: CameraMove[]
  /** how much text a place (content fractions) would cover from `start` to `end`, as a share of the place; same clock */
  covered?: (place: Rect, start: number, end: number) => number
  /** the size of the rest of the video, which `size` of a move takes the place of */
  normalSize?: number
}

/** Narrower than this (share of the content) it is on its way out, and not drawn any more. */
export const GONE_WIDTH = 0.03
const HIDDEN_WIDTH = 0.02

export const defaultWebcamBubbleOptions = (
  screen: ScreenSize,
  durationSec: number,
  contentAspect: number,
  webcamAspect = 4 / 3
): WebcamBubbleOptions => ({
  screen,
  durationSec,
  contentAspect,
  webcamAspect,
  widthFrac: 0.22,
  marginFrac: 0.03,
  shrinkDuringZoom: 0.62,
  zoomThreshold: 1.15,
  transitionSec: 0.35,
  sampleHz: 60,
  homeCorner: 'br'
})

/** corners this little apart, in shares of the picture, are equally far: rounding must not choose between them */
const AS_FAR = 0.06
/** and these cover as much text */
const AS_FREE = 0.03

/**
 * Where the camera goes while the picture is zoomed: where it covers no text, then as far from the action as possible,
 * and home if that is as good as any.
 */
function cornerFor(focus: { x: number; y: number }, size: { w: number; h: number }, start: number, end: number, opts: WebcamBubbleOptions): Corner {
  const all = [opts.homeCorner, ...CORNERS.filter((c) => c !== opts.homeCorner)].map((corner) => {
    const rect = cornerRect(corner, size.w, size.h, opts.marginFrac)
    const c = cornerCenter(rect)
    return { corner, far: Math.hypot(c.x - focus.x, c.y - focus.y), covers: opts.covered?.(rect, start, end) ?? 0 }
  })
  const least = Math.min(...all.map((c) => c.covers))
  const free = all.filter((c) => c.covers <= least + AS_FREE)
  const farthest = Math.max(...free.map((c) => c.far))
  return free.find((c) => c.far >= farthest - AS_FAR)!.corner
}

/** width of the averaging window (standard deviation) as a share of transitionSec */
const SMOOTH_SHARE = 0.8

/** Bubble rect (content fractions) for a corner at a given size. */
export function cornerRect(corner: Corner, w: number, h: number, margin: number): Rect {
  const x = corner === 'tl' || corner === 'bl' ? margin : 1 - margin - w
  const y = corner === 'tl' || corner === 'tr' ? margin : 1 - margin - h
  return { x, y, w, h }
}

export const cornerCenter = (r: Rect): { x: number; y: number } => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

/** Bubble size (content fractions) preserving the webcam's pixel aspect. */
export function bubbleSize(widthFrac: number, opts: Pick<WebcamBubbleOptions, 'contentAspect' | 'webcamAspect'>): { w: number; h: number } {
  const w = widthFrac
  // hPx/wPx = 1/webcamAspect and hFrac = hPx/contentHeight, wFrac = wPx/contentWidth
  const h = (w * opts.contentAspect) / opts.webcamAspect
  return { w, h }
}

/**
 * Plan the bubble path from a camera path and its zoom actions. Samples the
 * camera; while zoomed, the focus is the ACTION point mapped through the
 * visible rect (the camera center alone would always map to the output
 * center, which says nothing about where the action appears), and the target
 * is the corner that covers no text and is farthest from that focus, at shrunk size; when idle the target
 * is the home corner at full size. Consecutive zoomed samples share one
 * corner choice (from their mean focus) so it never flickers mid-zoom, then
 * x/y/w/h are averaged over past and future, so moves start and land softly
 * together with the camera. Rects are clamped fully inside the content area.
 */
export function planWebcamBubble(path: CameraPath, actions: BubbleAction[], opts: WebcamBubbleOptions): BubblePath {
  const dt = 1 / Math.max(1, opts.sampleHz)
  const n = Math.max(1, Math.round(opts.durationSec / dt))
  const home = bubbleSize(opts.widthFrac, opts)
  const shrunk = bubbleSize(opts.widthFrac * opts.shrinkDuringZoom, opts)
  const margin = opts.marginFrac
  const sortedActions = [...actions].sort((a, b) => a.start - b.start)

  // per-sample focus in content fractions + zoomed flag (flat typed arrays: zero per-sample object churn)
  const count = n + 1
  const fxs = new Float32Array(count)
  const fys = new Float32Array(count)
  const isZoomed = new Uint8Array(count)
  const moves = opts.moves ?? []
  const hasMoves = moves.length > 0
  const sampleMoves = hasMoves ? new Array<CameraMove | null>(count) : null
  const hasViewAspect = opts.viewAspect !== undefined
  const viewAspect = opts.viewAspect ?? 0
  const sw = opts.screen.width
  const sh = opts.screen.height
  const kfs = path.keyframes
  const kfsLen = kfs.length
  const sampled = path.sampled === true
  let kIdx = 0
  let mi = 0
  let ai = 0
  for (let i = 0; i <= n; i++) {
    const t = i * dt < opts.durationSec ? i * dt : opts.durationSec
    // Monotonic cursor into sorted camera keyframes: O(1) amortized vs O(log K) per sample
    let camCx: number
    let camCy: number
    let camZoom: number
    if (kfsLen === 0) {
      camCx = sw * 0.5
      camCy = sh * 0.5
      camZoom = 1
    } else if (t <= kfs[0]!.t) {
      camCx = kfs[0]!.cx; camCy = kfs[0]!.cy; camZoom = kfs[0]!.zoom
    } else if (t >= kfs[kfsLen - 1]!.t) {
      const last = kfs[kfsLen - 1]!
      camCx = last.cx; camCy = last.cy; camZoom = last.zoom
    } else {
      while (kIdx + 1 < kfsLen - 1 && kfs[kIdx + 1]!.t <= t) kIdx++
      const a = kfs[kIdx]!
      const b = kfs[kIdx + 1]!
      const u = (t - a.t) / (b.t - a.t)
      const s = sampled ? u : u * u * u * (u * (u * 6 - 15) + 10)
      camCx = a.cx + (b.cx - a.cx) * s
      camCy = a.cy + (b.cy - a.cy) * s
      camZoom = a.zoom + (b.zoom - a.zoom) * s
    }
    while (ai < sortedActions.length && sortedActions[ai]!.end < t) ai++
    const action = ai < sortedActions.length && sortedActions[ai]!.start <= t ? sortedActions[ai]! : null
    const zoomed = camZoom > opts.zoomThreshold || action?.glass === true
    isZoomed[i] = zoomed ? 1 : 0
    if (zoomed) {
      let visX: number
      let visY: number
      let visW: number
      let visH: number
      if (hasViewAspect) {
        const z = camZoom > 1 ? camZoom : 1
        visH = sh / z
        visW = visH * viewAspect
        const hw = visW * 0.5
        const hh = visH * 0.5
        const ccx = camCx < hw ? hw : camCx > sw - hw ? sw - hw : camCx
        const ccy = camCy < hh ? hh : camCy > sh - hh ? sh - hh : camCy
        visX = ccx - hw
        visY = ccy - hh
      } else {
        visW = sw / camZoom
        visH = sh / camZoom
        visX = camCx - visW * 0.5
        visY = camCy - visH * 0.5
      }
      // the action point if there is one, else the camera center
      const px = action ? action.x : camCx
      const py = action ? action.y : camCy
      const fx = (px - visX) / visW
      const fy = (py - visY) / visH
      fxs[i] = fx < 0 ? 0 : fx > 1 ? 1 : fx
      fys[i] = fy < 0 ? 0 : fy > 1 ? 1 : fy
    }
    if (sampleMoves) {
      while (mi < moves.length && moves[mi]!.end <= t) mi++
      sampleMoves[i] = mi < moves.length && moves[mi]!.start <= t ? moves[mi]! : null
    }
  }

  /** what was chosen for this moment counts more than what is planned */
  const chosen = (m: CameraMove | null, corner: Corner, zoomed: boolean): Rect => {
    const width = m?.hidden ? HIDDEN_WIDTH
      : m?.size !== undefined ? (opts.widthFrac * m.size) / (opts.normalSize ?? 1) : opts.widthFrac * (zoomed ? opts.shrinkDuringZoom : 1)
    const s = bubbleSize(width, opts)
    return cornerRect(m?.corner ?? corner, s.w, s.h, margin)
  }

  // zoomed intervals get one farthest-corner choice each (from the interval's
  // mean focus), so the corner never flickers mid-zoom
  const tx = new Float64Array(count)
  const ty = new Float64Array(count)
  const tw = new Float64Array(count)
  const th = new Float64Array(count)
  const homeRect = cornerRect(opts.homeCorner, home.w, home.h, margin)
  let i = 0
  while (i <= n) {
    if (isZoomed[i] === 0) {
      const m = sampleMoves ? sampleMoves[i] ?? null : null
      const r = m ? chosen(m, opts.homeCorner, false) : homeRect
      tx[i] = r.x; ty[i] = r.y; tw[i] = r.w; th[i] = r.h
      i++
      continue
    }
    let j = i
    let sx = 0
    let sy = 0
    while (j <= n && isZoomed[j] === 1) {
      sx += fxs[j]!
      sy += fys[j]!
      j++
    }
    const mx = sx / (j - i)
    const my = sy / (j - i)
    const best = cornerFor({ x: mx, y: my }, shrunk, i * dt, (j - 1) * dt, opts)
    const rect = cornerRect(best, shrunk.w, shrunk.h, margin)
    for (let k = i; k < j; k++) {
      const m = sampleMoves ? sampleMoves[k] ?? null : null
      const r = m ? chosen(m, best, true) : rect
      tx[k] = r.x; ty[k] = r.y; tw[k] = r.w; th[k] = r.h
    }
    i = j
  }

  const sigma = Math.max(0.05, opts.transitionSec) * SMOOTH_SHARE * opts.sampleHz
  const xs = smoothInPlace(tx, sigma)
  const ys = smoothInPlace(ty, sigma)
  const ws = smoothInPlace(tw, sigma)
  const hs = smoothInPlace(th, sigma)
  const maxDim = 1 - 2 * margin
  const keyframes: BubbleKeyframe[] = []
  for (let k = 0; k < count; k++) {
    // keep the bubble fully inside the content area
    const wk = ws[k]!
    const hk = hs[k]!
    const w = wk < maxDim ? wk : maxDim
    const h = hk < maxDim ? hk : maxDim
    const xk = xs[k]!
    const yk = ys[k]!
    const maxX = 1 - margin - w
    const maxY = 1 - margin - h
    const t = k * dt
    const tk = t < opts.durationSec ? t : opts.durationSec
    const x = xk < margin ? margin : xk > maxX ? maxX : xk
    const y = yk < margin ? margin : yk > maxY ? maxY : yk
    const len = keyframes.length
    if (len >= 2) {
      const a = keyframes[len - 2]!
      const b = keyframes[len - 1]!
      if (a.x === b.x && b.x === x && a.y === b.y && b.y === y && a.w === b.w && b.w === w && a.h === b.h && b.h === h) {
        b.t = tk
        continue
      }
    }
    keyframes.push({ t: tk, x, y, w, h })
  }
  return { version: 1, durationSec: opts.durationSec, keyframes }
}

const bubbleHints = new WeakMap<BubbleKeyframe[], number>()

/** Sample the bubble path at time t (content-fraction rect). Continuous. */
export function bubbleAt(path: BubblePath, t: number): Rect {
  const kfs = path.keyframes
  const len = kfs.length
  const first = kfs[0]
  const last = kfs[len - 1]
  if (!first || !last) return { x: 0, y: 0, w: 0, h: 0 }
  if (t <= first.t) return { x: first.x, y: first.y, w: first.w, h: first.h }
  if (t >= last.t) return { x: last.x, y: last.y, w: last.w, h: last.h }
  let lo: number
  const h = bubbleHints.get(kfs) ?? 0
  if (h >= 0 && h + 1 < len && kfs[h]!.t <= t && t < kfs[h + 1]!.t) {
    lo = h
  } else if (h >= 0 && h + 2 < len && kfs[h + 1]!.t <= t && t < kfs[h + 2]!.t) {
    lo = h + 1
    bubbleHints.set(kfs, lo)
  } else {
    lo = 0
    let hi = len - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (kfs[mid]!.t <= t) lo = mid
      else hi = mid
    }
    bubbleHints.set(kfs, lo)
  }
  const a = kfs[lo]!
  const b = kfs[lo + 1]!
  const u = (t - a.t) / (b.t - a.t)
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    w: a.w + (b.w - a.w) * u,
    h: a.h + (b.h - a.h) * u
  }
}

export interface Closeness {
  /** 1 = all of the camera's picture */
  closer: number
  aim: { x: number; y: number }
}

const soft = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** a change this near to a cut happens in the cut */
const AT_CUT_SEC = 0.06

/**
 * How close the camera's picture is at moment t of the finished video. It gets there within `moveSec`, halfway at the
 * beginning of the stretch. At a cut (`cuts`: when they are) it is there at once: that hides that the picture jumps.
 */
function nearCut(cuts: number[], at: number): boolean {
  for (let i = 0; i < cuts.length; i++) {
    if (Math.abs(cuts[i]! - at) < AT_CUT_SEC) return true
  }
  return false
}

export function closenessAt(moves: CameraMove[], cuts: number[], t: number, moveSec: number): Closeness {
  let extra = 0
  let x = 0
  let y = 0
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i]!
    const closer = m.closer
    if (closer === undefined || closer <= 1 || t < m.start - moveSec || t > m.end + moveSec) continue
    const pStart = moveSec <= 0 || (cuts.length > 0 && nearCut(cuts, m.start)) ? (t >= m.start ? 1 : 0) : soft((t - m.start) / moveSec + 0.5)
    const pEnd = moveSec <= 0 || (cuts.length > 0 && nearCut(cuts, m.end)) ? (t >= m.end ? 1 : 0) : soft((t - m.end) / moveSec + 0.5)
    const share = (pStart > pEnd ? pStart - pEnd : 0) * (closer - 1)
    if (share <= 0) continue
    const aim = m.aim ?? FACE_AT
    extra += share
    x += share * aim.x
    y += share * aim.y
  }
  return extra > 0 ? { closer: 1 + extra, aim: { x: x / extra, y: y / extra } } : { closer: 1, aim: FACE_AT }
}

/** The part of a picture (its pixels) that fills a place of w by h without being stretched. */
export function partFor(picture: { width: number; height: number }, w: number, h: number, near?: Closeness | null): Rect {
  const all = { w: Math.min(picture.width, (picture.height * w) / h), h: Math.min(picture.height, (picture.width * h) / w) }
  const closer = Math.max(1, near?.closer ?? 1)
  const [pw, ph] = [all.w / closer, all.h / closer]
  const aim = near?.aim ?? { x: 0.5, y: 0.5 }
  // where the aim is within what is seen; it stays at that place while the rest goes out of the picture
  const within = (part: number, whole: number, seen: number): number => Math.min(1, Math.max(0, (part * whole - (whole - seen) / 2) / seen))
  return {
    x: (picture.width - all.w) / 2 + (all.w - pw) * within(aim.x, picture.width, all.w),
    y: (picture.height - all.h) / 2 + (all.h - ph) * within(aim.y, picture.height, all.h), w: pw, h: ph
  }
}
