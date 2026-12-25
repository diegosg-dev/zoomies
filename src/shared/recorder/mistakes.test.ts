import { describe, expect, it } from 'vitest'
import { mistakeCuts, mistakeIsCut } from './mistakes'

const pause = (start: number, end: number) => ({ start, end })

describe('the mistake key', () => {
  it('cuts from the pause before the attempt to the key', () => {
    expect(mistakeCuts([12], [pause(3, 4), pause(7, 8), pause(11.8, 13)])).toEqual([{ start: 7.88, end: 12 }])
  })
  it('does not take a short gap or a sigh for the beginning of the sentence', () => {
    // a breath of 0.2 s inside it, and a pause right before "oh no"
    expect(mistakeCuts([12], [pause(5, 6), pause(8, 8.2), pause(10.5, 11.2)])).toEqual([{ start: 5.88, end: 12 }])
  })
  it('takes the rest of the word along that was still being said', () => {
    expect(mistakeCuts([12], [pause(7, 8), pause(12.4, 13)])).toEqual([{ start: 7.88, end: 12.4 }])
    // already on the next sentence: that one stays
    expect(mistakeCuts([12], [pause(7, 8), pause(15, 16)])).toEqual([{ start: 7.88, end: 12 }])
  })
  it('keeps to its own attempt when there are several', () => {
    expect(mistakeCuts([10, 16], [pause(4, 5), pause(9.8, 11), pause(15.9, 17)])).toEqual([{ start: 4.88, end: 10 }, { start: 10.88, end: 16 }])
    expect(mistakeCuts([10, 16], [pause(4, 5)])).toEqual([{ start: 4.88, end: 10 }, { start: 10, end: 16 }])
  })
  it('goes back to where the video begins, and not into the countdown', () => {
    expect(mistakeCuts([8], [pause(1, 2)], 3)).toEqual([{ start: 3, end: 8 }])
  })
  it('leaves everything in when it is not clear how much was meant', () => {
    expect(mistakeCuts([50], [pause(1, 2)])).toEqual([null])
    expect(mistakeCuts([], [])).toEqual([])
  })
  it('knows whether an attempt is really out of the video', () => {
    expect(mistakeIsCut(12, { cuts: [{ start: 7.88, end: 12 }] })).toBe(true)
    expect(mistakeIsCut(12, { cuts: [{ start: 7.88, end: 12.4 }] })).toBe(true)
    expect(mistakeIsCut(12, {})).toBe(false)
    // one that is somewhere else, and one that only begins at the key
    expect(mistakeIsCut(12, { cuts: [{ start: 2, end: 5 }, { start: 12, end: 14 }] })).toBe(false)
    expect(mistakeIsCut(12, { trim: { start: 14, end: 60 } })).toBe(true)
    expect(mistakeIsCut(12, { trim: { start: 1, end: 60 } })).toBe(false)
  })
})
