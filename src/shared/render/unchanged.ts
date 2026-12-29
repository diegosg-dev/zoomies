import type { Rect } from '../recording/types'
import type { Point, SceneFrame } from './scene'

/** Differences below this many pixels of the finished video cannot be seen. */
const PIXEL = 0.05
const PIXEL_SQ = PIXEL * PIXEL
/** the pointer dips and glows for a moment after a click, whether or not it moves */
const PRESS_SEC = 0.25

const moved = (a: Rect, b: Rect, w: number, h: number): boolean =>
  Math.abs(a.x - b.x) * w > PIXEL || Math.abs(a.y - b.y) * h > PIXEL ||
  Math.abs(a.w - b.w) * w > PIXEL || Math.abs(a.h - b.h) * h > PIXEL

function clicking(f: SceneFrame): boolean {
  const clicks = f.cursor?.clicks
  if (!clicks || clicks.length === 0) return false
  const last = clicks[clicks.length - 1]!
  return f.t - last.t <= Math.max(PRESS_SEC, f.style.clickEffectSec)
}

/** Words and marks stand still on their place, so they differ only while they come and go. */
const sameThings = (a: SceneFrame['texts'] | SceneFrame['marks'], b: SceneFrame['texts'] | SceneFrame['marks']): boolean =>
  a === b || ((a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((x, i) => x.id === b![i]!.id && x.alpha === b![i]!.alpha))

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
  const nearSq = near * near
  const apart = (p: Point, q: Point): boolean => {
    const dx = p.x - q.x
    const dy = p.y - q.y
    return (dx * dx + dy * dy) * nearSq > PIXEL_SQ
  }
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
  const [g, h] = [a.hidden ?? [], b.hidden ?? []]
  if (g.length !== h.length || g.some((r, i) => r.x !== h[i]!.x || r.y !== h[i]!.y || r.w !== h[i]!.w || r.h !== h[i]!.h)) return false
  const u = a.overlays
  const v = b.overlays
  if (u || v) {
    const uLen = u?.length ?? 0
    const vLen = v?.length ?? 0
    if (uLen !== vLen) return false
    for (let i = 0; i < uLen; i++) {
      const ou = u![i]!
      const ov = v![i]!
      if (ou.id !== ov.id || ou.alpha !== ov.alpha || ou.picture !== ov.picture) return false
    }
  }
  if (!sameThings(a.texts, b.texts) || !sameThings(a.marks, b.marks)) return false
  const p = a.caption
  const q = b.caption
  if (!p || !q) return !p === !q
  if (p.lines.length !== q.lines.length) return false
  if (p.activeWord?.line !== q.activeWord?.line || p.activeWord?.word !== q.activeWord?.word) return false
  for (let i = 0; i < p.lines.length; i++) if (p.lines[i]!.text !== q.lines[i]!.text) return false
  return true
}
