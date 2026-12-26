import { describe, expect, it, vi } from 'vitest'
import { takenAt, watchFirstPicture } from './firstPicture'

describe('when the first picture was taken', () => {
  it('takes the way from the camera off', () => {
    expect(takenAt(10_000, 5_080, 5_000)).toBe(9_920)
  })
  it('does not believe a stamp from another clock', () => {
    expect(takenAt(10_000, 5_080, 12)).toBe(10_000)
    expect(takenAt(10_000, 5_080, 9_999)).toBe(10_000)
    expect(takenAt(10_000, NaN, 5_000)).toBe(10_000)
  })
  it('waits for the first picture after the recorder was started, not for the start event', async () => {
    let now = 0
    const waiting: Array<(v: unknown) => void> = []
    const stop = vi.fn()
    vi.stubGlobal('MediaStreamTrackProcessor', class {
      readable = { getReader: () => ({ read: () => new Promise((r) => waiting.push(r)), cancel: () => Promise.resolve() }) }
    })
    const picture = async (at: number): Promise<void> => {
      now = at
      waiting.shift()!({ done: false, value: { timestamp: (at - 30) * 1000, close: () => undefined } })
      await new Promise((r) => setTimeout(r))
    }
    const first = watchFirstPicture({ clone: () => ({ stop }) } as unknown as MediaStreamTrack, () => now + 1_000_000, () => now)
    await picture(40)
    await picture(107)
    now = 120
    first.begin()
    await picture(174)
    expect(await first.taken).toBe(1_000_144)
    expect(stop).toHaveBeenCalledOnce() // or the light of the camera would stay on
    vi.unstubAllGlobals()
  })
  it('says so when it cannot tell', async () => {
    expect(await watchFirstPicture({} as MediaStreamTrack, () => 0, () => 0).taken).toBeNull()
  })
})
