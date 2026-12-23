import type { TimeRange } from '../recording/types'

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** Shift a range without changing its length, staying inside `free`. */
export function moveRange(r: TimeRange, by: number, free: TimeRange): TimeRange {
  const length = Math.min(r.end - r.start, free.end - free.start)
  const start = clamp(r.start + by, free.start, free.end - length)
  return { start, end: start + length }
}

/** Pull one end of a range, staying inside `free` and never shorter than `min`. */
export function resizeRange(r: TimeRange, edge: 'start' | 'end', by: number, free: TimeRange, min: number): TimeRange {
  return edge === 'start'
    ? { start: clamp(r.start + by, free.start, Math.max(free.start, r.end - min)), end: r.end }
    : { start: r.start, end: clamp(r.end + by, Math.min(free.end, r.start + min), free.end) }
}

/** The nearest of `marks` if it is close enough, otherwise `t` itself. */
export function snap(t: number, marks: number[], within: number): number {
  let best = t
  let distance = within
  for (const m of marks) {
    if (Math.abs(m - t) > distance) continue
    best = m
    distance = Math.abs(m - t)
  }
  return best
}

/** Scroll position that keeps the moment under the pointer in place while the scale changes. */
export const scrollForScale = (scrollLeft: number, pointerX: number, before: number, after: number): number =>
  Math.max(0, ((scrollLeft + pointerX) / before) * after - pointerX)
