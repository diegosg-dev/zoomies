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
  /** Natural frequency of the follow spring, rad/s (higher = snappier). */
  followOmega: number
  /** The camera ignores the cursor while it stays within this fraction of the view from its center. */
  followDeadZone: number
  /** The planner knows the future: aim the follow this far ahead of the cursor. */
  followLookaheadSec: number
  /** While typing goes on (gaps up to this), a zoom stays on the field being typed into. */
  typingHoldSec: number
  /** Rate of the precomputed camera samples. */
  sampleHz: number
}

export const defaultPlannerOptions = (screen: ScreenSize, durationSec: number): PlannerOptions => ({
  screen,
  durationSec,
  maxZoom: 2,
  anticipationSec: 0.8,
  holdSec: 1.2,
  minZoomSec: 1.0,
  groupTimeSec: 1.0,
  // 220 px on a 1080p screen; the same physical distance on a 4K one
  groupRadiusPx: 220 * Math.max(1, screen.height / 1080),
  rampSec: 0.7,
  followOmega: 7,
  followDeadZone: 0.1,
  followLookaheadSec: 0.15,
  typingHoldSec: 1.6,
  sampleHz: 60
})

export interface ClickAction {
  t0: number
  t1: number
  x: number
  y: number
  clicks: number
  /** box around every click of the action */
  box: ClickBox
}

export interface ClickBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

const unionBox = (a: ClickBox, b: ClickBox): ClickBox => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1)
})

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
      last.box = unionBox(last.box, { x0: c.x, y0: c.y, x1: c.x, y1: c.y })
    } else {
      actions.push({ t0: c.t, t1: c.t, x: c.x, y: c.y, clicks: 1, box: { x0: c.x, y0: c.y, x1: c.x, y1: c.y } })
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
  /** the camera does not follow the pointer */
  still?: boolean
}

/** Below this a zoom no longer reads as one; follow the cursor instead of widening further. */
const MIN_FIT_ZOOM = 1.5
/** Clicks of one segment should fit inside this fraction of the view. */
const FIT_FRACTION = 0.7

/** Strongest zoom (up to maxZoom) that still shows every click of the segment. */
function fitZoom(box: ClickBox, opts: PlannerOptions): number {
  const zx = (opts.screen.width * FIT_FRACTION) / Math.max(1, box.x1 - box.x0)
  const zy = (opts.screen.height * FIT_FRACTION) / Math.max(1, box.y1 - box.y0)
  const fit = Math.min(zx, zy)
  return Math.min(opts.maxZoom, Math.max(MIN_FIT_ZOOM, fit))
}

/** Time the last keystroke of the typing burst that follows `from`, or `from` when nobody types. */
function typingUntil(from: number, typing: number[], gapSec: number): number {
  let until = from
  for (const t of typing) {
    if (t <= until) continue
    if (t - until > gapSec) break
    until = t
  }
  return until
}

/**
 * Turn actions into zoom segments: zoom in just before the action, hold (for
 * as long as the user keeps typing into what they clicked), and zoom out when
 * idle. Segments are never shorter than minZoomSec; overlapping segments merge
 * into one that is wide enough to show all of its clicks.
 */
