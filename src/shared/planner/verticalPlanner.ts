import type { Rect, ScreenSize } from '../recording/types'
import type { CameraPath } from './zoomPlanner'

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
