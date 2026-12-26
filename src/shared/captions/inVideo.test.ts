import { describe, expect, it } from 'vitest'
import type { CaptionSegment } from '../recording/types'
import { captionsInVideo } from './captions'

const seg = (id: string, from: number, text: string): CaptionSegment => {
  const words = text.split(' ').map((w, i) => ({ text: w, startSec: from + i * 0.4, endSec: from + i * 0.4 + 0.3 }))
  return { id, startSec: from - 0.05, endSec: words.at(-1)!.endSec + 0.1, text, words }
}
const all = [seg('a', 1, 'we open the file'), seg('b', 3, 'and then we save'), seg('c', 5, 'it on the disk')]
const read = (cuts: Array<{ start: number; end: number }>): string[] => captionsInVideo(all, cuts).map((s) => s.text)

describe('captionsInVideo', () => {
  it('shows no word that is cut, and leaves the recording as it is', () => {
    expect(read([])).toEqual(all.map((s) => s.text))
    expect(read([{ start: 1.75, end: 3.35 }])).toEqual(['we open', 'then we save', 'it on the disk'])
    expect(read([{ start: 2.9, end: 4.8 }])).toEqual(['we open the file', 'it on the disk'])
    expect(all[0]!.text).toBe('we open the file')
  })

  it('does not flash a single word', () => {
    expect(read([{ start: 1.35, end: 2.95 }])).toEqual(['we and then we save', 'it on the disk'])
  })

  it('keeps text written by hand', () => {
    const own: CaptionSegment = { id: 'x', startSec: 1, endSec: 3, text: 'My own words', words: null }
    expect(captionsInVideo([own], [{ start: 1.5, end: 2 }])).toEqual([own])
    expect(captionsInVideo([own], [{ start: 0.5, end: 3.1 }])).toEqual([])
  })
})
