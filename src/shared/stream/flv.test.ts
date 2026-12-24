import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { FlvParser, StreamClock, type FlvPacket } from './flv'

const stream = (): Uint8Array =>
  new Uint8Array(
    execFileSync(
      resolveFfmpegPath(),
      ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=1',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '15', '-pix_fmt', 'yuv420p', '-f', 'flv', 'pipe:1'],
      { maxBuffer: 1 << 26 }
    )
  )

describe('FlvParser', () => {
  it('reads every frame of a real FFmpeg stream, however it is chopped up', () => {
    const bytes = stream()
    const whole = new FlvParser().push(bytes)
    const pieces: FlvPacket[] = []
    const p = new FlvParser()
    for (let i = 0; i < bytes.length; i += 777) pieces.push(...p.push(bytes.slice(i, i + 777)))
    expect(pieces).toEqual(whole)

    const config = whole[0]!
    expect(config.kind === 'config' && config.codec).toMatch(/^avc1\.[0-9a-f]{6}$/)
    const frames = whole.filter((x) => x.kind === 'frame')
    expect(frames).toHaveLength(30)
    expect(frames.map((f) => f.key).filter(Boolean)).toHaveLength(2)
    expect(frames[29]!.ptsMs - frames[0]!.ptsMs).toBeCloseTo(967, -1)
  })

  it('keeps complete frames when the stream is cut off mid-write', () => {
    const bytes = stream()
    const frames = new FlvParser().push(bytes.slice(0, Math.floor(bytes.length / 2))).filter((x) => x.kind === 'frame')
    expect(frames.length).toBeGreaterThan(5)
  })

  it('rejects something that is not FLV', () => {
    expect(() => new FlvParser().push(new Uint8Array(20))).toThrow(/not an FLV/)
  })
})

describe('StreamClock', () => {
  it('is not fooled by frames that arrive late', () => {
    const c = new StreamClock(0.05)
    c.observe(0, 10.3) // slow start
    c.observe(100, 10.15) // on time: stream really started at 10.05
    expect(c.observe(200, 10.9)).toBeCloseTo(10.2)
  })
})
