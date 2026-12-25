import { describe, expect, it } from 'vitest'
import type { CaptionWord } from '../recording/types'
import { clearOfPauses, settleWords } from './settle'
import { longPauses } from './speechOnly'

const word = (text: string, startSec: number, endSec: number): CaptionWord => ({ text, startSec, endSec })
const round = (all: CaptionWord[]) => all.map((w) => [w.text, Math.round(w.startSec * 100) / 100, Math.round(w.endSec * 100) / 100])

describe('settleWords', () => {
  it('takes the pause out of the word after it', () => {
    // as whisper.cpp really wrote it: "Anyway," begins at 8.68, not at 8.00
    const heard = [word('plating', 6.28, 6.98), word('whiplashes.', 6.98, 8), word('Anyway,', 8, 8.58), word('he', 8.58, 8.73), word('would', 8.73, 9.1)]
    const now = settleWords(heard, [{ start: 7.95, end: 8.68 }])
    expect(now[1]!.endSec).toBeCloseTo(7.95)
    expect(now[2]!.startSec).toBeCloseTo(8.68)
    expect(now.at(-1)!.endSec).toBeCloseTo(9.1)
    for (let i = 1; i < now.length; i++) expect(now[i]!.startSec).toBeGreaterThanOrEqual(now[i - 1]!.endSec - 1e-9)
  })
  it('prefers the end of a sentence to a word next to the pause', () => {
    const heard = [word('Good', 1, 1.5), word('day.', 1.5, 2), word('So', 2, 2.3), word('now', 2.3, 2.6), word('go', 2.6, 3.4)]
    expect(round(settleWords(heard, [{ start: 2.15, end: 2.6 }]))[2]).toEqual(['So', 2.6, 2.77])
  })
  it('moves the first word behind the silence at the beginning, and the last before the one at the end', () => {
    const now = settleWords([word('Hello', 0, 0.9), word('there.', 0.9, 2.4)], [{ start: 0, end: 0.5 }, { start: 1.6, end: 2.6 }])
    expect(now[0]!.startSec).toBeCloseTo(0.5)
    expect(now[1]!.endSec).toBeCloseTo(1.6)
  })
  it('leaves words alone that fit, and pauses that fit nowhere', () => {
    const heard = [word('a', 1, 2), word('b', 2, 6), word('c', 6, 7)]
    expect(settleWords(heard, [])).toEqual(heard)
    expect(round(settleWords(heard, [{ start: 3.8, end: 4.1 }]))).toEqual(round(heard))
    expect(settleWords([], [{ start: 1, end: 2 }])).toEqual([])
  })
})

describe('longPauses', () => {
  it('takes out silence at both ends and all but a second of the others', () => {
    const cuts = longPauses([{ start: 0, end: 30 }, { start: 40, end: 40.9 }, { start: 50, end: 55 }, { start: 58, end: 60 }], 60)
    expect(cuts).toEqual([{ start: 0, end: 29.5 }, { start: 50.5, end: 54.5 }, { start: 58.5, end: 60 }])
  })
})

describe('clearOfPauses', () => {
  const w = (text: string, startSec: number, endSec: number) => ({ text, startSec, endSec })
  const times = (words: Array<{ startSec: number; endSec: number }>): number[][] => words.map((x) => [x.startSec, x.endSec].map((t) => Math.round(t * 100) / 100))
  it('takes words out of a pause, and leaves the others where they are', () => {
    expect(times(clearOfPauses([w('done', 0.5, 1.2), w('there', 2.8, 3.3), w('was', 3.3, 3.5)], [{ start: 1, end: 3 }]))).toEqual([[0.5, 1], [3, 3.3], [3.3, 3.5]])
  })
  it('puts a word that lies in the pause right after it, and pushes the next one along', () => {
    expect(times(clearOfPauses([w('before', 0.2, 0.9), w('there', 2, 2.3), w('had', 2.9, 3.1), w('been', 3.6, 3.8)], [{ start: 1, end: 3 }]))).toEqual([[0.2, 0.9], [3, 3.3], [3.3, 3.4], [3.6, 3.8]])
  })
  it('does not take a word apart that a short pause is in', () => {
    expect(times(clearOfPauses([w('backpack', 1, 2)], [{ start: 1.4, end: 1.6 }]))).toEqual([[1, 2]])
  })
})
