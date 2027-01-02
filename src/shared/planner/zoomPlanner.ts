import { NORMAL_STAY_SEC, type MotionSettings, type RecordedEvent, type Rect, type ScreenSize, type ZoomSpeed } from '../recording/types'
import { fitting, showAll, shows, surroundings, zoomFor, type Surroundings } from './frames'
import { smoothInPlace } from './smooth'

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
  /** The camera stands still while the cursor stays within this fraction of the view from its center. */
  followFree: number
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
  followSmoothSec: 0.45,
  followFree: 0.3,
  typingHoldSec: 1.6,
  sampleHz: 60
})

/** Length of a movement compared with the normal one. */
export const PACE: Record<ZoomSpeed, number> = { calm: 1.5, normal: 1, quick: 0.6, instant: 0.3 }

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
export const MIN_FIT_ZOOM = 1.5
/** Clicks of one segment should fit inside this fraction of the view. */
const FIT_FRACTION = 0.7

/** Strongest zoom (up to maxZoom) that still shows every click of the segment. */
function fitZoom(box: ClickBox, opts: PlannerOptions): number {
  const zx = (opts.screen.width * FIT_FRACTION) / Math.max(1, box.x1 - box.x0)
  const zy = (opts.screen.height * FIT_FRACTION) / Math.max(1, box.y1 - box.y0)
  const fit = Math.min(zx, zy)
  return Math.min(opts.maxZoom, Math.max(MIN_FIT_ZOOM, fit))
}

