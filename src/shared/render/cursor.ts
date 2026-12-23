import type { RecordedEvent } from '../recording/types'

export interface CursorState {
  x: number
  y: number
  visible: boolean
  clicks: { t: number; x: number; y: number; button: string }[]
}

export interface CursorOptions {
  /** time constant of the smoothing EMA, seconds */
  tauSec: number
  /** how long a click ripple stays visible, seconds */
  clickEffectSec: number
}

export const defaultCursorOptions = (): CursorOptions => ({ tauSec: 0.08, clickEffectSec: 0.45 })

/**
 * Cursor position at time t, smoothed with an exponential moving average over
 * the recent move events (the rendered cursor is enlarged and smoothed, never
 * raw). Assumes events are sorted by t (validation guarantees this).
 */
export function cursorStateAt(events: RecordedEvent[], t: number, opts: CursorOptions): CursorState {
  let emaX = 0
  let emaY = 0
  let have = false
  let prevT = 0
  const clicks: CursorState['clicks'] = []
  for (const e of events) {
    if (e.t > t) break
    if (e.type === 'click') clicks.push({ t: e.t, x: e.x, y: e.y, button: e.button })
    if ('x' in e && 'y' in e) {
      if (!have) {
        emaX = e.x
        emaY = e.y
        have = true
      } else {
        const dt = Math.max(0, e.t - prevT)
        const a = 1 - Math.exp(-dt / opts.tauSec)
        emaX += a * (e.x - emaX)
        emaY += a * (e.y - emaY)
      }
      prevT = e.t
    }
  }
  return { x: emaX, y: emaY, visible: have, clicks }
}
