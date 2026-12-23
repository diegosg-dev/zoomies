import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'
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
const FOLLOW_OMEGA = 5
const LOOKAHEAD_SEC = 0.3
const DEAD_ZONE = 0.14
const SAMPLE_HZ = 60

/**
 * Camera for the vertical version. A portrait crop shows less than a third of
 * the screen's width, so staying in the middle misses most of what happens.
 * This one travels sideways with the pointer for the whole video (spring, dead
 * zone, a little look-ahead) and zooms more gently than the landscape camera.
 */
export function followVertically(path: CameraPath, events: RecordedEvent[], aspect = 9 / 16): CameraPath {
  const { screen, durationSec } = path
  const pts = events.filter((e): e is Extract<RecordedEvent, { x: number; y: number }> => 'x' in e && 'y' in e)
  const dt = 1 / SAMPLE_HZ
  const keyframes: CameraKeyframe[] = []
  let i = 0
  let cx = pts[0]?.x ?? screen.width / 2
  let vx = 0
  for (let k = 0; k <= Math.ceil(durationSec * SAMPLE_HZ); k++) {
    const t = Math.min(durationSec, k * dt)
    const base = cameraAt(path, t)
    const zoom = 1 + (base.zoom - 1) * PORTRAIT_ZOOM_SHARE
    const h = screen.height / zoom
    const w = h * aspect
    while (i + 1 < pts.length && pts[i + 1]!.t <= t + LOOKAHEAD_SEC) i++
    const p = pts[i]
    const dead = w * DEAD_ZONE
    let want = cx
    if (p && p.x > cx + dead) want = p.x - dead
    else if (p && p.x < cx - dead) want = p.x + dead
    vx += (FOLLOW_OMEGA * FOLLOW_OMEGA * (want - cx) - 2 * FOLLOW_OMEGA * vx) * dt
    cx = Math.min(Math.max(cx + vx * dt, w / 2), screen.width - w / 2)
    const cy = Math.min(Math.max(base.cy, h / 2), screen.height - h / 2)
    keyframes.push({ t, cx, cy, zoom })
  }
  return { version: 1, screen, durationSec, keyframes, sampled: true }
}
