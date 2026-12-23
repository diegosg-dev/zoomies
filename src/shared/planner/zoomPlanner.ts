import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'

export interface PlannerOptions {
  screen: ScreenSize
  durationSec: number
  /** Peak zoom factor for an action. */
  maxZoom: number
  /** Zoom-in starts this long before the first click of an action. */
  anticipationSec: number
  /** Hold at full zoom this long after the last click of an action. */
  holdSec: number
  /** No zoom is ever shorter than this. */
  minZoomSec: number
  /** Clicks within this time window group into one action. */
  groupTimeSec: number
  /** Clicks within this distance of the running centroid group into one action. */
  groupRadiusPx: number
  /** Length of the zoom-in / zoom-out transition. */
  rampSec: number
  /** Exponential smoothing of the follow target (0..1, higher = snappier). */
  followEma: number
  /** Keyframes closer together than this are merged. */
  minKeyframeGapSec: number
}

export const defaultPlannerOptions = (screen: ScreenSize, durationSec: number): PlannerOptions => ({
  screen,
  durationSec,
  maxZoom: 2.5,
  anticipationSec: 0.45,
  holdSec: 0.7,
  minZoomSec: 1.0,
  groupTimeSec: 1.0,
  groupRadiusPx: 220,
  rampSec: 0.35,
  followEma: 0.4,
  minKeyframeGapSec: 1 / 30
})

export interface ClickAction {
  t0: number
  t1: number
  x: number
  y: number
  clicks: number
}

type ClickEvent = Extract<RecordedEvent, { type: 'click' }>

/** Group nearby clicks (in time and space) into single actions. */
export function collectClickActions(events: RecordedEvent[], opts: PlannerOptions): ClickAction[] {
  const clicks = events.filter((e): e is ClickEvent => e.type === 'click').sort((a, b) => a.t - b.t)
  const actions: ClickAction[] = []
  for (const c of clicks) {
    const last = actions[actions.length - 1]
    if (
      last &&
      c.t - last.t1 <= opts.groupTimeSec &&
      Math.hypot(c.x - last.x, c.y - last.y) <= opts.groupRadiusPx
    ) {
      const n = last.clicks
      last.x = (last.x * n + c.x) / (n + 1)
      last.y = (last.y * n + c.y) / (n + 1)
      last.t1 = c.t
      last.clicks = n + 1
    } else {
      actions.push({ t0: c.t, t1: c.t, x: c.x, y: c.y, clicks: 1 })
    }
  }
  return actions
}

export interface ZoomSegment {
  start: number
  end: number
  x: number
  y: number
  zoom: number
  actionT0: number
  actionT1: number
  clicks: number
}

/**
 * Turn actions into zoom segments: zoom in just before the action, hold, and
 * zoom out when idle. Segments never shorter than minZoomSec; overlapping
 * segments merge.
 */
export function planZoomSegments(actions: ClickAction[], opts: PlannerOptions): ZoomSegment[] {
  const segments: ZoomSegment[] = []
  for (const a of actions) {
    const start = Math.max(0, a.t0 - opts.anticipationSec)
    // leave room for the zoom-out so the path always ends at full screen
    const maxEnd = Math.max(start + 0.05, opts.durationSec - opts.rampSec)
    let end = Math.min(a.t1 + opts.holdSec, maxEnd)
    if (end - start < opts.minZoomSec) end = Math.min(start + opts.minZoomSec, maxEnd)
    const prev = segments[segments.length - 1]
    if (prev && start <= prev.end + opts.rampSec) {
      const n = prev.clicks + a.clicks
      prev.x = (prev.x * prev.clicks + a.x * a.clicks) / n
      prev.y = (prev.y * prev.clicks + a.y * a.clicks) / n
      prev.end = Math.max(prev.end, end)
      prev.actionT0 = Math.min(prev.actionT0, a.t0)
      prev.actionT1 = Math.max(prev.actionT1, a.t1)
      prev.clicks = n
    } else {
      segments.push({
        start,
        end,
        x: a.x,
        y: a.y,
        zoom: opts.maxZoom,
        actionT0: a.t0,
        actionT1: a.t1,
        clicks: a.clicks
      })
    }
  }
  return segments
}

export interface CameraKeyframe {
  t: number
  cx: number
  cy: number
  zoom: number
}

export interface CameraPath {
  version: 1
  screen: ScreenSize
  durationSec: number
  keyframes: CameraKeyframe[]
}

export interface CameraState {
  cx: number
  cy: number
  zoom: number
}

/** Clamp a center so the visible rectangle never leaves the screen. */
export function clampCenter(cx: number, cy: number, zoom: number, screen: ScreenSize): CameraState {
  const z = Math.max(1, zoom)
  const halfW = screen.width / (2 * z)
  const halfH = screen.height / (2 * z)
  return {
    cx: Math.min(Math.max(cx, halfW), screen.width - halfW),
    cy: Math.min(Math.max(cy, halfH), screen.height - halfH),
    zoom: z
  }
}

