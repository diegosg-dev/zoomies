import type { Rect } from '../recording/types'
import type { Point, SceneFrame } from './scene'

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
  // the start and the end of a movement show in the blur first
  if (moved(a.motion?.from ?? a.view, b.motion?.from ?? b.view, zoom, zoom)) return false
  if (moved(a.motion?.to ?? a.view, b.motion?.to ?? b.view, zoom, zoom)) return false
  if (clicking(a) || clicking(b)) return false
  if (a.cursor?.visible !== b.cursor?.visible) return false
  const near = zoom * Math.max(1, a.glass?.zoom ?? 1, b.glass?.zoom ?? 1)
  const apart = (p: Point, q: Point): boolean => Math.hypot(p.x - q.x, p.y - q.y) * near > PIXEL
  if (a.cursor && b.cursor) {
    if (apart(a.cursor, b.cursor)) return false
    if (apart(a.trail?.from ?? a.cursor, b.trail?.from ?? b.cursor) || apart(a.trail?.to ?? a.cursor, b.trail?.to ?? b.cursor)) return false
  }
  if (!a.glass !== !b.glass) return false
  if (a.glass && b.glass && (a.glass.open !== b.glass.open || apart(a.glass, b.glass))) return false
  if (!a.webcam !== !b.webcam) return false
  if (a.webcam && b.webcam && moved(a.webcam.rect, b.webcam.rect, b.out.width, b.out.height)) return false
  if (Math.abs((a.webcam?.near?.closer ?? 1) - (b.webcam?.near?.closer ?? 1)) * b.out.width > 0.5) return false
  if (!a.layout !== !b.layout) return false
  if (a.layout && b.layout && (moved(a.layout.screen, b.layout.screen, 1, 1) || moved(a.layout.webcam, b.layout.webcam, 1, 1))) return false
  const [u, v] = [a.overlays ?? [], b.overlays ?? []]
  if (u.length !== v.length || u.some((o, i) => o.id !== v[i]!.id || o.alpha !== v[i]!.alpha || o.picture !== v[i]!.picture)) return false
  const p = a.caption
  const q = b.caption
  if (!p || !q) return !p === !q
  return p.lines.length === q.lines.length && p.lines.every((l, i) => l.text === q.lines[i]!.text) &&
    p.activeWord?.line === q.activeWord?.line && p.activeWord?.word === q.activeWord?.word
}
