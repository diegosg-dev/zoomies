import { NORMAL_STAY_SEC, type MotionSettings, type RecordedEvent, type Rect, type ScreenSize, type ZoomSpeed } from '../recording/types'
import { smooth } from './smooth'

export interface PlannerOptions {
  screen: ScreenSize
  durationSec: number
  /** Peak zoom factor for an action. */
  maxZoom: number
  /** Zoom-in starts this long before the first click of an action. */
  anticipationSec: number
  /** The camera is there this much earlier than it has to be. */
  leadSec: number
  /** The camera cuts to every place instead of moving. */
  instant: boolean
  /** Hold at full zoom this long after the last click of an action. */
  holdSec: number
  /** With nothing to do soon after, the camera stays this much longer before it leaves. */
  lingerSec: number
  /** With no more than this between two planned zooms the camera stays in, instead of going out and in again. */
  staySec: number
  /** No zoom is ever shorter than this. */
  minZoomSec: number
  /** Clicks within this time window group into one action. */
  groupTimeSec: number
  /** Clicks within this distance of the running centroid group into one action. */
  groupRadiusPx: number
  /** Actions whose zooms would have less than this between them share one zoom. */
  mergeSec: number
  /** Length of the zoom-in / zoom-out transition. */
  rampSec: number
  /** With no more than this between two zooms the camera goes straight from one to the other. */
  bridgeSec: number
  /** How softly the camera follows the cursor: time over which its way is averaged. */
  followSmoothSec: number
  /** The camera ignores the cursor while it stays within this fraction of the view from its center. */
  followDeadZone: number
  /** While typing goes on (gaps up to this), a zoom stays on the field being typed into. */
  typingHoldSec: number
  /** Rate of the precomputed camera samples. */
  sampleHz: number
}

export const defaultPlannerOptions = (screen: ScreenSize, durationSec: number): PlannerOptions => ({
  screen,
  durationSec,
  maxZoom: 2,
  anticipationSec: 1.15,
  leadSec: 0,
  instant: false,
  holdSec: 1.2,
  lingerSec: 1.3,
  staySec: 4,
  minZoomSec: 1.0,
  groupTimeSec: 1.0,
  // 220 px on a 1080p screen; the same physical distance on a 4K one
  groupRadiusPx: 220 * Math.max(1, screen.height / 1080),
  mergeSec: 0.35,
  rampSec: 1,
  bridgeSec: 1.5,
  followSmoothSec: 0.24,
  followDeadZone: 0.14,
  typingHoldSec: 1.6,
  sampleHz: 60
})

/** Length of a movement compared with the normal one. */
const PACE: Record<ZoomSpeed, number> = { calm: 1.5, normal: 1, quick: 0.6, instant: 0.3 }

/** The options for how the user wants the camera to move. */
export function withMotion(opts: PlannerOptions, motion: MotionSettings = {}): PlannerOptions {
  const pace = PACE[motion.speed ?? 'normal']
  const stay = motion.staySec ?? NORMAL_STAY_SEC
  const holdSec = Math.min(opts.holdSec, stay)
  return {
    ...opts,
    rampSec: opts.rampSec * pace,
    anticipationSec: opts.anticipationSec * pace,
    leadSec: motion.leadSec ?? 0,
    instant: motion.speed === 'instant',
    holdSec,
    lingerSec: stay - holdSec,
    // following the pointer changes less, or a slow camera would lose it
    followSmoothSec: opts.followSmoothSec * Math.sqrt(pace)
  }
}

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
  /** the camera cuts there and back */
  instant?: boolean
  /** a magnifying glass, see magnifier.ts; the camera ignores it */
  glass?: boolean
  /** planned and not changed by hand, so its end and strength may be matched to its neighbours */
  loose?: boolean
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

