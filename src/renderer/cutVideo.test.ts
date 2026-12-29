import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../shared/audio/silence'
import { nextStart } from '../shared/edit/cuts'
import { CutVideo, type Clip } from './cutVideo'

/** A video element with a clock of our own, whose jumps take `seekSec`. */
class FakeClip implements Clip {
  duration = 60
  paused = true
  playbackRate = 1
  readyState = 4
  jumps = 0
  private at = 0
  private left = 0
  constructor(private readonly seekSec: number) {}
  get currentTime(): number { return this.at }
  set currentTime(t: number) {
    this.at = t
    this.left = this.seekSec
    this.jumps++
  }
  get seeking(): boolean { return this.left > 0 }
  pause(): void { this.paused = true }
  async play(): Promise<void> { this.paused = false }
  pass(sec: number): void {
    if (this.left > 0) this.left -= sec
    else if (!this.paused) this.at += sec * this.playbackRate
  }
}

/** Play a video with cuts; how many refreshes had no moving picture, or one that was far off. */
async function play(cuts: { start: number; end: number }[], seekSec: number, sec: number, stall?: { from: number; to: number }, speeds: { start: number; end: number; rate: number }[] = []) {
  const map = makeTimelineMap(cuts, 60, speeds)
  const clips = [new FakeClip(seekSec)]
  let now = 0
  const video = new CutVideo(clips[0]!, async () => (clips.push(new FakeClip(seekSec)), clips[1]!), () => now * 1000)
  let still = 0
  let off = 0
  for (; now < sec; now += 1 / 60) {
    const old = map.toOld(now)
    const pace = speeds.find((s) => old >= s.start && old < s.end)?.rate ?? 1
    video.steer(old, pace)
    video.prepare(nextStart(map, old))
    await Promise.resolve()
    if (video.current.seeking) still++
    if (Math.abs(video.current.currentTime - old) > 0.1 * pace) off++
    if (stall && now >= stall.from && now < stall.to) continue
    for (const c of clips) c.pass(1 / 60)
  }
  return { still, off, jumps: clips.reduce((n, c) => n + c.jumps, 0), clips, video }
}

describe('CutVideo', () => {
  const cuts = [{ start: 2, end: 4 }, { start: 6, end: 6.5 }, { start: 9, end: 20 }]

  it('goes over cuts without standing still, even when a jump takes a second', async () => {
    for (const seekSec of [0.05, 1]) {
      const r = await play(cuts, seekSec, 12)
      expect(r.still).toBe(0)
      expect(r.off).toBe(0)
      expect(r.jumps).toBe(3) // only the copy behind the scenes
    }
  })

  it('opens no second copy for a video without cuts', async () => {
    const r = await play([], 0.1, 5)
    expect(r.clips).toHaveLength(1)
    expect(r.jumps).toBe(0)
  })

  it('makes up for a hiccup by playing faster, not by jumping', async () => {
    const r = await play([], 1, 10, { from: 3, to: 3.3 })
    expect(r.jumps).toBe(0)
    expect(Math.abs(r.video.current.currentTime - 10)).toBeLessThan(0.1)
    expect(r.video.current.playbackRate).toBe(1)
  })

  it('jumps once after a long hiccup and is there again', async () => {
    const r = await play([], 0.8, 12, { from: 3, to: 5 })
    expect(r.jumps).toBeLessThanOrEqual(2)
    expect(Math.abs(r.video.current.currentTime - 12)).toBeLessThan(0.1)
  })

  it('keeps up with a part that goes by faster, and is on time again after it', async () => {
    const r = await play([], 0.05, 20, undefined, [{ start: 5, end: 25, rate: 8 }])
    expect(r.jumps).toBeLessThanOrEqual(1)
    expect(r.off).toBeLessThan(12)
    expect(Math.abs(r.video.current.currentTime - (20 + 17.5))).toBeLessThan(0.1)
    expect(r.video.current.playbackRate).toBe(1)
  })

  it('holds the last picture at the end', async () => {
    const r = await play([], 0.05, 61)
    expect(r.video.current.paused).toBe(true)
    expect(r.video.current.currentTime).toBeGreaterThan(59.8)
  })

  it('has the second copy waiting before it is played', async () => {
    const clips = [new FakeClip(0)]
    const video = new CutVideo<FakeClip>(clips[0]!, async () => (clips.push(new FakeClip(0)), clips[1]!), () => 0)
    video.prepare(7)
    await Promise.resolve()
    await Promise.resolve()
    expect(clips[1]!.currentTime).toBe(7)
    expect(clips[1]!.paused).toBe(true)
  })

  it('goes on after being placed somewhere else', async () => {
    const clip = new FakeClip(0)
    const video = new CutVideo<FakeClip>(clip, async () => new FakeClip(0), () => 0)
    video.steer(1)
    video.place(30)
    expect(clip.paused).toBe(true)
    video.steer(30)
    expect(clip.paused).toBe(false)
    expect(clip.currentTime).toBe(30)
  })
})
