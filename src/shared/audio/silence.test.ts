import { describe, expect, it } from 'vitest'
import {
  buildTimelineMap,
  detectSilences,
  floatToInt16,
  makeTimelineMap,
  quantizeCutsToFrameGrid,
  LoudnessMeter,
  segmentsToSchedule,
  splitSegments,
  timelineFromLoudness,
  defaultSilenceOptions,
  protectActivity
} from './silence'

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

  it('merges pauses separated by a mouse click', () => {
    // two 0.5 s pauses with only 0.06 s of sound between them -> one cut
    const samples = concat(tone(1000), quiet(500), tone(60), quiet(500), tone(1000))
    const cuts = detectSilences(samples, SR, 3.06)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.end - cuts[0]!.start).toBeCloseTo(1.06 - 0.32, 1) // minus the padding
  })

  it('keeps a short word between two pauses', () => {
    const samples = concat(tone(1000), quiet(800), tone(200), quiet(800), tone(1000))
    const cuts = detectSilences(samples, SR, 3.8)
    expect(cuts).toHaveLength(2)
    expect(cuts[0]!.end).toBeLessThan(1.8)
    expect(cuts[1]!.start).toBeGreaterThan(2)
  })

  it('does not take words for a pause because of the gaps between their syllables', () => {
    const syllables = Array.from({ length: 12 }, () => concat(tone(170), quiet(80)))
    expect(detectSilences(concat(tone(3000), ...syllables, tone(3000)), SR, 9)).toEqual([])
  })

  it('guards the recording edges', () => {
    // silence at the very start
    const samples = concat(quiet(1000), tone(2000))
    const cuts = detectSilences(samples, SR, 3)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.start).toBeGreaterThanOrEqual(defaultSilenceOptions().edgeGuardSec)
  })

  it('still cuts when the pauses are longer than the talking', () => {
    const cuts = detectSilences(concat(tone(2000), quiet(3000), tone(1000)), SR, 6)
    expect(cuts).toHaveLength(1)
    expect(cuts[0]!.end - cuts[0]!.start).toBeGreaterThan(2.5)
  })

  it('hears a pause that noise suppression turned into faint residue over nothing', () => {
    const pause = quiet(2000).map((_, i) => (i % 400 < 200 ? 0 : i % 2 ? 12 : -12)) // around -69 dB
    expect(detectSilences(concat(tone(2000), pause, tone(2000)), SR, 6)).toHaveLength(1)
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

describe('floatToInt16', () => {
  it('scales floats to s16 and clips out-of-range values', () => {
    const out = floatToInt16(new Float32Array([0, 0.5, -0.5, 2, -2, 1, -1]))
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(Math.round(0.5 * 32767))
    expect(out[2]).toBe(Math.round(-0.5 * 32767))
    expect(out[3]).toBe(32767)
    expect(out[4]).toBe(-32767)
    expect(out[5]).toBe(32767)
    expect(out[6]).toBe(-32767)
  })
})

describe('quantizeCutsToFrameGrid', () => {
  it('snaps cut points to the frame grid', () => {
    const cuts = quantizeCutsToFrameGrid([{ start: 2.01, end: 2.99 }], 30)
    expect(cuts).toEqual([{ start: 2, end: 3 }])
  })

  it('drops cuts shorter than one frame', () => {
    expect(quantizeCutsToFrameGrid([{ start: 2.0, end: 2.01 }], 30)).toEqual([])
  })
})

describe('buildTimelineMap', () => {
  it('returns null when disabled or when there is nothing to cut', () => {
    const samples = concat(tone(2000), quiet(2000), tone(2000))
    expect(buildTimelineMap(samples, SR, 6, { enabled: false })).toBeNull()
    expect(buildTimelineMap(tone(6000), SR, 6)).toBeNull() // continuous tone
  })

  it('builds the same map export uses, quantized to the fps grid', () => {
    const samples = concat(tone(2000), quiet(2000), tone(2000))
    const map = buildTimelineMap(samples, SR, 6, { fps: 30 })
    expect(map).not.toBeNull()
    expect(map!.timeSaved).toBeGreaterThan(1)
    expect(map!.durationNew).toBeCloseTo(6 - map!.timeSaved, 6)
    for (const c of map!.cuts) {
      expect(c.start * 30).toBeCloseTo(Math.round(c.start * 30), 6)
      expect(c.end * 30).toBeCloseTo(Math.round(c.end * 30), 6)
    }
  })
})

describe('segmentsToSchedule', () => {
  const map = makeTimelineMap([{ start: 2, end: 3 }], 6) // kept: [0,2] + [3,6], new duration 5

  it('schedules the whole recording when there is no timeline', () => {
    expect(segmentsToSchedule(null, 6, 0)).toEqual([{ atSec: 0, offsetSec: 0, durationSec: 6 }])
  })

  it('schedules every kept range from the start', () => {
    expect(segmentsToSchedule(map, 6, 0)).toEqual([
      { atSec: 0, offsetSec: 0, durationSec: 2 },
      { atSec: 2, offsetSec: 3, durationSec: 3 }
    ])
  })

  it('skips past ranges and partially schedules the current one', () => {
    // from new-time 1 (old-time 1, inside first kept range)
    expect(segmentsToSchedule(map, 6, 1)).toEqual([
      { atSec: 0, offsetSec: 1, durationSec: 1 },
      { atSec: 1, offsetSec: 3, durationSec: 3 }
    ])
    // from new-time 2.5 (old-time 3.5, inside second kept range)
    expect(segmentsToSchedule(map, 6, 2.5)).toEqual([{ atSec: 0, offsetSec: 3.5, durationSec: 2.5 }])
  })

  it('clamps the start position into the new timeline', () => {
    expect(segmentsToSchedule(map, 6, -5)).toEqual(segmentsToSchedule(map, 6, 0))
    expect(segmentsToSchedule(map, 6, 99)).toEqual([])
  })

  it('scheduled durations sum to the remaining new-timeline length', () => {
    for (const from of [0, 0.7, 2, 4.9]) {
      const segs = segmentsToSchedule(map, 6, from)
      const total = segs.reduce((a, s) => a + s.durationSec, 0)
      expect(total).toBeCloseTo(5 - Math.max(0, from), 6)
    }
  })
})

describe('protectActivity', () => {
  it('keeps the moments in which something was clicked or typed', () => {
    const cuts = protectActivity([{ start: 10, end: 20 }], [14])
    expect(cuts).toHaveLength(2)
    expect(cuts[0]!.end).toBeCloseTo(13.65)
    expect(cuts[1]!.start).toBeCloseTo(14.35)
  })

  it('keeps whole stretches in which something happened', () => {
    const cuts = protectActivity([{ start: 10, end: 20 }], [{ start: 13, end: 16 }])
    expect(cuts.map((c) => [c.start, c.end].map((t) => Number(t.toFixed(2))))).toEqual([[10, 12.65], [16.35, 20]])
  })

  it('leaves cuts without activity alone and drops ones full of it', () => {
    expect(protectActivity([{ start: 1, end: 3 }], [5, 9])).toEqual([{ start: 1, end: 3 }])
    expect(protectActivity([{ start: 1, end: 3 }], [1.2, 1.7, 2.2, 2.7])).toEqual([])
  })
})

describe('LoudnessMeter', () => {
  it('finds the same cuts whether the sound comes whole or in uneven pieces', () => {
    const rate = 16000
    const samples = new Int16Array(rate * 6)
    for (let i = 0; i < samples.length; i++) if (i < rate * 2 || i > rate * 4) samples[i] = 9000 * Math.sin(i / 9)
    const meter = new LoudnessMeter(rate)
    for (let at = 0, n = 1; at < samples.length; at += n, n = (n * 7 + 13) % 5000 || 1) meter.push(samples.slice(at, at + n))
    const opts = { fps: 30, activity: [2.6] }
    const pieces = timelineFromLoudness(meter, 6, opts)
    expect(pieces?.cuts.length).toBeGreaterThan(0)
    expect(pieces?.cuts).toEqual(buildTimelineMap(samples, rate, 6, opts)?.cuts)
  })
})

describe('splitSegments', () => {
  it('covers each segment without gaps or overlaps', () => {
    const parts = splitSegments([{ atSec: 0, offsetSec: 1, durationSec: 9 }, { atSec: 9, offsetSec: 12, durationSec: 4 }], 4)
    expect(parts).toEqual([
      { atSec: 0, offsetSec: 1, durationSec: 4 },
      { atSec: 4, offsetSec: 5, durationSec: 4 },
      { atSec: 8, offsetSec: 9, durationSec: 1 },
      { atSec: 9, offsetSec: 12, durationSec: 4 }
    ])
  })
})
