import { describe, expect, it } from 'vitest'
import { validateEvents } from './events'
import type { RecordedEvent } from './types'

describe('validateEvents', () => {
  it('accepts a valid sorted event list', () => {
    const events: RecordedEvent[] = [
      { t: 0.1, type: 'move', x: 1, y: 2 },
      { t: 0.2, type: 'click', x: 1, y: 2, button: 'left' },
      { t: 0.3, type: 'scroll', x: 1, y: 2, dx: 0, dy: -100 },
      { t: 0.4, type: 'typing' },
      { t: 0.5, type: 'window', id: 'w', title: 't', bounds: { x: 0, y: 0, w: 10, h: 10 } }
    ]
    expect(validateEvents(events, 10)).toEqual([])
  })

  it('rejects typing events that carry key content (privacy)', () => {
    const events = [{ t: 1, type: 'typing', key: 'a' } as unknown as RecordedEvent]
    expect(validateEvents(events, 10).some((e) => e.includes('privacy'))).toBe(true)
  })

  it('rejects any event with key-like fields (privacy)', () => {
    const events = [{ t: 1, type: 'move', x: 1, y: 2, keys: 'ctrl' } as unknown as RecordedEvent]
    expect(validateEvents(events, 10).some((e) => e.includes('privacy'))).toBe(true)
  })

  it('rejects events beyond the recording duration', () => {
    expect(validateEvents([{ t: 11, type: 'move', x: 0, y: 0 }], 10).length).toBeGreaterThan(0)
  })

  it('rejects unsorted events and negative times', () => {
    expect(
      validateEvents(
        [
          { t: 2, type: 'move', x: 0, y: 0 },
          { t: 1, type: 'move', x: 0, y: 0 }
        ],
        10
      ).length
    ).toBeGreaterThan(0)
    expect(validateEvents([{ t: -1, type: 'move', x: 0, y: 0 }], 10).length).toBeGreaterThan(0)
  })
})
