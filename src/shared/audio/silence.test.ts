import { describe, expect, it } from 'vitest'
import { detectSilences, makeTimelineMap, defaultSilenceOptions } from './silence'

const SR = 1000 // easy math: 1 sample = 1 ms

const tone = (ms: number, amp = 10000): Int16Array => {
  const a = new Int16Array(ms)
  for (let i = 0; i < ms; i++) a[i] = Math.round(amp * Math.sin((2 * Math.PI * 50 * i) / SR))
  return a
}
const quiet = (ms: number): Int16Array => new Int16Array(ms)
const concat = (...arrs: Int16Array[]): Int16Array => {
  const out = new Int16Array(arrs.reduce((a, b) => a + b.length, 0))
  let o = 0
  for (const a of arrs) {
    out.set(a, o)
    o += a.length
  }
  return out
}

describe('detectSilences', () => {
  it('finds a long pause and pads it so words are not clipped', () => {
    // 6 s: 2 s tone, 2 s silence, 2 s tone
    const samples = concat(tone(2000), quiet(2000), tone(2000))
    const cuts = detectSilences(samples, SR, 6)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.start).toBeCloseTo(2.12, 1) // silence start + padStart 0.12
    expect(cuts[0]!.end).toBeCloseTo(3.8, 1) // silence end - padEnd 0.2
  })

  it('never cuts a continuous tone', () => {
    const cuts = detectSilences(tone(6000), SR, 6)
    expect(cuts).toEqual([])
  })

  it('ignores silences shorter than minSilenceSec', () => {
    const samples = concat(tone(2000), quiet(200), tone(2000))
    expect(detectSilences(samples, SR, 4.2)).toEqual([])
  })

  it('merges pauses separated by a short gap', () => {
    // two 0.5 s pauses with only 0.2 s of tone between them -> one cut
    const samples = concat(tone(1000), quiet(500), tone(200), quiet(500), tone(1000))
    const cuts = detectSilences(samples, SR, 3.2)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.end - cuts[0]!.start).toBeGreaterThan(0.8)
  })

  it('guards the recording edges', () => {
    // silence at the very start
    const samples = concat(quiet(1000), tone(2000))
    const cuts = detectSilences(samples, SR, 3)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.start).toBeGreaterThanOrEqual(defaultSilenceOptions().edgeGuardSec)
  })

  it('refuses to cut more than maxCutFraction of the recording (safety)', () => {
    const samples = concat(quiet(5000), tone(1000))
    expect(detectSilences(samples, SR, 6)).toEqual([])
  })
})

describe('makeTimelineMap', () => {
  const map = makeTimelineMap([{ start: 2, end: 3 }], 6)

  it('reports time saved and new duration', () => {
    expect(map.timeSaved).toBe(1)
    expect(map.durationNew).toBe(5)
    expect(map.kept).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 6 }
    ])
  })

  it('maps new time to old time across the cut', () => {
    expect(map.toOld(0)).toBe(0)
    expect(map.toOld(2)).toBe(2)
    expect(map.toOld(2.5)).toBeCloseTo(3.5, 6)
    expect(map.toOld(5)).toBe(6)
  })

  it('maps old time to new time and round-trips on kept ranges', () => {
    expect(map.toNew(0)).toBe(0)
    expect(map.toNew(2)).toBe(2)
    expect(map.toNew(3.5)).toBeCloseTo(2.5, 6)
    for (const t of [0.5, 1.9, 3.2, 5.5]) {
      expect(map.toOld(map.toNew(t))).toBeCloseTo(t, 6)
    }
  })

  it('handles no cuts as identity', () => {
    const id = makeTimelineMap([], 6)
    expect(id.timeSaved).toBe(0)
    expect(id.durationNew).toBe(6)
    expect(id.toOld(3.3)).toBeCloseTo(3.3, 6)
  })
})