export function planZoomSegments(
  actions: ClickAction[],
  opts: PlannerOptions,
  events: RecordedEvent[] = []
): ZoomSegment[] {
  const typing = events.filter((e) => e.type === 'typing').map((e) => e.t)
  const segments: Array<ZoomSegment & { box: ClickBox }> = []
  for (const a of actions) {
    const start = Math.max(0, a.t0 - opts.anticipationSec)
    // leave room for the zoom-out so the path always ends at full screen
    const maxEnd = Math.max(start + 0.05, opts.durationSec - opts.rampSec)
    const lastActivity = typingUntil(a.t1, typing, opts.typingHoldSec)
    let end = Math.min(lastActivity + opts.holdSec, maxEnd)
    if (end - start < opts.minZoomSec) end = Math.min(start + opts.minZoomSec, maxEnd)
    const prev = segments[segments.length - 1]
    if (prev && start <= prev.end + opts.rampSec) {
      prev.box = unionBox(prev.box, a.box)
      prev.end = Math.max(prev.end, end)
      prev.actionT1 = Math.max(prev.actionT1, a.t1)
      prev.clicks += a.clicks
      prev.zoom = fitZoom(prev.box, opts)
      // when everything fits, frame all clicks at once; otherwise start on the
      // first action and let the follow carry the camera to the next one
      const allFit =
        (prev.box.x1 - prev.box.x0) * prev.zoom <= opts.screen.width * FIT_FRACTION + 1 &&
        (prev.box.y1 - prev.box.y0) * prev.zoom <= opts.screen.height * FIT_FRACTION + 1
      if (allFit) {
        prev.x = (prev.box.x0 + prev.box.x1) / 2
        prev.y = (prev.box.y0 + prev.box.y1) / 2
      }
    } else {
      segments.push({
        start,
        end,
        x: a.x,
        y: a.y,
        zoom: fitZoom(a.box, opts),
        actionT0: a.t0,
        actionT1: a.t1,
        clicks: a.clicks,
        box: a.box
      })
    }
  }
  return segments.map(({ box: _box, ...s }) => s)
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
  /**
   * true when keyframes are dense samples of an already-smooth curve, to be
   * joined with straight lines. Easing between them would stop the camera at
   * every single sample.
   */
  sampled?: boolean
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

const SPRING_STIFFNESS = 8
const springRaw = (u: number): number => 1 - (1 + SPRING_STIFFNESS * u) * Math.exp(-SPRING_STIFFNESS * u)

/** Critically damped spring response, normalized to run 0..1: quick to leave, soft to land, no bounce. */
export function springEase(u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  return springRaw(u) / springRaw(1)
}

/** Move `v` just enough that `target` is no further than `dead` away. */
const chase = (v: number, target: number, dead: number): number =>
  target > v + dead ? target - dead : target < v - dead ? target + dead : v

/**
 * Build the camera path for a set of zoom segments: zoom in just before the
 * action, hold, follow the mouse gently, zoom out when idle. Pure function;
 * shared by the automatic planner and the project-edit pipeline so preview and
 * export always match.
 *
 * Inside a segment two things are simulated at a fixed rate and combined: a
 * spring that carries the camera center after the cursor (with a dead zone, so
 * small movements leave the picture still), and the spring ease between full
 * screen and the zoomed view. The follow keeps running through the zoom-out,
 * so nothing ever stops or changes direction abruptly.
 */
export function buildPathFromSegments(
  segments: ZoomSegment[],
  events: RecordedEvent[],
  opts: PlannerOptions
): CameraPath {
  const { screen, durationSec } = opts
  const W = screen.width
  const H = screen.height
  const dt = 1 / opts.sampleHz
  const home: CameraState = { cx: W / 2, cy: H / 2, zoom: 1 }
  const keyframes: CameraKeyframe[] = [{ t: 0, ...home }]
  const push = (t: number, s: CameraState): void => {
    const last = keyframes[keyframes.length - 1]!
    if (t - last.t < 1e-6) {
      if (keyframes.length > 1) Object.assign(last, s)
      return
    }
    keyframes.push({ t, ...s })
  }

  const positioned = events
    .filter((e): e is PositionedEvent => 'x' in e && 'y' in e)
    .sort((a, b) => a.t - b.t)

  for (const seg of segments) {
    const start = Math.max(0, seg.start)
    const out = Math.min(durationSec, seg.end + opts.rampSec)
    if (out - start < dt) continue
    // reach full zoom shortly before the action itself
    const rampIn = Math.min(opts.rampSec, Math.max(0.05, seg.actionT0 - start) * 0.9)
    const rampOut = Math.max(dt, out - seg.end)
    const target = clampCenter(seg.x, seg.y, seg.zoom, screen)
    const z = target.zoom
    const deadX = (W / z) * opts.followDeadZone
    const deadY = (H / z) * opts.followDeadZone

    let { cx, cy } = target
    let vx = 0
    let vy = 0
    let ei = 0
    push(start, home)
    const steps = Math.ceil((out - start) / dt - 1e-9)
    for (let i = 1; i <= steps; i++) {
      const t = Math.min(out, start + i * dt)
      // follow only once the action has begun: before that the cursor is still
      // travelling towards the spot the camera is already looking at
      if (t >= seg.actionT0 && !seg.still) {
        const ahead = Math.min(seg.end, t + opts.followLookaheadSec)
        while (ei + 1 < positioned.length && positioned[ei + 1]!.t <= ahead) ei++
        const p = positioned[ei]
        const seen = p && p.t <= ahead && p.t >= seg.actionT0
        const want = seen ? clampCenter(chase(cx, p.x, deadX), chase(cy, p.y, deadY), z, screen) : { cx, cy }
        const k = opts.followOmega
        vx += (k * k * (want.cx - cx) - 2 * k * vx) * dt
        vy += (k * k * (want.cy - cy) - 2 * k * vy) * dt
        const next = clampCenter(cx + vx * dt, cy + vy * dt, z, screen)
        cx = next.cx
        cy = next.cy
      }
      const w = t < seg.end ? springEase((t - start) / rampIn) : 1 - springEase((t - seg.end) / rampOut)
      if (w <= 0) {
        push(t, home)
        continue
      }
      if (w >= 1) {
        push(t, { cx, cy, zoom: z })
        continue
      }
      // blend the visible rectangles, not center and zoom separately: the
      // action then travels in a straight line and never drifts off screen
      const vw = W + (W / z - W) * w
      const x = (cx - W / z / 2) * w
      const y = (cy - H / z / 2) * w
      const zoom = W / vw
      push(t, clampCenter(x + vw / 2, y + H / zoom / 2, zoom, screen))
    }
  }

  push(durationSec, home)
  return { version: 1, screen, durationSec, keyframes: dropStillSamples(keyframes), sampled: true }
}

/** Remove samples that repeat both neighbours, so a still camera costs two keyframes. */
function dropStillSamples(kfs: CameraKeyframe[]): CameraKeyframe[] {
  const same = (a: CameraKeyframe, b: CameraKeyframe): boolean =>
    a.cx === b.cx && a.cy === b.cy && a.zoom === b.zoom
  return kfs.filter((k, i) => i === 0 || i === kfs.length - 1 || !(same(kfs[i - 1]!, k) && same(k, kfs[i + 1]!)))
}

/**
 * Pure function: events in, camera path out. The same function is used for
 * preview and export so they match.
 */
export function buildCameraPath(events: RecordedEvent[], opts: PlannerOptions): CameraPath {
  const actions = collectClickActions(events, opts)
  const segments = planZoomSegments(actions, opts, events)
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
  const s = path.sampled ? u : smootherstep(u)
  return {
    cx: a.cx + (b.cx - a.cx) * s,
    cy: a.cy + (b.cy - a.cy) * s,
    zoom: a.zoom + (b.zoom - a.zoom) * s
  }
}
