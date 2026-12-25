import { describe, expect, it } from 'vitest'
import { parseWav, wavHead } from './wav'

const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]
const text = (s: string): number[] => [...s].map((c) => c.charCodeAt(0))
const chunk = (name: string, body: number[], size = body.length): number[] => [...text(name), ...u32(size), ...body, ...(body.length & 1 ? [0] : [])]
const fmt = (bits = 16): number[] => chunk('fmt ', [1, 0, 2, 0, ...u32(48000), ...u32(192000), 4, 0, bits, 0])
const wav = (...chunks: number[][]): Uint8Array => new Uint8Array([...text('RIFF'), ...u32(0), ...text('WAVE'), ...chunks.flat()])

describe('parseWav', () => {
  it('finds the sound behind other chunks, also ones of odd length', () => {
    const f = wav(fmt(), chunk('LIST', [1, 2, 3]), chunk('data', new Array<number>(40).fill(7)))
    const w = parseWav(f, f.length)
    expect(w).toMatchObject({ channels: 2, sampleRate: 48000, frameBytes: 4, frames: 10 })
    expect(f[w.dataStart]).toBe(7)
  })

  it('trusts the file size over the size field of a streamed file', () => {
    const f = wav(fmt(), chunk('data', new Array<number>(8).fill(0), 0xffffffff))
    expect(parseWav(f, f.length).frames).toBe(2)
    expect(parseWav(f, f.length + 400).frames).toBe(102) // only the head was read
  })

  it('refuses what it cannot play', () => {
    expect(() => parseWav(new Uint8Array(100), 100)).toThrow('not a WAV')
    expect(() => parseWav(wav(fmt(24), chunk('data', [])), 60)).toThrow('16-bit')
    expect(() => parseWav(wav(fmt()), 60)).toThrow('no sound')
  })
})

it('writes a head that it can read', () => {
  const head = wavHead(2, 48000, 4000)
  expect(parseWav(head, 4044)).toEqual({ channels: 2, sampleRate: 48000, frameBytes: 4, dataStart: 44, frames: 1000 })
})
