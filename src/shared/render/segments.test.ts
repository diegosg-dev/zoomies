import { describe, expect, it } from 'vitest'
import { avcCodec, lanesFor, MOST_IN_A_ROW, planSegments, shareOut } from './segments'

const every = (sec: number, until: number): number[] => Array.from({ length: Math.ceil(until / sec) }, (_, i) => i * sec)
const same = (fps: number) => (j: number): number => j / fps

describe('planSegments', () => {
  it('covers every frame once, in order', () => {
    for (const total of [1, 59, 90, 241, 600, 3601]) {
      for (const keys of [[], [0], every(2, 70), every(0.4, 70), every(8.3, 70)]) {
        const parts = planSegments(total, 60, keys, same(60))
        expect(parts[0]!.start).toBe(0)
        expect(parts.at(-1)!.end).toBe(total)
        parts.forEach((p, i) => {
          expect(p.end).toBeGreaterThan(p.start)
          if (i > 0) expect(p.start).toBe(parts[i - 1]!.end)
        })
      }
    }
  })

  it('starts parts where the recording has a complete picture', () => {
    const parts = planSegments(1200, 60, every(2, 20), same(60))
    expect(parts.map((p) => p.start)).toEqual([0, 120, 240, 360, 480, 600, 720, 840, 960])
  })

  it('does not wait for a complete picture that is far away', () => {
    const parts = planSegments(1200, 60, every(10, 20), same(60))
    expect(parts.every((p) => p.end - p.start <= 330)).toBe(true)
    expect(parts.length).toBeGreaterThan(3)
  })

  it('follows cuts: the times are those of the recording', () => {
    // 5 s are cut out after 3 s
    const time = (j: number): number => (j / 30 < 3 ? j / 30 : j / 30 + 5)
    const parts = planSegments(600, 30, every(2, 25), time)
    for (const p of parts.slice(1)) {
      const before = time(p.start - 1)
      const at = time(p.start)
      expect(every(2, 25).some((k) => k > before && k <= at + 1e-9)).toBe(true)
    }
  })
})

describe('shareOut', () => {
  const all = (count: number, lanes: number): Array<{ from: number; to: number }> => {
    const next = shareOut(count, lanes)
    const out = []
    for (let r = next(); r; r = next()) out.push(r)
    return out
  }

  it('gives every part to one lane, in order', () => {
    for (const count of [0, 1, 2, 5, 9, 100]) {
      for (const lanes of [1, 2, 3]) {
        const parts = all(count, lanes).flatMap(({ from, to }) => Array.from({ length: to - from }, (_, i) => from + i))
        expect(parts).toEqual(Array.from({ length: count }, (_, i) => i))
      }
    }
  })

  it('gives neighbours to the same lane, and little at a time towards the end', () => {
    const sizes = all(60, 3).map((r) => r.to - r.from)
    expect(sizes[0]).toBe(MOST_IN_A_ROW)
    expect(Math.max(...sizes)).toBe(MOST_IN_A_ROW)
    expect(sizes.slice(-3)).toEqual([1, 1, 1])
  })
})

describe('lanesFor', () => {
  it('uses fewer parts at once for large videos and small computers', () => {
    expect(lanesFor(1920, 1080, 12)).toBe(3)
    expect(lanesFor(1080, 1920, 12)).toBe(3)
    expect(lanesFor(3840, 2160, 12)).toBe(2)
    expect(lanesFor(1920, 1080, 4)).toBe(2)
    expect(lanesFor(1920, 1080, 1)).toBe(1)
  })

  it('caps lanes on low-RAM machines and during software encoding', () => {
    expect(lanesFor(1920, 1080, 8, 4)).toBe(1)
    expect(lanesFor(1280, 720, 8, 4)).toBe(2)
    expect(lanesFor(1920, 1080, 4, 8, true)).toBe(1)
    expect(lanesFor(1920, 1080, 12, 16, true)).toBe(2)
  })
})

describe('avcCodec', () => {
  it('names the lowest level that fits', () => {
    expect(avcCodec(1920, 1080, 30, 7e6)).toBe('avc1.640028')
    expect(avcCodec(1920, 1080, 60, 15e6)).toBe('avc1.64002a')
    expect(avcCodec(1080, 1920, 60, 15e6)).toBe('avc1.64002a')
    expect(avcCodec(3840, 2160, 60, 60e6)).toBe('avc1.640034')
  })
})