interface TimeSpan {
  start: number
  end: number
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
 *
 * Which clicks share a zoom does not depend on speed and timing: edits belong
 * to the first, second, ... zoom, and must not end up on another one when the
 * user picks a different speed.
 */
export function planZoomSegments(
  actions: ClickAction[],
  opts: PlannerOptions,
  events: RecordedEvent[] = []
): ZoomSegment[] {
  const typing = events.filter((e) => e.type === 'typing').map((e) => e.t)
  const normal = defaultPlannerOptions(opts.screen, opts.durationSec)
  const segments: Array<ZoomSegment & { box: ClickBox; busyUntil: number; apart: number }> = []
  for (const a of actions) {
    const lastActivity = typingUntil(a.t1, typing, opts.typingHoldSec)
    const span = (o: PlannerOptions): TimeSpan => {
      const start = Math.max(0, a.t0 - o.anticipationSec - o.leadSec)
      // leave room for the zoom-out so the path always ends at full screen
      const maxEnd = Math.max(start + 0.05, o.durationSec - o.rampSec)
      let end = Math.min(lastActivity + o.holdSec, maxEnd)
      if (end - start < o.minZoomSec) end = Math.min(start + o.minZoomSec, maxEnd)
      return { start, end }
    }
    const usual = span(normal)
    let { start, end } = span(opts)
    const prev = segments[segments.length - 1]
    if (prev && usual.start <= prev.apart + normal.mergeSec) {
      prev.box = unionBox(prev.box, a.box)
      prev.end = Math.max(prev.end, end)
      prev.apart = Math.max(prev.apart, usual.end)
      prev.busyUntil = Math.max(prev.busyUntil, lastActivity)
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
      if (prev && start < prev.end + opts.mergeSec) {
        // a slow or early camera leaves the zoom before it sooner, but not at once
        start = Math.max(start, prev.busyUntil + Math.min(opts.holdSec, 0.6) + opts.mergeSec)
        prev.end = Math.min(prev.end, start - opts.mergeSec)
      }
      end = Math.max(end, start + 0.05)
      segments.push({
        start,
        end,
        x: a.x,
        y: a.y,
        zoom: fitZoom(a.box, opts),
        actionT0: a.t0,
        actionT1: a.t1,
        clicks: a.clicks,
        box: a.box,
        busyUntil: lastActivity,
        apart: usual.end
      })
    }
  }
  const busy = events.filter((e) => e.type === 'typing' || e.type === 'scroll').map((e) => e.t)
  const calm = segments.map(({ box: _box, busyUntil, apart: _apart, ...s }, i): ZoomSegment => {
    // typing and scrolling go on with what was clicked
    const until = typingUntil(Math.max(busyUntil, s.end - opts.holdSec), busy, opts.typingHoldSec) + opts.holdSec + opts.lingerSec
    const next = segments[i + 1]
    const last = next ? next.start - opts.mergeSec : Math.max(s.start + 0.05, opts.durationSec - opts.rampSec)
    return { ...s, end: Math.max(s.end, Math.min(until, last)), loose: true }
  })
  return stayZoomed(calm, opts)
}

/**
 * Keep the camera calm: between planned zooms that follow each other closely it
 * stays zoomed in, all of them equally close. Going out and in again for every
 * click is what makes a video hard to watch.
 */
export function stayZoomed(segments: ZoomSegment[], opts: PlannerOptions): ZoomSegment[] {
  const out = segments.map((s) => ({ ...s }))
  for (let i = 0; i < out.length; ) {
    let last = i
    while (out[last]!.loose && out[last + 1]?.loose && out[last + 1]!.start - out[last]!.end <= opts.staySec) last++
    const zoom = Math.min(...out.slice(i, last + 1).map((s) => s.zoom))
    for (let k = i; k <= last; k++) {
      out[k]!.zoom = zoom
      if (k < last) out[k]!.end = Math.max(out[k]!.end, out[k + 1]!.start - opts.mergeSec)
    }
    i = last + 1
  }
  return out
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
  /**
   * moments at which the camera cuts to another place. There are two keyframes
   * at each of them, the place before and the place after.
   */
  cuts?: number[]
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
 * The movement of a zoom, 0..1: it starts gently, is fastest after a third of
 * the time and lands softly. Speed and acceleration are zero at both ends, so
 * the eye never notices a start or a stop.
 */
export function glide(u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  return u * u * u * (35 + u * (-105 + u * (126 + u * (-70 + u * 15))))
}

/** Move `v` just enough that `target` is no further than `dead` away. */
const chase = (v: number, target: number, dead: number): number =>
  target > v + dead ? target - dead : target < v - dead ? target + dead : v

/** Center and width of what the camera shows; the height follows from the width. */
interface Pose {
  x: number
  y: number
  w: number
}

/** The camera position of one zoom at sample k: on its action, then after the cursor. */
type Hold = (k: number) => Pose

/** Rounds what the last corrections cannot smooth: the edges of the screen. */
const FINISH_SEC = 0.05
/** Time to go straight from one zoom to the next, compared with zooming in; more for a long way. */
const TRAVEL_SHARE = 1.1
const TRAVEL_FAR_SHARE = 0.5

/**
 * The way from one position to another. The size changes by equal factors, which
 * the eye sees as an even speed, and the picture moves in a straight line to
 * where it is going. It stays equally close on the way: widening in between
 * looks like zooming out and in again.
 */
function between(a: Pose, b: Pose, e: number): Pose {
  const w = a.w * Math.pow(b.w / a.w, e)
  const q = Math.abs(a.w - b.w) < a.w * 1e-3 ? e : (a.w - w) / (a.w - b.w)
  return { x: a.x + (b.x - a.x) * q, y: a.y + (b.y - a.y) * q, w }
}

/** The camera while zoomed in: still, until the cursor leaves the middle of the picture. */
function holdOf(seg: ZoomSegment, cursor: PositionedEvent[], opts: PlannerOptions): Hold {
  const { screen, sampleHz } = opts
  const target = clampCenter(seg.x, seg.y, seg.zoom, screen)
  const w = screen.width / target.zoom
  const first = Math.ceil(seg.actionT0 * sampleHz)
  const last = Math.floor(seg.end * sampleHz)
  // the average reaches this far to both sides
  const reach = Math.ceil(opts.followSmoothSec * sampleHz * 3)
  if (seg.still || last <= first) return () => ({ x: target.cx, y: target.cy, w })
  const n = last - first + 1 + 2 * reach
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  let { cx, cy } = target
  let lo = 0
  let hi = cursor.length // first event after the action began
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cursor[mid]!.t < seg.actionT0) lo = mid + 1
    else hi = mid
  }
  let i = lo - 1
  for (let k = 0; k < n; k++) {
    const t = Math.min(seg.end, (first - reach + k) / sampleHz)
    while (i + 1 < cursor.length && cursor[i + 1]!.t <= t) i++
    if (i >= lo) {
      const p = cursor[i]!
      const next = clampCenter(
        chase(cx, p.x, w * opts.followDeadZone), chase(cy, p.y, (w * screen.height / screen.width) * opts.followDeadZone), target.zoom, screen)
      cx = next.cx
      cy = next.cy
    }
    xs[k] = cx
    ys[k] = cy
  }
  const sx = smooth(xs, opts.followSmoothSec * sampleHz)
  const sy = smooth(ys, opts.followSmoothSec * sampleHz)
  return (k) => {
    const at = Math.max(0, Math.min(n - 1, k - first + reach))
    return { x: sx[at]!, y: sy[at]!, w }
  }
}

