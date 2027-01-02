import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../generator/prng'
import { smooth, smoothInPlace } from './smooth'

describe('smooth', () => {
  it('leaves what stands still exactly as it is, and stays within the range', () => {
    expect([...smooth(Float64Array.from({ length: 50 }, () => 0.1), 4)]).toEqual(Array(50).fill(0.1))
    const rnd = mulberry32(3)
    const out = smooth(Float64Array.from({ length: 300 }, () => rnd()), 5)
    expect(Math.min(...out)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...out)).toBeLessThanOrEqual(1)
  })
  it('does not trail behind: a step is half done where it happens', () => {
    const out = smooth(Float64Array.from({ length: 101 }, (_, i) => (i < 50 ? 0 : i === 50 ? 0.5 : 1)), 6)
    expect(out[50]).toBeCloseTo(0.5, 9)
    expect(out[20]).toBe(0)
    expect(out[80]).toBe(1)
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeGreaterThanOrEqual(out[i - 1]!)
  })
  it('gives the same result as plain averaging, stretches that stand still included', () => {
    const rnd = mulberry32(9)
    const values: number[] = []
    while (values.length < 400) values.push(...Array(1 + Math.floor(rnd() * 40)).fill(rnd()))
    const sigma = 3
    const at = (i: number): number => values[Math.max(0, Math.min(values.length - 1, i))]!
    smooth(Float64Array.from(values), sigma).forEach((v, k) => {
      let sum = 0
      let weight = 0
      for (let j = -9; j <= 9; j++) {
        const w = Math.exp(-(j * j) / (2 * sigma * sigma))
        sum += at(k + j) * w
        weight += w
      }
      expect(v).toBeCloseTo(sum / weight, 9)
    })
  })
  it('smoothInPlace matches smooth bit-for-bit across random runs', () => {
    const rnd = mulberry32(17)
    const values: number[] = []
    while (values.length < 500) values.push(...Array(1 + Math.floor(rnd() * 35)).fill(rnd() * 1000))
    const input = Float64Array.from(values)
    const expected = smooth(input, 8)
    const actual = smoothInPlace(input.slice(), 8)
    expect(actual).toEqual(expected)
  })
})
