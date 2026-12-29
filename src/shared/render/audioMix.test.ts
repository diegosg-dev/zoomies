import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { makeTimelineMap, type TimelineMap } from '../audio/silence'
import { resolveFfmpegPath } from '../ffmpeg'
import { audioMixGraph, MIX_RATE, PcmCutter } from './audioMix'

/** interleaved stereo s16 of one constant value */
const level = (sec: number, v: number): Buffer => {
  const s = new Int16Array(Math.round(sec * MIX_RATE) * 2).fill(v)
  return Buffer.from(s.buffer)
}
const cut = (pcm: Buffer, timeline: TimelineMap | null, chunk: number): Int16Array => {
  const cutter = new PcmCutter(timeline)
  const parts: Buffer[] = []
  for (let i = 0; i < pcm.length; i += chunk) parts.push(cutter.push(pcm.subarray(i, i + chunk)))
  const b = Buffer.from(Buffer.concat(parts))
  return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))
}
const at = (s: Int16Array, sec: number): number => s[Math.round(sec * MIX_RATE) * 2]!

describe('PcmCutter', () => {
  const pcm = Buffer.concat([level(1, 1000), level(1, 2000), level(1, 3000)])

  it('removes exactly the requested samples, whatever the chunk size', () => {
    const timeline = makeTimelineMap([{ start: 1, end: 2 }], 3)
    const whole = cut(pcm, timeline, pcm.length)
    expect(whole.length / 2).toBe(2 * MIX_RATE)
    expect(at(whole, 0.5)).toBe(1000)
    expect(at(whole, 1.5)).toBe(3000)
    // odd sizes split samples and frames across chunks
    for (const size of [7, 4097, 65536]) expect(Buffer.from(cut(pcm, timeline, size).buffer).equals(Buffer.from(whole.buffer))).toBe(true)
  }, 20000)

  it('fades at the splice so it does not click, and only there', () => {
    const s = cut(pcm, makeTimelineMap([{ start: 1, end: 2 }], 3), 65536)
    expect(Math.abs(at(s, 1 - 1 / MIX_RATE))).toBeLessThan(20)
    expect(Math.abs(at(s, 1))).toBeLessThan(20)
    expect(at(s, 0)).toBe(1000)
    expect(at(s, 0.98)).toBe(1000)
    expect(at(s, 2 - 1 / MIX_RATE)).toBe(3000)
  })

  it('passes everything through without cuts', () => {
    expect(Buffer.from(cut(pcm, null, 10000).buffer).equals(pcm)).toBe(true)
  })

  it('makes what goes by faster silent, and exactly as long as its picture', () => {
    const timeline = makeTimelineMap([{ start: 0.2, end: 0.4 }], 3, [{ start: 1, end: 2, rate: 3 }])
    const whole = cut(pcm, timeline, pcm.length)
    expect(whole.length / 2).toBe(Math.round(timeline.durationNew * MIX_RATE))
    expect(at(whole, 0.7)).toBe(1000)
    for (const t of [0.8, 0.95, 1.13]) expect(at(whole, t)).toBe(0)
    expect(at(whole, 1.3)).toBe(3000)
    for (const size of [7, 4097, 65536]) expect(Buffer.from(cut(pcm, timeline, size).buffer).equals(Buffer.from(whole.buffer))).toBe(true)
    // many of them do not add up to a drift
    const many = makeTimelineMap([], 60, Array.from({ length: 25 }, (_, i) => ({ start: i * 2 + 0.1, end: i * 2 + 1.1, rate: 7 })))
    expect(Math.abs(cut(level(60, 500), many, 65536).length / 2 - many.durationNew * MIX_RATE)).toBeLessThanOrEqual(1)
  }, 20000)

  it('handles hundreds of cuts without slowing down', () => {
    const cuts = Array.from({ length: 600 }, (_, i) => ({ start: i * 0.1 + 0.05, end: i * 0.1 + 0.075 }))
    const start = performance.now()
    const s = cut(level(60, 500), makeTimelineMap(cuts, 60), 65536)
    expect(performance.now() - start).toBeLessThan(3000)
    expect(s.length / 2 / MIX_RATE).toBeCloseTo(45, 3)
  })
})

describe('audioMixGraph (real ffmpeg)', () => {
  const mix = (inputs: string[], durationSec: number): Float32Array => {
    const out = execFileSync(
      resolveFfmpegPath(),
      ['-loglevel', 'error', ...inputs.flatMap((i) => ['-f', 'lavfi', '-i', i]), '-filter_complex',
        audioMixGraph(inputs.length, durationSec), '-map', '[aout]', '-f', 'f32le', 'pipe:1'],
      { maxBuffer: 64 * 1024 * 1024 }
    )
    return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength))
  }

  it('is as long as the recording even when both tracks stop early', () => {
    expect(mix(['sine=duration=0.5', 'sine=duration=1'], 2).length / 2).toBe(2 * MIX_RATE)
  })

  it('does not clip when two loud tracks play together', () => {
    const loud = "aevalsrc='0.9*sin(1200*t)':s=48000:d=1"
    const peak = mix([loud, loud], 1).reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(0.8)
    expect(peak).toBeLessThanOrEqual(0.96)
  })
})
