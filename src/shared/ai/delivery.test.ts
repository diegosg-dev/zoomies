import { expect, it } from 'vitest'
import { deliveryOf } from './delivery'

const spoken = (id: string, start: number, times: number[], text: string) => {
  const words = text.split(' ').map((t, i) => ({ text: t, startSec: start + times[i]!, endSec: start + times[i]! + 0.4 }))
  return { id, startSec: start, endSec: words.at(-1)!.endSec, text, words }
}
const steady = [0, 0.5, 1, 1.5, 2]

it('tells pace, pauses, hesitation and loudness against what is usual', () => {
  const levels = Array.from({ length: 300 }, (_, i) => (i >= 200 ? -32 : i >= 50 ? -20 : -80))
  const { usual, lines } = deliveryOf(
    [spoken('a', 5, steady, 'one two three four five'), spoken('b', 10, [0, 0.5, 2.4, 2.9, 3.4], 'and here I was stuck'), spoken('c', 20, steady, 'this one was quite low')],
    { levels, timeOf: (i) => i / 10 }
  )
  expect(usual.words_per_second).toBeCloseTo(2.5, 1)
  expect(lines).toMatchObject([{ id: 'a', loudness: 0, pause_before: 5 }, { id: 'b', hesitates: 1.5, pause_before: 2.6 }, { id: 'c', loudness: -12 }])
  expect(lines[0]).not.toHaveProperty('hesitates')
})

it('works without sound, and for a part only', () => {
  const { lines } = deliveryOf([spoken('a', 5, steady, 'one two three four five'), spoken('b', 10, steady, 'six seven eight nine ten')], null, { from: 9 })
  expect(lines).toMatchObject([{ id: 'b', loudness: null }])
})
