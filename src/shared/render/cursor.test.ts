import { describe, expect, it } from 'vitest'
import type { RecordedEvent } from '../recording/types'
import { cursorPosAt, cursorStateAt, defaultCursorOptions } from './cursor'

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

  it('comes to rest exactly where the mouse stopped, even with no event afterwards', () => {
    const events: RecordedEvent[] = Array.from({ length: 11 }, (_, i) => ({ t: 1 + i / 30, type: 'move', x: i * 40, y: 0 }))
    expect(cursorStateAt(events, 2, defaultCursorOptions()).x).toBeCloseTo(400, 3)
    expect(cursorStateAt(events, 60, defaultCursorOptions()).x).toBeCloseTo(400, 3)
  })

  it('does not trail behind a moving mouse', () => {
    const events: RecordedEvent[] = Array.from({ length: 121 }, (_, i) => ({ t: i / 60, type: 'move', x: i * 10, y: 0 }))
    expect(cursorStateAt(events, 1, defaultCursorOptions()).x).toBeCloseTo(600, 0)
  })

  it('stays put during a pause instead of creeping towards the next move', () => {
    const events: RecordedEvent[] = [
      { t: 0, type: 'move', x: 100, y: 0 },
      { t: 5, type: 'move', x: 900, y: 0 }
    ]
    expect(cursorStateAt(events, 2.5, defaultCursorOptions()).x).toBeCloseTo(100, 3)
  })

  it('stays fast on a 10-minute recording (75,000 mouse events, 36,000 frames)', () => {
    const events: RecordedEvent[] = Array.from({ length: 75000 }, (_, i) => ({ t: i / 125, type: 'move', x: i % 1900, y: 5 }))
    const start = performance.now()
    for (let j = 0; j < 36000; j++) cursorStateAt(events, j / 60, defaultCursorOptions())
    expect(performance.now() - start).toBeLessThan(3000)
  })

  it('filters recent clicks with binary search and supports zero-click position lookups', () => {
    const events: RecordedEvent[] = [
      { t: 1, type: 'click', x: 10, y: 20, button: 'left' },
      { t: 5, type: 'click', x: 30, y: 40, button: 'left' },
      { t: 5.2, type: 'click', x: 50, y: 60, button: 'left' }
    ]
    const recent = cursorStateAt(events, 5.3, defaultCursorOptions(), 0.5)
    expect(recent.clicks.map((c) => c.t)).toEqual([5, 5.2])
    const pos = cursorPosAt(events, 5.3, defaultCursorOptions())
    expect(pos.visible).toBe(true)
    expect(pos.x).toBeCloseTo(recent.x, 6)
    expect(pos.y).toBeCloseTo(recent.y, 6)
  })
})
