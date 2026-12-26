import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DelayedVideo } from './delayed'

/** a picture that knows how often it was given back */
class Frame {
  closed = 0
  constructor(readonly timestamp: number) {}
  close(): void { this.closed++ }
}
let frames: Frame[] = []

class Decoder {
  state = 'configured'
  constructor(private readonly on: { output(f: Frame): void }) {}
  configure(): void {}
  decode(c: { timestamp: number }): void {
    const f = new Frame(c.timestamp)
    frames.push(f)
    this.on.output(f)
  }
  close(): void { this.state = 'closed' }
}

describe('DelayedVideo', () => {
  beforeEach(() => {
    frames = []
    vi.stubGlobal('VideoDecoder', Decoder)
    vi.stubGlobal('EncodedVideoChunk', class { timestamp: number; constructor(o: { timestamp: number }) { this.timestamp = o.timestamp } })
  })
  afterEach(() => vi.unstubAllGlobals())
  const add = (v: DelayedVideo, i: number, key = i === 0): void => v.add({ t: i / 60, key, data: new Uint8Array(1) })

  it('shows every moment its own picture and gives each one back exactly once', () => {
    const v = new DelayedVideo()
    for (let i = 0; i < 60; i++) add(v, i)
    // a second ahead all the time, so both queues are used far past the point where they are shortened
    for (let i = 0; i < 600; i++) {
      add(v, i + 60)
      expect(v.at(i / 60 + 1e-5)?.timestamp).toBe(Math.round((i / 60) * 1e6))
      expect(v.count).toBe(i + 1)
      expect(frames.filter((f) => f.closed === 0).length).toBeLessThan(8)
    }
    v.close()
    expect(frames.every((f) => f.closed === 1)).toBe(true)
    expect(v.frame).toBeNull()
  })
  it('catches up after a stall without showing or keeping an old picture', () => {
    const v = new DelayedVideo()
    for (let i = 0; i < 300; i++) add(v, i)
    expect(v.at(4)?.timestamp).toBe(4e6)
    expect(frames.filter((f) => f.closed === 0).length).toBeLessThan(8)
  })
  it('waits for a complete picture to begin with', () => {
    const v = new DelayedVideo()
    for (let i = 0; i < 10; i++) add(v, i, i === 5)
    expect(v.at(3 / 60)).toBeNull()
    expect(v.at(6.5 / 60)?.timestamp).toBe(100000)
  })
})
