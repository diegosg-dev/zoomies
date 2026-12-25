import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'
import { fitting, showAll, shows, surroundings } from './frames'
import { smooth } from './smooth'
import { cameraAt, type CameraKeyframe, type CameraPath } from './zoomPlanner'

/**
 * The on-screen rectangle a portrait camera (e.g. 9:16 Shorts) shows:
 * full screen height divided by zoom, width derived from the aspect ratio.
 * The center is clamped so the rect never leaves the screen.
 */
export function portraitRect(
  cx: number,
  cy: number,
  zoom: number,
  screen: ScreenSize,
  aspect = 9 / 16
): Rect {
  const h = screen.height / Math.max(1, zoom)
  const w = h * aspect
  const ccx = Math.min(Math.max(cx, w / 2), screen.width - w / 2)
  const ccy = Math.min(Math.max(cy, h / 2), screen.height - h / 2)
  return { x: ccx - w / 2, y: ccy - h / 2, w, h }
}

/**
 * Re-center a landscape camera path for a portrait (Shorts) crop: same
 * keyframe times and zoom levels, but every center clamped so the portrait
 * rect stays fully inside the screen. Returns a new path; the input is
 * not mutated.
 */
export function planVerticalCamera(path: CameraPath, aspect = 9 / 16): CameraPath {
  const { screen } = path
  const keyframes = path.keyframes.map((k) => {
    const h = screen.height / Math.max(1, k.zoom)
    const w = h * aspect
    const cx = Math.min(Math.max(k.cx, w / 2), screen.width - w / 2)
    const cy = Math.min(Math.max(k.cy, h / 2), screen.height - h / 2)
    return { t: k.t, cx, cy, zoom: k.zoom }
  })
  return { version: path.version, screen: path.screen, durationSec: path.durationSec, keyframes }
}

/** A portrait crop is already a close-up; only this share of a landscape zoom is added on top. */
const PORTRAIT_ZOOM_SHARE = 0.4
const FOLLOW_SMOOTH_SEC = 0.32
const DEAD_ZONE = 0.14
const SAMPLE_HZ = 60

/**
 * Camera for the vertical version. A portrait crop shows less than a third of
 * the screen's width, so staying in the middle misses most of what happens.
 * This one travels sideways with the pointer for the whole video (dead zone,
 * averaged over past and future) and zooms more gently than the landscape camera.
 */
export function followVertically(path: CameraPath, events: RecordedEvent[], aspect = 9 / 16): CameraPath {
  const { screen, durationSec } = path
  const pts = events.filter((e): e is Extract<RecordedEvent, { x: number; y: number }> => 'x' in e && 'y' in e)
  const n = Math.ceil(durationSec * SAMPLE_HZ) + 1
  const view = Array.from({ length: n }, (_, k) => {
    const t = Math.min(durationSec, k / SAMPLE_HZ)
    const base = cameraAt(path, t)
    const zoom = 1 + (base.zoom - 1) * PORTRAIT_ZOOM_SHARE
    const h = screen.height / zoom
    return { t, zoom, w: h * aspect, cy: Math.min(Math.max(base.cy, h / 2), screen.height - h / 2) }
  })
  const around = surroundings(events)
  const xs = new Float64Array(n)
  let i = 0
  let cx = pts[0]?.x ?? screen.width / 2
  view.forEach(({ t, w, cy }, k) => {
    while (i + 1 < pts.length && pts[i + 1]!.t <= t) i++
    const p = pts[i]
    const dead = w * DEAD_ZONE
    // a dialog or field that fits is shown whole, in time for the click that names it, and then the camera stands still
    const area = p ? fitting(around(t + 2 * FOLLOW_SMOOTH_SEC, p), w, screen.height) : null
    if (area && shows({ x: cx, y: cy }, { ...area, y: cy, h: 0 }, w, 1)) {
      xs[k] = cx
      return
    }
    if (p && p.x > cx + dead) cx = p.x - dead
    else if (p && p.x < cx - dead) cx = p.x + dead
    if (area) cx = showAll({ x: cx, y: cy }, area, w, screen.height).x
    cx = Math.min(Math.max(cx, w / 2), screen.width - w / 2)
    xs[k] = cx
  })
  const soft = smooth(xs, FOLLOW_SMOOTH_SEC * SAMPLE_HZ)
  const place = ({ t, zoom, w, cy }: (typeof view)[number], k: number): CameraKeyframe =>
    ({ t, cx: Math.min(Math.max(soft[k]!, w / 2), screen.width - w / 2), cy, zoom })
  const cuts = new Set((path.cuts ?? []).map((t) => Math.round(t * SAMPLE_HZ)))
  // at a cut the camera is still where it was, and then somewhere else
  const keyframes = view.flatMap((v, k) => (cuts.has(k) && k > 0 ? [{ ...place(view[k - 1]!, k), t: v.t }, place(v, k)] : [place(v, k)]))
  return { version: 1, screen, durationSec, keyframes, sampled: true, ...(path.cuts ? { cuts: path.cuts } : {}) }
}
