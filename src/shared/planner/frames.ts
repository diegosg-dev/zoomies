import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'

/**
 * What the pointer is working in: the window, dialog or menu, and the field or
 * button in it where Windows names one. A zoom that shows all of it is easier to
 * read than one that cuts through it.
 */

type WindowEvent = Extract<RecordedEvent, { type: 'window' }>
interface Point {
  x: number
  y: number
}

/** This much of the picture may be filled by it; the rest is room around it. */
const FILLS = 0.94

export const contains = (r: Rect, p: Point): boolean => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h

/** Places in pixels as parts (0..1) of the filmed picture. */
export const partsOf = (areas: Rect[], { width, height }: ScreenSize): Rect[] =>
  areas.map((a) => ({ x: a.x / width, y: a.y / height, w: a.w / width, h: a.h / height }))

/** What is around a place at a moment, the largest first. */
export type Surroundings = (t: number, p: Point) => Rect[]

export function surroundings(events: RecordedEvent[]): Surroundings {
  const windows = events.filter((e): e is WindowEvent => e.type === 'window').sort((a, b) => a.t - b.t)
  if (windows.length === 0) return () => []
  return (t, p) => {
    let lo = 0
    let hi = windows.length // the first one after t
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (windows[mid]!.t <= t + 1e-6) lo = mid + 1
      else hi = mid
    }
    const now = windows[lo - 1]
    if (!now || !contains(now.bounds, p)) return []
    return now.control && contains(now.control, p) ? [now.bounds, now.control] : [now.bounds]
  }
}

/** The largest one that fits into a picture of this size. */
export const fitting = (areas: Rect[], w: number, h: number): Rect | null =>
  areas.find((a) => a.w <= w * FILLS + 0.01 && a.h <= h * FILLS + 0.01) ?? null

/** The strongest zoom that still shows one of them, if that is at least `least`; null when none can be shown. */
export function zoomFor(areas: Rect[], screen: ScreenSize, least: number): number | null {
  for (const a of areas) {
    const zoom = Math.min((screen.width * FILLS) / Math.max(1, a.w), (screen.height * FILLS) / Math.max(1, a.h))
    if (zoom >= least) return zoom
  }
  return null
}

const shift = (middle: number, size: number, from: number, length: number): number => {
  const room = (size * (1 - FILLS)) / 2
  // moved no further than it has to be
  return Math.min(Math.max(middle, from + length + room - size / 2), from - room + size / 2)
}

/** The middle of a picture of this size, moved so that all of `area` is in it. */
export const showAll = (c: Point, area: Rect, w: number, h: number): Point =>
  ({ x: shift(c.x, w, area.x, area.w), y: shift(c.y, h, area.y, area.h) })

/** All of the area is in the picture, apart from a hair. */
export const shows = (c: Point, area: Rect, w: number, h: number): boolean =>
  area.x >= c.x - w / 2 - 1 && area.y >= c.y - h / 2 - 1 && area.x + area.w <= c.x + w / 2 + 1 && area.y + area.h <= c.y + h / 2 + 1
