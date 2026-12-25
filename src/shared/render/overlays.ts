import type { TimelineMap } from '../audio/silence'
import type { Overlay, Rect, ScreenSize } from '../recording/types'

/**
 * Pictures and videos that the user puts on top of the video for a while. The
 * voice goes on under them. They begin and end at moments of the recording, so
 * they stay with the words they belong to; a video in one plays at its own
 * speed, whatever was cut out of the recording meanwhile.
 */
export interface PlannedOverlay {
  overlay: Overlay
  /** seconds of the finished video */
  start: number
  end: number
}

/** One of them at a moment. */
export interface ShownOverlay {
  overlay: Overlay
  /** how far its own video is */
  sec: number
  /** 0..1 while it comes and goes */
  alpha: number
}

const FADE_SEC = 0.2
/** less than this left of it by cuts would only flicker */
const SHORTEST_SEC = 0.2

export function planOverlays(overlays: Overlay[], timeline: TimelineMap | null, durationSec: number): PlannedOverlay[] {
  const toNew = (t: number): number => Math.min(timeline?.durationNew ?? durationSec, timeline?.toNew(t) ?? t)
  return overlays
    .map((overlay) => ({ overlay, start: toNew(overlay.start), end: toNew(overlay.end) }))
    .filter((o) => o.end - o.start >= SHORTEST_SEC)
}

/** What is on top at moment t of the finished video, the lowest first. */
export function overlaysAt(planned: PlannedOverlay[], t: number): ShownOverlay[] {
  return planned.flatMap(({ overlay, start, end }) => {
    if (t < start || t >= end) return []
    const fade = Math.min(FADE_SEC, (end - start) / 3)
    // already a little to be seen in its first picture
    const alpha = Math.min(1, (t - start) / fade + 0.1, (end - t) / fade + 0.1)
    return [{ overlay, sec: t - start, alpha }]
  })
}

/** Where it goes, in pixels of the video; null = it fills all of it. */
export function overlayRect({ place, width, height }: Overlay, out: ScreenSize): Rect | null {
  if (!place) return null
  const w = place.w * out.width
  const h = (w * height) / width
  return { x: place.x * out.width - w / 2, y: place.y * out.height - h / 2, w, h }
}

/** The largest rectangle of this shape inside another one. */
export function inside(aspect: number, r: Rect): Rect {
  const w = Math.min(r.w, r.h * aspect)
  const h = w / aspect
  return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h }
}
