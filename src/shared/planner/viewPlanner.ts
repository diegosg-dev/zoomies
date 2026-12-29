import { lengthOf, type TimelineMap } from '../audio/silence'
import type { RecordingMeta } from '../recording/io'
import type { RecordedEvent, SceneView, ScreenSize, TimeRange, ViewRange } from '../recording/types'
import { addedZoomRanges } from './projectEdits'

/**
 * Who fills the picture when: the screen, the camera, or both next to each
 * other. A person talking to a screen that stands still is worth looking at,
 * the screen is not; as soon as something happens there, it is the other way
 * round. Changes are kept rare, because every one of them is a small
 * interruption. What the user chose always counts more.
 */

/** the screen is there this long before something happens on it */
const LEAD_SEC = 0.6
/** and stays, so that the result can be read */
const STAY_SEC = 5
/** a shorter pause between two actions is not worth showing the camera */
const MIN_FACE_SEC = 7
/** at the beginning and at the end, where people say hello and goodbye, less is enough */
const MIN_HELLO_SEC = 3
/** left over between two chosen views: too short to be seen as one of its own */
const SLIVER_SEC = 1.5
/** the pointer has to get this far (share of the width) to count as pointing at something */
const POINTING = 0.05
/** how long a way of the pointer may take to count as one movement */
const POINTING_SEC = 1.5
/** moments closer than this are one */
const TOGETHER_SEC = 0.5

export interface ViewStretch extends ViewRange {
  /** chosen by the user */
  own: boolean
}

/** When the pointer went from one place to another. Cutting there makes it jump, which looks like a fault. */
export function pointing(events: RecordedEvent[], { width, height }: ScreenSize): TimeRange[] {
  const found: TimeRange[] = []
  let from: { t: number; x: number; y: number } | null = null
  for (const e of events) {
    if (!('x' in e)) continue
    if (e.x < 0 || e.y < 0 || e.x > width || e.y > height) from = null // somewhere else, on another screen or outside the window
    else if (e.type !== 'move') continue
    else if (!from || e.t - from.t > POINTING_SEC) from = { t: e.t, x: e.x, y: e.y }
    else if (Math.hypot(e.x - from.x, e.y - from.y) > POINTING * width) {
      found.push({ start: from.t, end: e.t })
      from = { t: e.t, x: e.x, y: e.y }
    }
  }
  return found
}

/** When something happened on the screen, in recorded time, sorted and joined. */
export function busyMoments(meta: RecordingMeta): TimeRange[] {
  const { width, height } = meta.manifest.screen
  const found: TimeRange[] = [...(meta.manifest.busy ?? []), ...pointing(meta.events.events, meta.manifest.screen)]
  for (const e of meta.events.events) {
    if ('x' in e) {
      if (e.x < 0 || e.y < 0 || e.x > width || e.y > height) continue // on another screen or outside the window
      if (e.type === 'move' || e.type === 'up') continue // `pointing` looks at these; the end of a click
    }
    if (e.type === 'window' && e.t < TOGETHER_SEC) continue // the one that was there from the start
    found.push({ start: e.t, end: e.t })
  }
  // a zoom made by hand is there to be seen (skip auto-zoom planner since only added zooms count)
  for (const z of addedZoomRanges(meta)) found.push(z)
  return joined(found, TOGETHER_SEC)
}

/** Sort, and join what is closer together than `gap`. */
export function joined(ranges: TimeRange[], gap: number): TimeRange[] {
  const out: TimeRange[] = []
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && r.start - last.end < gap) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}

/** Put stretches of the recording on the clock of the finished video, without what was cut out. */
export function finished<T extends TimeRange>(ranges: T[], timeline: TimelineMap | null): T[] {
  if (!timeline) return ranges
  const out: T[] = []
  let before = 0 // length of the finished video before this part
  const parts = timeline.kept.map((k) => {
    const part = { ...k, before }
    before += lengthOf(k)
    return part
  })
  let first = 0
  for (const r of ranges) {
    while (first < parts.length && parts[first]!.end < r.start) first++
    let whole: T | null = null
    for (let i = first; i < parts.length && parts[i]!.start <= r.end; i++) {
      const k = parts[i]!
      const start = k.before + (Math.max(r.start, k.start) - k.start) / (k.rate ?? 1)
      const end = k.before + (Math.min(r.end, k.end) - k.start) / (k.rate ?? 1)
      if (whole) whole.end = end // goes on after the cut
      else out.push((whole = { ...r, start, end }))
    }
  }
  return out
}

