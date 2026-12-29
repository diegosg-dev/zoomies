import { SPEED_RATES, type ProjectFile, type RecordedEvent, type SpeedRange, type TimeRange } from '../recording/types'

/** Speeds change on the same grid as cuts, so that no crumb of a picture is left between the two. */
const GRID_FPS = 30
/** shorter than this it would only be a jerk */
export const MIN_SPEED_SEC = 0.5

const without = (all: SpeedRange[], r: TimeRange): SpeedRange[] =>
  all.flatMap((s) => (s.start < r.end && r.start < s.end
    ? [{ ...s, end: r.start }, { ...s, start: r.end }].filter((p) => p.end - p.start >= MIN_SPEED_SEC)
    : [s]))

/** In order of time, and the one added last counts where two overlap. */
export const addSpeed = (all: SpeedRange[], s: SpeedRange): SpeedRange[] =>
  [...without(all, s), ...(s.end - s.start >= MIN_SPEED_SEC ? [s] : [])].sort((a, b) => a.start - b.start)

/** Let a stretch go by faster; null = as it was recorded. */
export function setSpeed(project: ProjectFile, r: TimeRange, rate: number | null): ProjectFile {
  const all = project.speeds ?? []
  return { ...project, speeds: rate === null ? without(all, r) : addSpeed(all, { start: r.start, end: r.end, rate }) }
}

/** The stretches as the video has them: within the recording, and at whole pictures. */
export function effectiveSpeeds(project: ProjectFile, durationSec: number): SpeedRange[] {
  const snap = (t: number): number => Math.min(durationSec, Math.round(t * GRID_FPS) / GRID_FPS)
  return (project.speeds ?? []).map((s) => ({ start: snap(s.start), end: snap(s.end), rate: s.rate })).filter((s) => s.end - s.start >= 1 / GRID_FPS)
}

// ---------- waiting ----------

/** less than this is no waiting */
export const MIN_WAIT_SEC = 4
/** stays at its own speed next to a word or a click */
const ROOM_SEC = 0.5
/** a click of a key or a knock is not somebody speaking */
const KNOCK_SEC = 0.25
/** the pointer goes this far within a second: somebody shows something */
const SHOWING_PX = 200

const outside = (busy: TimeRange[], durationSec: number): TimeRange[] => {
  const out: TimeRange[] = []
  let at = 0
  for (const b of [...busy].sort((a, c) => a.start - c.start)) {
    if (b.start > at) out.push({ start: at, end: b.start })
    at = Math.max(at, b.end)
  }
  if (at < durationSec) out.push({ start: at, end: durationSec })
  return out
}

/**
 * When the user only waited: nobody speaks, nothing is clicked, typed or scrolled, and the pointer rests.
 * `sounds`: when the microphone hears anything; null = there is none. `gone`: what is not in the video anyway.
 */
export function waitsIn(events: RecordedEvent[], sounds: TimeRange[] | null, gone: TimeRange[], durationSec: number): TimeRange[] {
  const busy: TimeRange[] = (sounds ?? []).filter((s) => s.end - s.start >= KNOCK_SEC).map((s) => ({ start: s.start - ROOM_SEC, end: s.end + ROOM_SEC }))
  const ways = new Map<number, number>()
  let last: { x: number; y: number } | null = null
  for (const e of events) {
    if (e.type === 'window') continue // one that opens by itself is what was waited for
    if (e.type === 'move') {
      const second = Math.floor(e.t)
      if (last) ways.set(second, (ways.get(second) ?? 0) + Math.hypot(e.x - last.x, e.y - last.y))
    } else busy.push({ start: e.t - ROOM_SEC, end: e.t + ROOM_SEC })
    if ('x' in e) last = { x: e.x, y: e.y }
  }
  for (const [second, way] of ways) if (way >= SHOWING_PX) busy.push({ start: second, end: second + 1 })
  return outside([...busy, ...gone], durationSec).filter((r) => r.end - r.start >= MIN_WAIT_SEC)
}

/** So fast that a wait is over in about three seconds. */
export const rateFor = (sec: number): number => SPEED_RATES.find((r) => sec / r <= 3.2) ?? SPEED_RATES.at(-1)!
