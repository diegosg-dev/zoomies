import { describe, expect, it } from 'vitest'
import { SmoothClock } from './smoothClock'

describe('SmoothClock', () => {
  it('makes even steps out of the uneven ones of the sound card, without drifting away', () => {
    const clock = new SmoothClock()
    let was = 0
    for (let i = 0; i < 1200; i++) {
      const screen = 100 + i / 60
      const real = (i / 60) * 1.0005 // the two clocks never agree completely
      const t = clock.tick(Math.floor(real / 0.01) * 0.01, screen)
      if (i > 60) expect(Math.abs((t - was) * 60 - 1)).toBeLessThan(0.05)
      expect(Math.abs(t - real)).toBeLessThan(0.02)
      was = t
    }
  })
  it('follows a jump at once and never runs backwards otherwise', () => {
    const clock = new SmoothClock()
    clock.tick(5, 1)
    expect(clock.tick(9, 1.016)).toBe(9)
    expect(clock.tick(8.95, 1.02)).toBeGreaterThanOrEqual(9)
    clock.reset()
    expect(clock.tick(2, 3)).toBe(2)
  })
})
