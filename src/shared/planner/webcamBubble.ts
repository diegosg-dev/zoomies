import { CORNERS, FACE_AT, type CameraMove, type Corner, type Rect, type ScreenSize } from '../recording/types'
import { smooth } from './smooth'
import { cameraAt, visibleRect, type CameraPath } from './zoomPlanner'
import { portraitRect } from './verticalPlanner'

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
 * is the corner farthest from that focus at shrunk size; when idle the target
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

  // per-sample focus in content fractions + zoomed flag
  const moves = opts.moves ?? []
  const focus: Array<{ fx: number; fy: number; zoomed: boolean; move: CameraMove | null }> = []
  let mi = 0
  let ai = 0
  for (let i = 0; i <= n; i++) {
    const t = Math.min(opts.durationSec, i * dt)
    const cam = cameraAt(path, t)
    const vis = opts.viewAspect
      ? portraitRect(cam.cx, cam.cy, cam.zoom, opts.screen, opts.viewAspect)
      : visibleRect(cam, opts.screen)
    while (ai < sortedActions.length && sortedActions[ai]!.end < t) ai++
    const action = ai < sortedActions.length && sortedActions[ai]!.start <= t ? sortedActions[ai]! : null
    const zoomed = cam.zoom > opts.zoomThreshold || action?.glass === true
    // the action point if there is one, else the camera center
    const px = action ? action.x : cam.cx
    const py = action ? action.y : cam.cy
    const fx = Math.min(1, Math.max(0, (px - vis.x) / vis.w))
    const fy = Math.min(1, Math.max(0, (py - vis.y) / vis.h))
    while (mi < moves.length && moves[mi]!.end <= t) mi++
    focus.push({ fx, fy, zoomed, move: mi < moves.length && moves[mi]!.start <= t ? moves[mi]! : null })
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
  const target: Rect[] = new Array(n + 1)
  let i = 0
  while (i <= n) {
    if (!focus[i]!.zoomed) {
      target[i] = focus[i]!.move ? chosen(focus[i]!.move, opts.homeCorner, false) : cornerRect(opts.homeCorner, home.w, home.h, margin)
      i++
      continue
    }
    let j = i
    let sx = 0
    let sy = 0
    while (j <= n && focus[j]!.zoomed) {
      sx += focus[j]!.fx
      sy += focus[j]!.fy
      j++
    }
    const mx = sx / (j - i)
    const my = sy / (j - i)
    let best: Corner = 'br'
    let bestD = -1
    for (const c of CORNERS) {
      const cc = cornerCenter(cornerRect(c, shrunk.w, shrunk.h, margin))
      const d = Math.hypot(cc.x - mx, cc.y - my)
      if (d > bestD) {
        bestD = d
        best = c
      }
    }
    const rect = cornerRect(best, shrunk.w, shrunk.h, margin)
    for (let k = i; k < j; k++) target[k] = focus[k]!.move ? chosen(focus[k]!.move, best, true) : rect
    i = j
  }

  const soft = (get: (r: Rect) => number): Float64Array =>
    smooth(Float64Array.from(target, get), Math.max(0.05, opts.transitionSec) * SMOOTH_SHARE * opts.sampleHz)
  const [xs, ys, ws, hs] = [soft((r) => r.x), soft((r) => r.y), soft((r) => r.w), soft((r) => r.h)]
  const keyframes = target.map((_, k): BubbleKeyframe => {
    // keep the bubble fully inside the content area
    const w = Math.min(ws[k]!, 1 - 2 * margin)
    const h = Math.min(hs[k]!, 1 - 2 * margin)
    return {
      t: Math.min(opts.durationSec, k * dt),
      x: Math.min(Math.max(xs[k]!, margin), 1 - margin - w),
      y: Math.min(Math.max(ys[k]!, margin), 1 - margin - h),
      w,
      h
    }
  })
  return { version: 1, durationSec: opts.durationSec, keyframes }
}

/** Sample the bubble path at time t (content-fraction rect). Continuous. */
export function bubbleAt(path: BubblePath, t: number): Rect {
  const kfs = path.keyframes
  const first = kfs[0]
  const last = kfs[kfs.length - 1]
  if (!first || !last) return { x: 0, y: 0, w: 0, h: 0 }
  if (t <= first.t) return { x: first.x, y: first.y, w: first.w, h: first.h }
  if (t >= last.t) return { x: last.x, y: last.y, w: last.w, h: last.h }
  let lo = 0
  let hi = kfs.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (kfs[mid]!.t <= t) lo = mid
    else hi = mid
  }
  const a = kfs[lo]!
  const b = kfs[hi]!
  const u = (t - a.t) / (b.t - a.t)
  // the samples are a smooth curve already; easing between them would stop the
  // bubble at every single one
  const s = u
  return {
    x: a.x + (b.x - a.x) * s,
    y: a.y + (b.y - a.y) * s,
    w: a.w + (b.w - a.w) * s,
    h: a.h + (b.h - a.h) * s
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
export function closenessAt(moves: CameraMove[], cuts: number[], t: number, moveSec: number): Closeness {
  const passed = (at: number): number =>
    (moveSec <= 0 || cuts.some((c) => Math.abs(c - at) < AT_CUT_SEC) ? (t >= at ? 1 : 0) : soft((t - at) / moveSec + 0.5))
  let extra = 0
  let [x, y] = [0, 0]
  for (const m of moves) {
    if ((m.closer ?? 1) <= 1 || t < m.start - moveSec || t > m.end + moveSec) continue
    const share = Math.max(0, passed(m.start) - passed(m.end)) * (m.closer! - 1)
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