/**
 * Build the camera path for a set of zoom segments: zoom in just before the
 * action, hold, follow the mouse gently, zoom out when idle, or go straight on
 * when the next zoom is near. Pure function; shared by the automatic planner
 * and the project-edit pipeline so preview and export always match.
 *
 * The whole way is known in advance, so nothing here reacts: the position while
 * zoomed is averaged over past and future, and the ways between positions are
 * blended over it while it keeps moving. The camera therefore never stops or
 * changes direction abruptly, and never lags behind.
 */
export function buildPathFromSegments(
  segments: ZoomSegment[],
  events: RecordedEvent[],
  opts: PlannerOptions
): CameraPath {
  const { screen, durationSec, sampleHz } = opts
  const W = screen.width
  const H = screen.height
  const home: Pose = { x: W / 2, y: H / 2, w: W }
  const atHome: Hold = () => home
  const cursor = events
    .filter((e): e is PositionedEvent => 'x' in e && 'y' in e)
    .sort((a, b) => a.t - b.t)

  // ---------- when the camera goes from where to where ----------
  const moves: Array<{ from: number; to: number; a: Hold; b: Hold }> = []
  const cuts: number[] = []
  const TRAVEL_SEC = TRAVEL_SHARE * opts.rampSec
  const TRAVEL_FAR_SEC = TRAVEL_FAR_SHARE * opts.rampSec
  /** a cut happens exactly at a sample */
  const cut = (at: number, a: Hold, b: Hold): number => {
    const t = Math.min(durationSec, Math.max(1, Math.ceil(at * sampleHz - 1e-6)) / sampleHz)
    moves.push({ from: t, to: t, a, b })
    cuts.push(t)
    return t
  }
  const cutsTo = (seg: ZoomSegment): boolean => opts.instant || seg.instant === true
  let prev: { seg: ZoomSegment; hold: Hold; arrived: number } | null = null
  const leave = (p: NonNullable<typeof prev>): void => {
    const from = Math.max(p.arrived, p.seg.end)
    if (cutsTo(p.seg)) return void cut(from, p.hold, atHome)
    moves.push({ from, to: Math.max(from + 1 / sampleHz, Math.min(durationSec, from + opts.rampSec)), a: p.hold, b: atHome })
  }
  for (const seg of segments) {
    const start = Math.max(0, seg.start)
    if (start >= durationSec) continue
    const hold = holdOf(seg, cursor, opts)
    if (cutsTo(seg)) {
      const near: boolean = prev !== null && start - prev.seg.end <= opts.bridgeSec
      if (prev && !near) leave(prev)
      const at = Math.max(start, moves[moves.length - 1]?.to ?? 0)
      prev = { seg, hold, arrived: cut(at, prev && near ? prev.hold : atHome, hold) }
      continue
    }
    // reach full zoom shortly before the action itself
    let arrived = start + Math.min(opts.rampSec, Math.max(0.05, seg.actionT0 - start) * 0.9)
    if (prev && start - prev.seg.end <= opts.bridgeSec) {
      const travel = TRAVEL_SEC + TRAVEL_FAR_SEC * Math.min(1, Math.hypot(seg.x - prev.seg.x, seg.y - prev.seg.y) / W)
      // not before the last action has been seen, unless there is no time for that
      const seen = Math.min(prev.seg.actionT1 + 0.2, arrived - 0.5)
      // nor before the end of that zoom, if the way is not too short then
      const from = Math.max(prev.arrived, seen, arrived - travel, Math.min(prev.seg.end + 3 * FINISH_SEC, arrived - TRAVEL_SEC))
      arrived = Math.max(arrived, from + 0.3)
      moves.push({ from, to: arrived, a: prev.hold, b: hold })
    } else {
      if (prev) leave(prev)
      const from = Math.max(start, moves[moves.length - 1]?.to ?? 0) // very short videos leave no room
      arrived = Math.max(arrived, from + (from > start ? 0.3 : 0))
      moves.push({ from, to: arrived, a: atHome, b: hold })
    }
    prev = { seg, hold, arrived }
  }
  if (prev) leave(prev)

  // ---------- where it is at every moment ----------
  const n = Math.max(1, Math.ceil(durationSec * sampleHz - 1e-9)) + 1
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const ws = new Float64Array(n)
  let m = 0
  for (let k = 0; k < n; k++) {
    const t = Math.min(durationSec, k / sampleHz)
    while (m < moves.length && moves[m]!.to <= t) m++
    const move = moves[m]
    let p: Pose
    if (move && t > move.from) p = between(move.a(k), move.b(k), glide((t - move.from) / (move.to - move.from)))
    else p = move ? move.a(k) : home
    const c = clampCenter(p.x, p.y, W / p.w, screen)
    xs[k] = c.cx
    ys[k] = c.cy
    ws[k] = W / c.zoom
  }
  // averages of positions that lie on the screen lie on it as well
  const round = (v: number): number => Math.round(v * 1e6) / 1e6
  const keyframes: CameraKeyframe[] = []
  // nothing is averaged across a cut, or it would become a very fast movement
  const inside = [...new Set(cuts)].filter((t) => t < durationSec).sort((a, b) => a - b)
  const bounds = [0, ...inside.map((t) => Math.round(t * sampleHz)), n]
  for (let s = 0; s + 1 < bounds.length; s++) {
    const first = bounds[s]!
    const end = bounds[s + 1]!
    const soft = [xs, ys, ws].map((v) => smooth(v.subarray(first, end), FINISH_SEC * sampleHz))
    const at = (k: number): CameraState => clampCenter(round(soft[0]![k]!), round(soft[1]![k]!), W / round(soft[2]![k]!), screen)
    for (let k = first; k < end; k++) keyframes.push({ t: Math.min(durationSec, k / sampleHz), ...at(k - first) })
    if (end < n) keyframes.push({ t: end / sampleHz, ...at(end - first - 1) }) // still there until the cut
  }
  for (const end of [keyframes[0]!, keyframes[keyframes.length - 1]!]) Object.assign(end, { cx: W / 2, cy: H / 2, zoom: 1 })
  return { version: 1, screen, durationSec, keyframes: dropStillSamples(keyframes), sampled: true, ...(inside.length > 0 ? { cuts: inside } : {}) }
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
