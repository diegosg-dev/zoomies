import type { RecordedEvent } from './types'

/**
 * Fields that would leak which keys were typed. Their presence on any event
 * is a privacy violation and fails validation.
 */
const BANNED_FIELDS = new Set([
  'key',
  'keys',
  'keyCode',
  'code',
  'char',
  'text',
  'input',
  'characters',
  'keypress',
  'keyName'
])

export function validateEvents(events: RecordedEvent[], durationSec: number): string[] {
  const errors: string[] = []
  let prevT = 0
  let first = true
  for (const e of events) {
    if (!Number.isFinite(e.t) || e.t < 0) errors.push(`event with invalid t=${String(e.t)}`)
    if (e.t > durationSec) errors.push(`event at t=${e.t} is beyond the recording duration ${durationSec}`)
    if (!first && e.t < prevT) errors.push(`events are not sorted by t (t=${e.t} after t=${prevT})`)
    first = false
    prevT = e.t

    for (const k of Object.keys(e)) {
      if (BANNED_FIELDS.has(k)) errors.push(`privacy violation: field "${k}" on ${e.type} event at t=${e.t}`)
    }
    if (e.type === 'typing') {
      for (const k of Object.keys(e)) {
        if (k !== 't' && k !== 'type') errors.push(`privacy violation: typing event at t=${e.t} carries "${k}"`)
      }
    }
    if (
      (e.type === 'move' || e.type === 'click' || e.type === 'down' || e.type === 'up' || e.type === 'scroll') &&
      !(Number.isFinite(e.x) && Number.isFinite(e.y))
    ) {
      errors.push(`event ${e.type} at t=${e.t} is missing coordinates`)
    }
  }
  return errors
}
