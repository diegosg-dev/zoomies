import { CORNERS, type Corner, type Rect, type ScreenSize } from '../recording/types'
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
}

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
  sampleHz: 30,
  homeCorner: 'br'
})

/** Bubble rect (content fractions) for a corner at a given size. */
function cornerRect(corner: Corner, w: number, h: number, margin: number): Rect {
  const x = corner === 'tl' || corner === 'bl' ? margin : 1 - margin - w
  const y = corner === 'tl' || corner === 'tr' ? margin : 1 - margin - h
  return { x, y, w, h }
}

const cornerCenter = (r: Rect): { x: number; y: number } => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

/** Bubble size (content fractions) preserving the webcam's pixel aspect. */
function bubbleSize(widthFrac: number, opts: WebcamBubbleOptions): { w: number; h: number } {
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
 * x/y/w/h are EMA-smoothed so moves glide instead of jumping. Rects are
 * clamped fully inside the content area.
 */
export function planWebcamBubble(path: CameraPath, actions: BubbleAction[], opts: WebcamBubbleOptions): BubblePath {
  const dt = 1 / Math.max(1, opts.sampleHz)
  const n = Math.max(1, Math.round(opts.durationSec / dt))
  const home = bubbleSize(opts.widthFrac, opts)
  const shrunk = bubbleSize(opts.widthFrac * opts.shrinkDuringZoom, opts)
  const margin = opts.marginFrac
  const sortedActions = [...actions].sort((a, b) => a.start - b.start)

  // per-sample focus in content fractions + zoomed flag
  const focus: Array<{ fx: number; fy: number; zoomed: boolean }> = []
  let ai = 0
  for (let i = 0; i <= n; i++) {
    const t = Math.min(opts.durationSec, i * dt)
    const cam = cameraAt(path, t)
    const vis = opts.viewAspect
      ? portraitRect(cam.cx, cam.cy, cam.zoom, opts.screen, opts.viewAspect)
      : visibleRect(cam, opts.screen)
    while (ai < sortedActions.length && sortedActions[ai]!.end < t) ai++
    const action = ai < sortedActions.length && sortedActions[ai]!.start <= t ? sortedActions[ai]! : null
    const zoomed = cam.zoom > opts.zoomThreshold
    // the action point if there is one, else the camera center
    const px = action ? action.x : cam.cx
    const py = action ? action.y : cam.cy
    const fx = Math.min(1, Math.max(0, (px - vis.x) / vis.w))
    const fy = Math.min(1, Math.max(0, (py - vis.y) / vis.h))
    focus.push({ fx, fy, zoomed })
  }

  // zoomed intervals get one farthest-corner choice each (from the interval's
  // mean focus), so the corner never flickers mid-zoom
  const target: Rect[] = new Array(n + 1)
  let i = 0
  while (i <= n) {
    if (!focus[i]!.zoomed) {
      target[i] = cornerRect(opts.homeCorner, home.w, home.h, margin)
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
    for (let k = i; k < j; k++) target[k] = rect
    i = j
  }

  // EMA-smooth the targets; alpha from the time constant
  const alpha = Math.min(1, dt / Math.max(0.05, opts.transitionSec))
  const keyframes: BubbleKeyframe[] = []
  let cur = { ...target[0]! }
  for (let k = 0; k <= n; k++) {
    const tg = target[k]!
    cur = {
      x: cur.x + alpha * (tg.x - cur.x),
      y: cur.y + alpha * (tg.y - cur.y),
      w: cur.w + alpha * (tg.w - cur.w),
      h: cur.h + alpha * (tg.h - cur.h)
    }
    // keep the bubble fully inside the content area
    const w = Math.min(cur.w, 1 - 2 * margin)
    const h = Math.min(cur.h, 1 - 2 * margin)
    keyframes.push({
      t: Math.min(opts.durationSec, k * dt),
      x: Math.min(Math.max(cur.x, margin), 1 - margin - w),
      y: Math.min(Math.max(cur.y, margin), 1 - margin - h),
      w,
      h
    })
  }
  return { version: 1, durationSec: opts.durationSec, keyframes }
}

const smootherstep = (u: number): number => u * u * u * (u * (u * 6 - 15) + 10)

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
  const s = smootherstep(u)
  return {
    x: a.x + (b.x - a.x) * s,
    y: a.y + (b.y - a.y) * s,
    w: a.w + (b.w - a.w) * s,
    h: a.h + (b.h - a.h) * s
  }
}
