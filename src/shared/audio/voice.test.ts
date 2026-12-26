import { describe, expect, it } from 'vitest'
import { applyGains, BLOCK, evenGains, isNoisy, raiseForCleaning, VOICE_RATE, VoiceMeter, voiceOf, voiceWish, type VoiceLevels } from './voice'

/** somebody talking: half a second of sound, a quarter of a second of none; `at`: how loud it is at a moment */
const talk = (sec: number, at: (t: number) => number, room = 0): Int16Array =>
  Int16Array.from({ length: Math.round(sec * VOICE_RATE) }, (_, i) => {
    const t = i / VOICE_RATE
    const speaks = t % 0.75 < 0.5
    return Math.round(32767 * ((speaks ? at(t) : 0) * Math.sin(2 * Math.PI * 440 * t) + room * Math.sin(2 * Math.PI * 1100 * t)))
  })
const levels = (s: Int16Array): VoiceLevels => {
  const m = new VoiceMeter()
  m.push(s)
  return m.result()
}
const evened = (s: Int16Array): Int16Array => {
  const out = s.slice()
  applyGains(out, 0, evenGains(levels(s)))
  return out
}
const lufs = (s: Int16Array): number => voiceOf(levels(s)).lufs
const part = (s: Int16Array, from: number, to: number): Int16Array => s.slice(from * VOICE_RATE, to * VOICE_RATE)

describe('VoiceMeter', () => {
  it('measures a tone as the standard says, whatever the pieces it comes in', () => {
    const tone = Int16Array.from({ length: 5 * VOICE_RATE }, (_, i) => Math.round(32767 * Math.sin((2 * Math.PI * 997 * i) / VOICE_RATE)))
    // ITU-R BS.1770: a full-scale tone of 997 Hz on one channel is -3.01 LUFS
    expect(lufs(tone)).toBeCloseTo(-3.01, 1)
    const m = new VoiceMeter()
    for (let i = 0; i < tone.length; i += 777) m.push(tone.subarray(i, i + 777))
    expect(m.result()).toEqual(levels(tone))
  })
})

describe('evenGains', () => {
  it('makes a quiet and a loud recording equally loud, without clipping', () => {
    for (const loud of [0.01, 0.1, 0.9]) {
      const out = evened(talk(12, () => loud))
      expect(lufs(out)).toBeCloseTo(-19, 0) // -16 from two loudspeakers
      expect(out.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 32768).toBeLessThanOrEqual(0.85)
    }
  })

  it('brings somebody who leaned back closer to the rest, and leaves a little of the difference', () => {
    const s = talk(24, (t) => (t < 12 ? 0.2 : 0.07))
    const apart = (x: Int16Array): number => lufs(part(x, 2, 10)) - lufs(part(x, 14, 22))
    expect(apart(s)).toBeCloseTo(9.1, 0)
    expect(apart(evened(s))).toBeGreaterThan(1)
    expect(apart(evened(s))).toBeLessThan(4)
  })

  it('does not turn the room up in a pause', () => {
    const s = talk(30, (t) => (t < 10 || t > 20 ? 0.1 : 0), 0.0005)
    const g = evenGains(levels(s))
    const [talking, pause] = [g[5 * 100]!, g[15 * 100]!]
    expect(pause / talking).toBeLessThan(1.1)
  })

  it('takes a clap down below the ceiling and nothing else with it', () => {
    const s = talk(12, () => 0.05)
    for (let i = 0; i < 300; i++) s[6 * VOICE_RATE + i] = i % 2 ? 32000 : -32000
    const out = evened(s)
    expect(Math.max(...part(out, 5.9, 6.1).map(Math.abs)) / 32768).toBeLessThanOrEqual(0.85)
    const plain = evened(talk(12, () => 0.05))
    expect(out[Math.round(6.2 * VOICE_RATE) + 27]! / plain[Math.round(6.2 * VOICE_RATE) + 27]!).toBeCloseTo(1, 0)
  })

  it('leaves silence and a microphone nobody speaks into alone', () => {
    expect([...new Set(evenGains(levels(new Int16Array(VOICE_RATE))))]).toEqual([1])
    expect([...new Set(evenGains(levels(talk(3, () => 0, 0.0002))))]).toEqual([1])
    expect(evenGains(levels(new Int16Array(0)))).toHaveLength(0)
  })

  it('changes smoothly from block to block, also in a file read in pieces', () => {
    const s = talk(6, (t) => 0.02 + 0.02 * Math.floor(t))
    const gains = evenGains(levels(s))
    const [whole, pieces] = [s.slice(), s.slice()]
    applyGains(whole, 0, gains)
    for (let i = 0; i < pieces.length; i += 1001) applyGains(pieces.subarray(i, i + 1001), i, gains)
    expect(pieces).toEqual(whole)
    for (let i = 1; i < gains.length; i++) expect(gains[i]! / gains[i - 1]!).toBeLessThan(1.3)
    expect(gains).toHaveLength(Math.ceil(s.length / BLOCK))
  })
})

