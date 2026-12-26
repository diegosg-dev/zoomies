import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../generator/prng'
import { nthSmallest } from './silence'

describe('nthSmallest', () => {
  const same = (v: number[]): void => {
    const sorted = [...v].sort((a, b) => a - b)
    for (const k of new Set([0, Math.floor(v.length * 0.1), v.length >> 1, v.length - 1])) expect(nthSmallest(v, k)).toBe(sorted[k])
  }
  it('is what sorting gives: one value, all equal, in order, backwards, and at random', () => {
    const up = Array.from({ length: 500 }, (_, i) => i)
    for (const v of [[3], [2, 1], [1, 1], up, [...up].reverse(), up.map(() => -180)]) same(v)
    const rnd = mulberry32(7)
    for (let i = 0; i < 300; i++) same(Array.from({ length: 1 + Math.floor(rnd() * 90) }, () => Math.floor(rnd() * 12)))
  })
  it('leaves the values as they were', () => {
    const v = [3, 1, 2]
    nthSmallest(v, 1)
    expect(v).toEqual([3, 1, 2])
  })
})
