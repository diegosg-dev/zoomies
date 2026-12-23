import { describe, expect, it } from 'vitest'
import { moveRange, resizeRange, scrollForScale, snap } from './drag'
import { clock, roughly, tickStep } from './timeAxis'

const free = { start: 1, end: 10 }

describe('dragging a range', () => {
  it('moves without changing the length and stops at the neighbours', () => {
    expect(moveRange({ start: 2, end: 4 }, 3, free)).toEqual({ start: 5, end: 7 })
    expect(moveRange({ start: 2, end: 4 }, 99, free)).toEqual({ start: 8, end: 10 })
    expect(moveRange({ start: 2, end: 4 }, -99, free)).toEqual({ start: 1, end: 3 })
  })
  it('shrinks to the room there is instead of overlapping', () => {
    expect(moveRange({ start: 0, end: 20 }, 1, free)).toEqual(free)
  })
  it('pulls one end only, within the limits', () => {
    expect(resizeRange({ start: 3, end: 5 }, 'start', -9, free, 0.5)).toEqual({ start: 1, end: 5 })
    expect(resizeRange({ start: 3, end: 5 }, 'start', 9, free, 0.5)).toEqual({ start: 4.5, end: 5 })
    expect(resizeRange({ start: 3, end: 5 }, 'end', 99, free, 0.5)).toEqual({ start: 3, end: 10 })
    expect(resizeRange({ start: 3, end: 5 }, 'end', -99, free, 0.5)).toEqual({ start: 3, end: 3.5 })
  })
  it('snaps to the nearest mark in reach', () => {
    expect(snap(5.04, [1, 5, 5.1], 0.1)).toBe(5)
    expect(snap(5.3, [1, 5], 0.1)).toBe(5.3)
  })
})

describe('timeline scale', () => {
  it('keeps the moment under the pointer in place', () => {
    const left = scrollForScale(300, 200, 10, 25)
    expect((left + 200) / 25).toBeCloseTo((300 + 200) / 10, 9)
    expect(scrollForScale(0, 100, 50, 10)).toBe(0)
  })
  it('leaves room between the marks at every scale', () => {
    for (let px = 0.02; px < 400; px *= 1.3) expect(tickStep(px) * px >= 84 || tickStep(px) === 3600).toBe(true)
  })
})

describe('times in words', () => {
  it('writes clocks', () => {
    expect([clock(0), clock(65), clock(3665), clock(65.49, 1), clock(-3), clock(59.999)]).toEqual(['0:00', '1:05', '1:01:05', '1:05.4', '0:00', '0:59'])
  })
  it('rounds what is left', () => {
    expect([roughly(1), roughly(42), roughly(55), roughly(150), roughly(3900)]).toEqual(['5 seconds', '45 seconds', '1 minute', '3 minutes', '1 h 5 min'])
  })
})
