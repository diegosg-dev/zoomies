import type { Rect } from '../recording/types'
import type { SceneFrame } from './scene'

/** Differences below this many pixels of the finished video cannot be seen. */
const PIXEL = 0.05
/** the pointer dips and glows for a moment after a click, whether or not it moves */
const PRESS_SEC = 0.25

const moved = (a: Rect, b: Rect, w: number, h: number): boolean =>
  Math.abs(a.x - b.x) * w > PIXEL || Math.abs(a.y - b.y) * h > PIXEL ||
  Math.abs(a.w - b.w) * w > PIXEL || Math.abs(a.h - b.h) * h > PIXEL

function clicking(f: SceneFrame): boolean {
  const last = f.cursor?.clicks.at(-1)
  return last !== undefined && f.t - last.t <= Math.max(PRESS_SEC, f.style.clickEffectSec)
}

/**
 * Whether two scenes of one video look the same, provided that the recorded
 * pictures in them are the same (the caller knows that). A screen that stands
 * still is most of a tutorial, and repeating a picture costs nothing.
 */
export function looksSame(a: SceneFrame, b: SceneFrame): boolean {
  const zoom = b.out.width / b.view.w
  if (moved(a.view, b.view, zoom, zoom)) return false
  if (clicking(a) || clicking(b)) return false
  if (a.cursor?.visible !== b.cursor?.visible) return false
  if (a.cursor && b.cursor && Math.hypot(a.cursor.x - b.cursor.x, a.cursor.y - b.cursor.y) * zoom > PIXEL) return false
  if (!a.webcam !== !b.webcam) return false
  if (a.webcam && b.webcam && moved(a.webcam.rect, b.webcam.rect, b.out.width, b.out.height)) return false
  const p = a.caption
  const q = b.caption
  if (!p || !q) return !p === !q
  return p.lines.length === q.lines.length && p.lines.every((l, i) => l.text === q.lines[i]!.text) &&
    p.activeWord?.line === q.activeWord?.line && p.activeWord?.word === q.activeWord?.word
}
