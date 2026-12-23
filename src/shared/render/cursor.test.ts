import { describe, expect, it } from 'vitest'
import type { RecordedEvent } from '../recording/types'
import { cursorStateAt, defaultCursorOptions } from './cursor'

describe('cursorStateAt', () => {
  it('is invisible before any mouse event', () => {
    expect(cursorStateAt([], 1, defaultCursorOptions()).visible).toBe(false)
  })

  it('smooths a jump with the EMA instead of snapping', () => {
    const events: RecordedEvent[] = [
      { t: 0, type: 'move', x: 0, y: 0 },
      { t: 0.01, type: 'move', x: 100, y: 0 }
    ]
    const c = cursorStateAt(events, 0.01, defaultCursorOptions())
    expect(c.visible).toBe(true)
    expect(c.x).toBeGreaterThan(1)
    expect(c.x).toBeLessThan(100)
  })

  it('settles on the last position after the mouse stops', () => {
    const events: RecordedEvent[] = [
      { t: 0, type: 'move', x: 0, y: 0 },
      { t: 0.01, type: 'move', x: 100, y: 50 },
      { t: 0.5, type: 'move', x: 100, y: 50 }
    ]
    const c = cursorStateAt(events, 0.5, defaultCursorOptions())
    expect(c.x).toBeCloseTo(100, 0)
    expect(c.y).toBeCloseTo(50, 0)
  })

  it('collects clicks up to t', () => {
    const events: RecordedEvent[] = [
      { t: 1, type: 'click', x: 5, y: 5, button: 'left' },
      { t: 3, type: 'click', x: 6, y: 6, button: 'right' }
    ]
    expect(cursorStateAt(events, 2, defaultCursorOptions()).clicks).toHaveLength(1)
    expect(cursorStateAt(events, 4, defaultCursorOptions()).clicks).toHaveLength(2)
  })
})