/** Camera and screen in turn, from what happened on the screen (both in seconds of the finished video). */
export function automaticViews(busy: TimeRange[], durationSec: number): ViewRange[] {
  const shown = joined(busy.map((b) => ({ start: b.start - LEAD_SEC, end: b.end + STAY_SEC })), MIN_FACE_SEC)
  const out: ViewRange[] = []
  let at = 0
  const add = (view: SceneView, end: number): void => {
    if (end > at) out.push({ start: at, end, view })
    at = Math.max(at, end)
  }
  shown.forEach((s, i) => {
    if (s.start >= durationSec) return
    if (i > 0 || s.start >= MIN_HELLO_SEC) add('face', s.start)
    add('screen', durationSec - s.end < MIN_HELLO_SEC ? durationSec : s.end)
  })
  add('face', durationSec)
  return out
}

/**
 * The view at every moment of the finished video, without gaps. Preview,
 * export and the timeline all use this one answer.
 */
export function plannedViews(meta: RecordingMeta, timeline: TimelineMap | null): ViewStretch[] {
  const { project, manifest } = meta
  const durationSec = timeline?.durationNew ?? manifest.durationSec
  // there is nothing else to see
  if (manifest.cameraOnly) return [{ start: 0, end: durationSec, view: 'face', own: false }]
  // a face that stands still is worse than none: without a picture from the camera it is the screen
  const lost = manifest.webcamEndSec === undefined ? Infinity : manifest.webcamEndSec - LEAD_SEC
  const chosen = (project.views ?? []).flatMap((v) => (v.start >= lost ? [] : [{ ...v, end: Math.min(v.end, lost) }]))
  const own = finished(chosen, timeline)
    .map((v): ViewStretch => ({ ...v, end: Math.min(v.end, durationSec), own: true }))
    .filter((v) => v.end > v.start)
  const base: ViewRange[] = project.autoViews
    ? automaticViews(finished([...busyMoments(meta), ...(lost < manifest.durationSec ? [{ start: lost + LEAD_SEC, end: manifest.durationSec }] : [])], timeline), durationSec)
    : [{ start: 0, end: durationSec, view: 'screen' }]
  const out: ViewStretch[] = []
  const push = (s: ViewStretch): void => {
    const last = out.at(-1)
    if (last && !last.own && !s.own && last.view === s.view) last.end = s.end
    else out.push(s)
  }
  /** what was not chosen between two chosen views */
  const fill = (start: number, end: number): void => {
    if (end - start < 1e-3) return
    for (const b of base) {
      const piece = { start: Math.max(start, b.start), end: Math.min(end, b.end), view: b.view, own: false }
      if (piece.end - piece.start < 1e-3) continue
      const last = out.at(-1)
      // hardly begun, and already over: stay with what was there
      if (last && project.autoViews && piece.end - piece.start < SLIVER_SEC) push({ ...piece, view: last.view })
      else push(piece)
    }
  }
  let at = 0
  for (const v of own) {
    fill(at, v.start)
    out.push(v)
    at = v.end
  }
  fill(at, durationSec)
  return out
}

/** The same in recorded time, which is what the timeline of the editor shows. */
export function recordedViews(meta: RecordingMeta, timeline: TimelineMap | null): ViewStretch[] {
  const views = plannedViews(meta, timeline)
  const at = (n: number): number => (n === 0 ? 0 : n === views.length ? meta.manifest.durationSec : (timeline?.toOld(views[n]!.start) ?? views[n]!.start))
  return views.map((v, n) => ({ ...v, start: at(n), end: at(n + 1) }))
}
