/**
 * Undo and redo as a value. Changes with the same `key` in quick succession
 * (dragging a slider) count as one step.
 */
export interface History<T> {
  past: T[]
  present: T
  future: T[]
  key: string | null
  at: number
}

const MAX_STEPS = 200
const JOIN_MS = 900

export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [], key: null, at: 0 })

/** `joinMs`: how long the same key goes on being the same step */
export function record<T>(h: History<T>, next: T, key: string | null, now: number, joinMs = JOIN_MS): History<T> {
  if (next === h.present) return h
  const joins = key !== null && key === h.key && now - h.at < joinMs
  return {
    past: joins ? h.past : [...h.past, h.present].slice(-MAX_STEPS),
    present: next,
    future: [],
    key,
    at: now
  }
}

export function undo<T>(h: History<T>): History<T> {
  const last = h.past[h.past.length - 1]
  if (last === undefined) return h
  return { past: h.past.slice(0, -1), present: last, future: [h.present, ...h.future], key: null, at: 0 }
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future
  if (next === undefined) return h
  return { past: [...h.past, h.present], present: next, future: rest, key: null, at: 0 }
}