describe('applyGains', () => {
  it('gives every sample the gain between the middles of its two blocks, whatever the pieces', () => {
    const gains = Float64Array.from([0.4, 1.7, 0.2, 3, 3, 0.9])
    const s = Int16Array.from({ length: 6 * BLOCK + 100 }, (_, i) => ((i * 7919) % 60000) - 30000)
    const wanted = s.map((v, i) => {
      const at = Math.max(0, Math.min(gains.length - 1, (i + 0.5) / BLOCK - 0.5))
      const [a, b] = [gains[Math.floor(at)]!, gains[Math.ceil(at)]!]
      return Math.max(-32768, Math.min(32767, Math.round(v * (a + (b - a) * (at % 1)))))
    })
    for (const piece of [1, 77, BLOCK, 1000, s.length]) {
      const out = s.slice()
      for (let i = 0; i < out.length; i += piece) applyGains(out.subarray(i, i + piece), i, gains)
      expect(out.findIndex((v, i) => Math.abs(v - wanted[i]!) > 1), `pieces of ${piece}`).toBe(-1)
    }
  })
  it('does with one block, and with nothing at all', () => {
    const s = Int16Array.from([100, -100, 30000])
    applyGains(s, 0, Float64Array.from([2]))
    expect([...s]).toEqual([200, -200, 32767])
    applyGains(s, 0, new Float64Array(0))
    expect([...s]).toEqual([200, -200, 32767])
  })
})

describe('isNoisy', () => {
  const voice = (room: number): VoiceLevels => levels(talk(10, () => 0.1, room))
  it('hears a fan between the words, and not a quiet room', () => {
    expect(isNoisy(voice(0.004), voice(0))).toBe(true)
    expect(isNoisy(voice(0.0001), voice(0))).toBe(false)
    expect(isNoisy(voice(0), voice(0))).toBe(false)
  })
  it('does not call one laugh a noise', () => {
    const s = talk(60, (t) => (t > 25 && t < 28 ? 0 : 0.1), 0.00005)
    const laugh = s.slice()
    for (let i = 0; i < VOICE_RATE; i++) laugh[26 * VOICE_RATE + i] = 1500 * Math.sin(i / 20)
    expect(isNoisy(levels(laugh), levels(s))).toBe(false)
  })
})

it('raises a quiet voice for the noise filter, which would take it for noise', () => {
  expect(raiseForCleaning(levels(talk(5, () => 0.003)))).toBeGreaterThan(20)
  expect(raiseForCleaning(levels(talk(5, () => 0.5)))).toBe(0)
  expect(raiseForCleaning(levels(new Int16Array(VOICE_RATE)))).toBe(0)
})

it('does both unless it is told not to', () => {
  expect(voiceWish()).toEqual({ clean: true, even: true })
  expect(voiceWish({ clean: false })).toEqual({ clean: false, even: true })
})