/** The on-screen rectangle the camera currently shows. */
export function visibleRect(cam: CameraState, screen: ScreenSize): Rect {
  const w = screen.width / cam.zoom
  const h = screen.height / cam.zoom
  return { x: cam.cx - w / 2, y: cam.cy - h / 2, w, h }
}

type PositionedEvent = Extract<RecordedEvent, { x: number; y: number }>

/**
 * Build the camera keyframes for a set of zoom segments: zoom in just before
 * the action, hold, follow the mouse gently, zoom out when idle. Pure
 * function; shared by the automatic planner and the project-edit pipeline so
 * preview and export always match.
 */
export function buildPathFromSegments(
  segments: ZoomSegment[],
  events: RecordedEvent[],
  opts: PlannerOptions
): CameraPath {
  const { screen } = opts
  const center0: CameraState = { cx: screen.width / 2, cy: screen.height / 2, zoom: 1 }
  const keyframes: CameraKeyframe[] = [{ t: 0, ...center0 }]
  const push = (k: CameraKeyframe): void => {
    const last = keyframes[keyframes.length - 1]
    if (last && k.t - last.t < opts.minKeyframeGapSec) return
    keyframes.push(k)
  }

  for (const seg of segments) {
    const s = Math.max(0, seg.start)
    push({ t: s, cx: center0.cx, cy: center0.cy, zoom: 1 })
    // reach full zoom shortly before the action itself
    const rampIn = Math.min(opts.rampSec, Math.max(0.05, seg.actionT0 - s) * 0.9)
    const target = clampCenter(seg.x, seg.y, seg.zoom, screen)
    push({ t: s + rampIn, cx: target.cx, cy: target.cy, zoom: seg.zoom })

    // follow the mouse gently while zoomed in
    const follow = events
      .filter((e): e is PositionedEvent => 'x' in e && 'y' in e)
      .filter((e) => e.t > s + rampIn && e.t <= seg.end)
      .sort((a, b) => a.t - b.t)
    let ema = { x: target.cx, y: target.cy }
    for (const e of follow) {
      ema = { x: ema.x + opts.followEma * (e.x - ema.x), y: ema.y + opts.followEma * (e.y - ema.y) }
      const c = clampCenter(ema.x, ema.y, seg.zoom, screen)
      push({ t: e.t, cx: c.cx, cy: c.cy, zoom: seg.zoom })
    }
    const endC = clampCenter(ema.x, ema.y, seg.zoom, screen)
    push({ t: seg.end, cx: endC.cx, cy: endC.cy, zoom: seg.zoom })
    // zoom out when idle
    const outT = Math.min(opts.durationSec, seg.end + opts.rampSec)
    push({ t: outT, cx: center0.cx, cy: center0.cy, zoom: 1 })
  }

  push({ t: opts.durationSec, cx: center0.cx, cy: center0.cy, zoom: 1 })
  return { version: 1, screen, durationSec: opts.durationSec, keyframes }
}

/**
 * Pure function: events in, camera path out. The same function is used for
 * preview and export so they match.
 */
export function buildCameraPath(events: RecordedEvent[], opts: PlannerOptions): CameraPath {
  const actions = collectClickActions(events, opts)
  const segments = planZoomSegments(actions, opts)
  return buildPathFromSegments(segments, events, opts)
}

const smootherstep = (u: number): number => u * u * u * (u * (u * 6 - 15) + 10)

/** Sample the camera path at time t. Continuous by construction. */
export function cameraAt(path: CameraPath, t: number): CameraState {
  const kfs = path.keyframes
  const first = kfs[0]
  const last = kfs[kfs.length - 1]
  const fallback: CameraState = { cx: path.screen.width / 2, cy: path.screen.height / 2, zoom: 1 }
  if (!first || !last) return fallback
  if (t <= first.t) return { cx: first.cx, cy: first.cy, zoom: first.zoom }
  if (t >= last.t) return { cx: last.cx, cy: last.cy, zoom: last.zoom }
  let lo = 0
  let hi = kfs.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    const km = kfs[mid]
    if (km && km.t <= t) lo = mid
    else hi = mid
  }
  const a = kfs[lo]
  const b = kfs[hi]
  if (!a || !b) return fallback
  const u = (t - a.t) / (b.t - a.t)
  const s = smootherstep(u)
  return {
    cx: a.cx + (b.cx - a.cx) * s,
    cy: a.cy + (b.cy - a.cy) * s,
    zoom: a.zoom + (b.zoom - a.zoom) * s
  }
}
