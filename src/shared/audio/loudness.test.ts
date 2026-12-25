import { describe, expect, it } from 'vitest'
import { WaveformMeter } from './loudness'

describe('WaveformMeter', () => {
  it('keeps the loudest sample of every part, whatever pieces the sound comes in', () => {
    const sound = Int16Array.from({ length: 1000 }, (_, i) => (i === 130 ? -16384 : i === 990 ? 8192 : 10))
    for (const size of [1, 7, 333, 1000]) {
      const meter = new WaveformMeter(10, 1000)
      for (let at = 0; at < 1000; at += size) meter.push(sound.subarray(at, at + size))
      const heights = [...meter.result()]
      expect(heights).toHaveLength(10)
      expect(heights[1]).toBe(1)
      expect(heights[9]).toBe(0.5)
      expect(heights[0]).toBeLessThan(0.001)
    }
  })

  it('looks at the first of two channels', () => {
    const meter = new WaveformMeter(2, 4)
    meter.push(Int16Array.from([100, 32000, 100, 32000, 16384, 0, 16384, 0]), 2)
    expect(meter.result()[1]).toBe(1)
    expect(meter.result()[0]).toBeLessThan(0.01)
  })

  it('does not blow up noise to full height', () => {
    const meter = new WaveformMeter(1, 3)
    meter.push(Int16Array.from([30, -30, 30]))
    expect(meter.result()[0]).toBeLessThan(0.05)
  })
})
