import type { RecordedEvent, Rect, TimeRange } from '../recording/types'
import type { ScreenLayout } from './layout'

/** steps of one animation follow each other within this time */
const STEP_SEC = 4
/** so many steps at the same place are one; two may be chance */
const FEWEST_STEPS = 3
/** what moves for this long in one go is shown for its own sake: a video, an answer being written */
const LONG_SEC = 1
/** the user did something this shortly before: it did not move by itself */
const CAUSED_SEC = 0.4

const area = (r: Rect): number => r.w * r.h
const shared = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

/**
 * When something on the screen moves by itself: an animation, also one that goes on in steps with rests in between,
 * or an answer being written. Nobody has to speak then; it is not a pause.
 */
export function movingByItself({ alive }: ScreenLayout, events: RecordedEvent[]): TimeRange[] {
  const acts = events.filter((e) => e.type === 'click' || e.type === 'typing' || e.type === 'scroll')
  const moves = events.filter((e): e is Extract<RecordedEvent, { type: 'move' }> => e.type === 'move')
  const caused = (start: number, box: Rect): boolean =>
    acts.some((e) => e.t > start - CAUSED_SEC && e.t <= start + 0.2) ||
    moves.some((e) => e.t > start - CAUSED_SEC && e.t <= start + 0.2 && e.x >= box.x && e.x <= box.x + box.w && e.y >= box.y && e.y <= box.y + box.h)
  const own = alive.filter((a) => a.end - a.start >= LONG_SEC || !caused(a.start, a.box))
  const out: TimeRange[] = own.filter((a) => a.end - a.start >= LONG_SEC).map(({ start, end }) => ({ start, end }))
  let series: typeof own = []
  const close = (): void => {
    if (series.length >= FEWEST_STEPS) out.push({ start: series[0]!.start, end: series.at(-1)!.end })
    series = []
  }
  for (const a of own) {
    const last = series.at(-1)
    if (last && (a.start - last.end > STEP_SEC || shared(a.box, last.box) < 0.5 * Math.min(area(a.box), area(last.box)))) close()
    series.push(a)
  }
  close()
  return out.sort((a, b) => a.start - b.start)
}