/** Look at all of the window or field that was clicked, if it can be shown at once. */
function framed(a: ClickAction, zoom: number, areas: Rect[], { screen }: PlannerOptions): { x: number; y: number; zoom: number } {
  const whole = zoomFor(areas, screen, MIN_FIT_ZOOM)
  if (whole === null) return { x: a.x, y: a.y, zoom }
  const z = Math.min(zoom, whole)
  const [w, h] = [screen.width / z, screen.height / z]
  const area = fitting(areas, w, h)
  return { ...(area ? showAll(a, area, w, h) : { x: a.x, y: a.y }), zoom: z }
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
  const around = surroundings(events)
  const segments: Array<ZoomSegment & { box: ClickBox; busyUntil: number; apart: number; widest: number }> = []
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
    const frame = framed(a, fitZoom(a.box, opts), around(a.t0, a), opts)
    if (prev && usual.start <= prev.apart + normal.mergeSec) {
      prev.box = unionBox(prev.box, a.box)
      prev.end = Math.max(prev.end, end)
      prev.apart = Math.max(prev.apart, usual.end)
      prev.busyUntil = Math.max(prev.busyUntil, lastActivity)
      prev.actionT1 = Math.max(prev.actionT1, a.t1)
      prev.clicks += a.clicks
      prev.widest = Math.min(prev.widest, frame.zoom)
      prev.zoom = Math.min(fitZoom(prev.box, opts), prev.widest)
      // when everything fits, frame all clicks at once; otherwise start on the
      // first action and let the follow carry the camera to the next one
      const allFit =
        (prev.box.x1 - prev.box.x0) * prev.zoom <= opts.screen.width * FIT_FRACTION + 1 &&
        (prev.box.y1 - prev.box.y0) * prev.zoom <= opts.screen.height * FIT_FRACTION + 1
      if (allFit) {
        const middle = { x: (prev.box.x0 + prev.box.x1) / 2, y: (prev.box.y0 + prev.box.y1) / 2 }
        const [w, h] = [opts.screen.width / prev.zoom, opts.screen.height / prev.zoom]
        const area = fitting(around(a.t0, a), w, h)
        Object.assign(prev, area ? showAll(middle, area, w, h) : middle)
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
        ...frame,
        widest: frame.zoom,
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
  const calm = segments.map(({ box: _box, busyUntil, apart: _apart, widest: _widest, ...s }, i): ZoomSegment => {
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

/** After following, the pointer is this far from the middle, in shares of the view: nearly centered, on the side it came from. */
export const FOLLOW_REST = 0.08
/** A pointer that comes back sooner than this was only passing by. */
const PASSING_SEC = 0.45
/** The pointer has set off when it is this far away from where it was, in shares of the view. */
const SET_OFF = 0.15
/** The camera sets off for a click this long before it, to be there in time. */
const CLICK_AHEAD_SEC = 0.6
/** A click is never further from the middle than this, in shares of the view. */
const CLICK_ROOM = 0.35
const CLICK_PULL_SEC = 0.4

/** The new middle for a pointer that has left the free part of the picture. */
export const recenter = (middle: number, pointer: number, size: number): number =>
  pointer - Math.sign(pointer - middle) * Math.min(Math.abs(pointer - middle), FOLLOW_REST * size)

/** Center and width of what the camera shows; the height follows from the width. */
interface Pose {
  x: number
  y: number
  w: number
}

/** The camera position of one zoom at sample k: writes into `out` to avoid per-sample allocations. */
type Hold = (k: number, out: Pose) => void

/** Rounds what the last corrections cannot smooth: the edges of the screen. */
const FINISH_SEC = 0.05
/** Time to go straight from one zoom to the next, compared with zooming in; more for a long way. */
const TRAVEL_SHARE = 1.2
const TRAVEL_FAR_SHARE = 1

function betweenInto(a: Pose, b: Pose, e: number, out: Pose): void {
  const w = a.w * Math.pow(b.w / a.w, e)
  const q = Math.abs(a.w - b.w) < a.w * 1e-3 ? e : (a.w - w) / (a.w - b.w)
  out.x = a.x + (b.x - a.x) * q
  out.y = a.y + (b.y - a.y) * q
  out.w = w
}

/**
 * The camera while zoomed in. It stands still while the pointer works in the
 * free part of the picture. When the pointer leaves that part and stays away,
 * the camera goes there once, in one soft movement, and stands still again.
 * Trailing after every movement is what makes a picture restless.
 *
 * A place chosen by the user is where they want to look, so the pointer has to
 * set off from where it was before the camera goes after it.
 */
function holdOf(seg: ZoomSegment, cursor: PositionedEvent[], around: Surroundings, opts: PlannerOptions): Hold {
  const { screen, sampleHz } = opts
  const target = clampCenter(seg.x, seg.y, seg.zoom, screen)
  const w = screen.width / target.zoom
  const h = screen.height / target.zoom
  const first = Math.ceil(seg.actionT0 * sampleHz)
  const last = Math.floor(seg.end * sampleHz)
  // the average reaches this far to both sides
  const reach = Math.ceil(opts.followSmoothSec * sampleHz * 3)
  if (seg.still || last <= first) return (_k, out) => { out.x = target.cx; out.y = target.cy; out.w = w }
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
  /** the window or field the pointer is in then, if all of it can be shown */
  const areaAt = (p: PositionedEvent): Rect | null => fitting(around(p.t, p), w, h)
  const outside = (p: PositionedEvent): boolean => {
    if (Math.abs(p.x - cx) <= w * opts.followFree && Math.abs(p.y - cy) <= h * opts.followFree) return false
    const area = areaAt(p)
    return !area || !shows({ x: cx, y: cy }, area, w, h)
  }
  let setOff = seg.loose === true ? -Infinity : Infinity
  if (!seg.loose) {
    const since = seg.clicks > 0 ? seg.actionT0 : seg.start
    let fLo = 0
    let fHi = cursor.length
    while (fLo < fHi) {
      const mid = (fLo + fHi) >> 1
      if (cursor[mid]!.t <= since) fLo = mid + 1
      else fHi = mid
    }
    const from = fLo < cursor.length ? (fLo > 0 ? fLo - 1 : 0) : -1
    for (let j = from; j >= 0 && j < cursor.length && cursor[j]!.t <= seg.end; j++) {
      if (Math.hypot(cursor[j]!.x - cursor[from]!.x, cursor[j]!.y - cursor[from]!.y) < w * SET_OFF) continue
      setOff = cursor[j]!.t
      break
    }
  }
  const goTo = (p: PositionedEvent): void => {
    const area = areaAt(p)
    const to = { x: recenter(cx, p.x, w), y: recenter(cy, p.y, h) }
    const { x, y } = area ? showAll(to, area, w, h) : to
    const next = clampCenter(x, y, target.zoom, screen)
    cx = next.cx
    cy = next.cy
  }
  let ahead = lo
  let expected = -Infinity // the click the camera is on its way to
  for (let k = 0; k < n; k++) {
    const t = Math.min(seg.end, (first - reach + k) / sampleHz)
    while (i + 1 < cursor.length && cursor[i + 1]!.t <= t) i++
    for (; ahead < cursor.length && cursor[ahead]!.t <= Math.min(seg.end, t + CLICK_AHEAD_SEC); ahead++) {
      const p = cursor[ahead]!
      if (p.type !== 'click' || p.t < setOff) continue
      expected = p.t
      if (outside(p)) goTo(p)
    }
    // on the way to a click there is nothing else to follow
    if (i >= lo && t >= expected && t >= setOff && outside(cursor[i]!)) {
      // where does it go from here? Coming back means nothing happened
      let goal: PositionedEvent | null = cursor[i]!
      for (let j = i + 1; j < cursor.length && cursor[j]!.t <= t + PASSING_SEC; j++) {
        const p = cursor[j]!
        if (!outside(p)) {
          goal = null
          break
        }
        goal = p
        if (p.type === 'click') break
      }
      if (goal) goTo(goal)
    }
    xs[k] = cx
    ys[k] = cy
  }
  const sx = smoothInPlace(xs, opts.followSmoothSec * sampleHz)
  const sy = smoothInPlace(ys, opts.followSmoothSec * sampleHz)
  // whatever the pointer does in between: every click is well inside the picture
  const pull = CLICK_PULL_SEC * sampleHz
  for (let c = lo; c < cursor.length && cursor[c]!.t <= seg.end; c++) {
    const p = cursor[c]!
    if (p.type !== 'click' || p.t < setOff) continue
    const at = p.t * sampleHz - first + reach
    const k = Math.max(0, Math.min(n - 1, Math.round(at)))
    const seen = clampCenter(sx[k]!, sy[k]!, target.zoom, screen)
    const area = areaAt(p)
    if (area && shows({ x: seen.cx, y: seen.cy }, area, w, h)) continue
    const missing = (v: number, to: number, size: number): number => to - v - Math.sign(to - v) * Math.min(Math.abs(to - v), CLICK_ROOM * size)
    const goal = clampCenter(seen.cx + missing(seen.cx, p.x, w), seen.cy + missing(seen.cy, p.y, h), target.zoom, screen)
    const dx = goal.cx - seen.cx
    const dy = goal.cy - seen.cy
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) continue
    for (let q = Math.max(0, Math.floor(k - 3.5 * pull)); q <= Math.min(n - 1, k + 3.5 * pull); q++) {
      const share = Math.exp(-((q - k) ** 2) / (2 * pull * pull))
      sx[q] = sx[q]! + dx * share
      sy[q] = sy[q]! + dy * share
    }
  }
  return (k, out) => {
    const at = Math.max(0, Math.min(n - 1, k - first + reach))
    out.x = sx[at]!
    out.y = sy[at]!
    out.w = w
  }
}

/**
 * Planned zooms that follow each other without a pause are one long zoom for the
 * camera: the pointer leads from one click to the next, so following it is
 * enough. Going to every click on its own as well would be twice the movement.
 */
function joinPlanned(segments: ZoomSegment[], opts: PlannerOptions): ZoomSegment[] {
  const plain = (s: ZoomSegment): boolean => s.loose === true && !s.still && !s.instant && !opts.instant
  const out: ZoomSegment[] = []
  for (const s of segments) {
    const prev = out[out.length - 1]
    if (prev && plain(prev) && plain(s) && Math.abs(prev.zoom - s.zoom) < 1e-6 && s.start - prev.end <= opts.bridgeSec) {
      out[out.length - 1] = { ...prev, end: s.end, actionT1: s.actionT1, clicks: prev.clicks + s.clicks }
    } else out.push(s)
  }
  return out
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
  const atHome: Hold = (_k, out) => { out.x = home.x; out.y = home.y; out.w = home.w }
  const around = surroundings(events)
  const cursor: PositionedEvent[] = []
  let sorted = true
  let lastT = -Infinity
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!
    if ('x' in e && 'y' in e) {
      if (e.t < lastT) sorted = false
      lastT = e.t
      cursor.push(e)
    }
  }
  if (!sorted) cursor.sort((a, b) => a.t - b.t)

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
  for (const seg of joinPlanned(segments, opts)) {
    const start = Math.max(0, seg.start)
    if (start >= durationSec) continue
    const hold = holdOf(seg, cursor, around, opts)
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

  if (moves.length === 0) {
    return {
      version: 1,
      screen,
      durationSec,
      keyframes: [
        { t: 0, cx: W / 2, cy: H / 2, zoom: 1 },
        { t: durationSec, cx: W / 2, cy: H / 2, zoom: 1 }
      ],
      sampled: true
    }
  }

  // ---------- where it is at every moment ----------
  const n = Math.max(1, Math.ceil(durationSec * sampleHz - 1e-9)) + 1
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  const ws = new Float64Array(n)
  let m = 0
  const halfWHome = W / 2
  const halfHHome = H / 2
  const poseA: Pose = { x: 0, y: 0, w: W }
  const poseB: Pose = { x: 0, y: 0, w: W }
  const poseOut: Pose = { x: 0, y: 0, w: W }
  for (let k = 0; k < n; k++) {
    const t = k / sampleHz < durationSec ? k / sampleHz : durationSec
    while (m < moves.length && moves[m]!.to <= t) m++
    const move = moves[m]
    let p: Pose
    if (move && t > move.from) {
      move.a(k, poseA)
      move.b(k, poseB)
      betweenInto(poseA, poseB, glide((t - move.from) / (move.to - move.from)), poseOut)
      p = poseOut
    } else if (move) {
      move.a(k, poseOut)
      p = poseOut
    } else {
      p = home
    }
    const z = W / p.w > 1 ? W / p.w : 1
    const hw = halfWHome / z
    const hh = halfHHome / z
    xs[k] = p.x < hw ? hw : p.x > W - hw ? W - hw : p.x
    ys[k] = p.y < hh ? hh : p.y > H - hh ? H - hh : p.y
    ws[k] = W / z
  }
  const round = (v: number): number => Math.round(v * 1e6) / 1e6
  const keyframes: CameraKeyframe[] = []
  const pushSample = (t: number, cx: number, cy: number, zoom: number): void => {
    const len = keyframes.length
    if (len >= 2) {
      const a = keyframes[len - 2]!
      const b = keyframes[len - 1]!
      if (a.cx === b.cx && b.cx === cx && a.cy === b.cy && b.cy === cy && a.zoom === b.zoom && b.zoom === zoom) {
        b.t = t
        return
      }
    }
    keyframes.push({ t, cx, cy, zoom })
  }
  const inside = [...new Set(cuts)].filter((t) => t < durationSec).sort((a, b) => a - b)
  const bounds = [0, ...inside.map((t) => Math.round(t * sampleHz)), n]
  const finishSigma = FINISH_SEC * sampleHz
  const keep = new Uint8Array(n)
  for (let s = 0; s + 1 < bounds.length; s++) {
    const first = bounds[s]!
    const end = bounds[s + 1]!
    const sx = smoothInPlace(xs.subarray(first, end), finishSigma)
    const sy = smoothInPlace(ys.subarray(first, end), finishSigma)
    const sw = smoothInPlace(ws.subarray(first, end), finishSigma)
    const count = end - first
    for (let k = 0; k < count; k++) {
      const at = first + k
      if (at === 0 || at === n - 1) {
        sx[k] = W / 2
        sy[k] = H / 2
        sw[k] = 1
      } else {
        const zRaw = W / round(sw[k]!)
        const z = zRaw > 1 ? zRaw : 1
        const hw = halfWHome / z
        const hh = halfHHome / z
        const cx0 = round(sx[k]!)
        const cy0 = round(sy[k]!)
        sx[k] = cx0 < hw ? hw : cx0 > W - hw ? W - hw : cx0
        sy[k] = cy0 < hh ? hh : cy0 > H - hh ? H - hh : cy0
        sw[k] = z
      }
    }
    let i = 0
    while (i < count) {
      let j = i + 1
      while (j < count && sx[j] === sx[i] && sy[j] === sy[i] && sw[j] === sw[i]) j++
      if (j - i >= 2) {
        keep[first + i] = 1
        keep[first + j - 1] = 1
        i = j
      } else {
        const runStart = i > 0 ? i - 1 : 0
        while (j < count && !(j + 1 < count && sx[j] === sx[j + 1] && sy[j] === sy[j + 1] && sw[j] === sw[j + 1])) j++
        const runEnd = j < count ? j : count - 1
        simplifyCurve(sx, sy, sw, runStart, runEnd, 0.08, 0.0002, keep.subarray(first, end))
        i = runEnd + 1
      }
    }
    for (let k = 0; k < count; k++) {
      if (!keep[first + k]) continue
      const at = first + k
      const tk = at / sampleHz < durationSec ? at / sampleHz : durationSec
      pushSample(tk, sx[k]!, sy[k]!, sw[k]!)
    }
    if (end < n) {
      pushSample(end / sampleHz, sx[count - 1]!, sy[count - 1]!, sw[count - 1]!)
    }
  }
  return { version: 1, screen, durationSec, keyframes, sampled: true, ...(inside.length > 0 ? { cuts: inside } : {}) }
}

/** Iterative RDP simplification over `(xs, ys, zs)` in `[start, end]`. */
export function simplifyCurve(
  xs: Float64Array,
  ys: Float64Array,
  zs: Float64Array,
  start: number,
  end: number,
  epsPos: number,
  epsZoom: number,
  keep: Uint8Array
): void {
  keep[start] = 1
  keep[end] = 1
  if (end - start <= 1) return
  const stack: number[] = [start, end]
  while (stack.length > 0) {
    const b = stack.pop()!
    const a = stack.pop()!
    if (b - a <= 1) continue
    const invSpan = 1 / (b - a)
    const ax = xs[a]!; const ay = ys[a]!; const az = zs[a]!
    const dx = xs[b]! - ax; const dy = ys[b]! - ay; const dz = zs[b]! - az
    let worst = 0
    let worstIdx = -1
    for (let k = a + 1; k < b; k++) {
      const u = (k - a) * invSpan
      const ex = Math.abs(xs[k]! - (ax + dx * u)) / epsPos
      const ey = Math.abs(ys[k]! - (ay + dy * u)) / epsPos
      const ez = Math.abs(zs[k]! - (az + dz * u)) / epsZoom
      const err = ex > ey ? (ex > ez ? ex : ez) : (ey > ez ? ey : ez)
      if (err > worst) {
        worst = err
        worstIdx = k
      }
    }
    if (worst > 1 && worstIdx > a && worstIdx < b) {
      keep[worstIdx] = 1
      stack.push(a, worstIdx, worstIdx, b)
    }
  }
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
const camHints = new WeakMap<CameraKeyframe[], number>()

function findCamSegment(kfs: CameraKeyframe[], t: number): number {
  const len = kfs.length
  const h = camHints.get(kfs) ?? 0
  if (h >= 0 && h + 1 < len) {
    if (kfs[h]!.t <= t && t < kfs[h + 1]!.t) return h
    if (h + 2 < len && kfs[h + 1]!.t <= t && t < kfs[h + 2]!.t) {
      camHints.set(kfs, h + 1)
      return h + 1
    }
  }
  let lo = 0
  let hi = len - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (kfs[mid]!.t <= t) lo = mid
    else hi = mid
  }
  camHints.set(kfs, lo)
  return lo
}

/** True when the camera path is constant across [t0, t1], so motion blur endpoints equal the midpoint. */
export function cameraStillOver(path: CameraPath, t0: number, t1: number): boolean {
  const kfs = path.keyframes
  const len = kfs.length
  if (len <= 1) return true
  if (t1 <= kfs[0]!.t || t0 >= kfs[len - 1]!.t) return true
  if (t0 < kfs[0]!.t || t1 > kfs[len - 1]!.t) return false
  const lo = findCamSegment(kfs, t0)
  const a = kfs[lo]!
  const b = kfs[lo + 1]!
  return t1 <= b.t && a.cx === b.cx && a.cy === b.cy && a.zoom === b.zoom
}

/** Sample the camera path at time t. Continuous by construction. */
export function cameraAt(path: CameraPath, t: number): CameraState {
  const kfs = path.keyframes
  const first = kfs[0]
  const last = kfs[kfs.length - 1]
  const fallback: CameraState = { cx: path.screen.width / 2, cy: path.screen.height / 2, zoom: 1 }
  if (!first || !last) return fallback
  if (t <= first.t) return { cx: first.cx, cy: first.cy, zoom: first.zoom }
  if (t >= last.t) return { cx: last.cx, cy: last.cy, zoom: last.zoom }
  const lo = findCamSegment(kfs, t)
  const a = kfs[lo]
  const b = kfs[lo + 1]
  if (!a || !b) return fallback
  const u = (t - a.t) / (b.t - a.t)
  const s = path.sampled ? u : smootherstep(u)
  return {
    cx: a.cx + (b.cx - a.cx) * s,
    cy: a.cy + (b.cy - a.cy) * s,
    zoom: a.zoom + (b.zoom - a.zoom) * s
  }
}
