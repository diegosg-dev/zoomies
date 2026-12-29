import { expect, it } from 'vitest'
import { searchIn } from './search'

const line = (startSec: number, text: string) => ({ id: `cap-${startSec}`, startSec, endSec: startSec + 2, text, words: null })
const all = [line(0, 'First we open the settings.'), line(2, 'There you can choose'), line(4, 'a café theme.'), line(6, 'Then we close the settings again.')]

it('finds words by their beginning, without accents, across neighbouring lines, and each place once', () => {
  expect(searchIn(all, 'setting').map((f) => f.start)).toEqual([0, 6])
  expect(searchIn(all, 'cafe choose')).toEqual([{ start: 2, end: 6, text: 'There you can choose a café theme.' }])
  expect(searchIn(all, 'ettings')).toEqual([])
  expect(searchIn(all, '"open the settings"').map((f) => f.start)).toEqual([0])
  expect(searchIn(all, '"settings the open"')).toEqual([])
  expect(searchIn(all, ' ?! ')).toEqual([])
})
