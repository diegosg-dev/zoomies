import type { TimelineMap } from '../audio/silence'
import type { Overlay, Rect, ScreenSize, TimeRange } from '../recording/types'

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

/** Anything that is seen for a while, with its times in seconds of the finished video. */
export interface Planned<T> {
  one: T
  start: number
  end: number
}

/** Without what is hardly seen any more after the cuts. */
export function planned<T extends TimeRange>(all: readonly T[], timeline: TimelineMap | null, durationSec: number): Array<Planned<T>> {
  const toNew = (t: number): number => Math.min(timeline?.durationNew ?? durationSec, timeline?.toNew(t) ?? t)
  return all.map((one) => ({ one, start: toNew(one.start), end: toNew(one.end) })).filter((o) => o.end - o.start >= SHORTEST_SEC)
}

/** How much of something is seen at moment t while it comes and goes, 0..1; 0 = it is not there. */
export function shareAt({ start, end }: TimeRange, t: number): number {
  if (t < start || t >= end) return 0
  const fade = Math.min(FADE_SEC, (end - start) / 3)
  // already a little to be seen in its first picture
  return Math.min(1, (t - start) / fade + 0.1, (end - t) / fade + 0.1)
}

export const planOverlays = (overlays: Overlay[], timeline: TimelineMap | null, durationSec: number): PlannedOverlay[] =>
  planned(overlays, timeline, durationSec).map(({ one, start, end }) => ({ overlay: one, start, end }))

/** What is on top at moment t of the finished video, the lowest first. */
export function overlaysAt(all: PlannedOverlay[], t: number): ShownOverlay[] {
  return all.flatMap((o) => {
    const alpha = shareAt(o, t)
    return alpha > 0 ? [{ overlay: o.overlay, sec: t - o.start, alpha }] : []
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
