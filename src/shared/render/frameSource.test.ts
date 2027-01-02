import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { ChunkQueue } from './frameSource'

/** a stream that yields the given buffers as chunks */
const streamOf = (chunks: Buffer[]): Readable =>
  Readable.from(
    (async function* () {
      for (const c of chunks) yield c
    })()
  )

describe('ChunkQueue', () => {
  it('reads exact sizes across chunk boundaries', async () => {
    const q = new ChunkQueue(streamOf([Buffer.from([1, 2]), Buffer.from([3, 4, 5]), Buffer.from([6])]))
    expect([...(await q.readExactly(3))!]).toEqual([1, 2, 3])
    expect([...(await q.readExactly(2))!]).toEqual([4, 5])
    expect([...(await q.readExactly(1))!]).toEqual([6])
    expect(await q.readExactly(1)).toBeNull() // stream ended
  })

  it('handles frames larger than a single chunk', async () => {
    const big = Buffer.alloc(1000, 7)
    const q = new ChunkQueue(streamOf([big.subarray(0, 300), big.subarray(300, 700), big.subarray(700)]))
    const out = await q.readExactly(1000)
    expect(out).not.toBeNull()
    expect(out!.every((b) => b === 7)).toBe(true)
  })

  it('skips forward and then reads', async () => {
    const q = new ChunkQueue(streamOf([Buffer.from([1, 2, 3, 4, 5, 6])]))
    expect(await q.skip(4)).toBe(true)
    expect([...(await q.readExactly(2))!]).toEqual([5, 6])
  })

  it('skip fails cleanly at end of stream', async () => {
    const q = new ChunkQueue(streamOf([Buffer.from([1, 2])]))
    expect(await q.skip(5)).toBe(false)
  })

  it('readExactly(0) returns an empty buffer', async () => {
    const q = new ChunkQueue(streamOf([]))
    expect((await q.readExactly(0))!.length).toBe(0)
  })

  it('readInto writes directly into caller buffer across chunks', async () => {
    const q = new ChunkQueue(streamOf([Buffer.from([10, 20]), Buffer.from([30, 40, 50])]))
    const out = Buffer.alloc(4)
    expect(await q.readInto(out, 4)).toBe(true)
    expect([...out]).toEqual([10, 20, 30, 40])
    expect(await q.readInto(out, 4)).toBe(false)
  })
})
