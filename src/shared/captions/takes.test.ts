import { describe, expect, it } from 'vitest'
import type { CaptionWord } from '../recording/types'
import { saidTwice, sentencesOf } from './takes'

const talk = (...all: Array<[number, string]>): CaptionWord[] => all.flatMap(([at, s]) => s.split(' ').map((text, i) => ({ text, startSec: at + i * 0.3, endSec: at + i * 0.3 + 0.28 })))

describe('sentences said more than once', () => {
  it('ends a sentence at a full stop or a pause', () => {
    expect(sentencesOf(talk([0, 'One two. Three four'], [5, 'five'])).map((s) => s.text)).toEqual(['One two.', 'Three four', 'five'])
  })
  it('finds a take that comes minutes later, also in slightly other words', () => {
    const found = saidTwice(talk([1, 'The new search opens with control and K.'], [60, 'Something else entirely happens in between here.'], [200, 'So the new search opens with control K.']))
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ first: { start: 1 }, again: { start: 200 } })
  })
  it('makes two pairs of three takes, and leaves short and different ones alone', () => {
    const s = 'This is how you install the program.'
    expect(saidTwice(talk([1, s], [20, s], [40, s])).map((f) => [f.first.start, f.again.start])).toEqual([[1, 20], [20, 40]])
    expect(saidTwice(talk([1, 'I click here.'], [9, 'I click here.'], [20, 'Now we open the settings of the app.'], [30, 'Then we close the window of the browser.']))).toEqual([])
  })
  it('is quick with an hour of talking', () => {
    const words = Array.from({ length: 9000 }, (_, i) => ({ text: `w${(i * 7919) % 900}${i % 10 === 9 ? '.' : ''}`, startSec: i * 0.4, endSec: i * 0.4 + 0.3 }))
    const began = performance.now()
    saidTwice(words)
    expect(performance.now() - began).toBeLessThan(3000)
  })
})
