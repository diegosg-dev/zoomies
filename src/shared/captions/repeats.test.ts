import { describe, expect, it } from 'vitest'
import type { CaptionWord } from '../recording/types'
import { effectiveCuts, restoreRange } from '../edit/cuts'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { applyTranscription, captionStateAt } from './captions'
import { findRepeats } from './repeats'
import { mulberry32 } from '../generator/prng'

/** 0.3 s for every word and 0.05 s between them; "|" is a pause of 0.6 s */
const say = (text: string): CaptionWord[] => {
  let t = 1
  return text.split(/\s+/).flatMap((w) => {
    if (w === '|') {
      t += 0.6
      return []
    }
    t += 0.35
    return [{ text: w, startSec: t - 0.35, endSec: t - 0.05 }]
  })
}
/** what is still heard */
const kept = (text: string): string => {
  const words = say(text)
  const cuts = findRepeats(words)
  for (const w of words) for (const c of cuts) {
    const inside = Math.min(w.endSec, c.end) - Math.max(w.startSec, c.start)
    expect(inside <= 1e-9 || inside >= w.endSec - w.startSec - 1e-9, `"${w.text}" is clipped`).toBe(true)
  }
  return words.filter((w) => !cuts.some((c) => w.startSec >= c.start && w.endSec <= c.end)).map((w) => w.text).join(' ')
}

describe('findRepeats', () => {
  it.each([
    ['begun and said again', 'Hello. Now we open the | Now we open the settings and look.', 'Hello. Now we open the settings and look.'],
    ['broken off within a word', 'You click the bu- you click the button here.', 'you click the button here.'],
    ['broken off, then another word', 'Then we choose the red— then we choose the blue one.', 'then we choose the blue one.'],
    ['a whole sentence twice', 'Here is how you save a file. | Here is how you save a file. Good.', 'Here is how you save a file. Good.'],
    ['three attempts', 'So this is | so this is the | so this is the new editor.', 'so this is the new editor.'],
    ['a long attempt, a short one, the last', 'We click on the blue button and | we click on | we click on the blue button and save.', 'we click on the blue button and save.'],
    ['words that take it back', 'Next you need the old version, no sorry, next you need the old version of Node.', 'next you need the old version of Node.'],
    ['misheard by a letter', 'Open the settings for your projet | open the settings for your project now.', 'open the settings for your project now.'],
    ['in other words after "sorry"', 'It is quick. Now we also offer the smart search which is the best um way. | Sorry. | And we also offer smart search for files.', 'It is quick. And we also offer smart search for files.'],
    ['the same, split by a full stop', 'Good. Then the export makes a file. For you. | Oh sorry. | The export makes a small file.', 'Good. The export makes a small file.'],
    ['without a pause, but long', 'I think that we should I think that we should go.', 'I think that we should go.']
  ])('keeps the last take: %s', (_name, text, result) => expect(kept(text)).toBe(result))

  it.each([
    'It is very very good, really really good.',
    'No no no, not that one.',
    'I want to be fast, I want to be good.',
    'I want it to be fast. | I want it to be simple. | I want it to be free.',
    'Never again. | Never again.',
    'Step one is easy. | Step two is easy.',
    'You can open it here, or you can open it there.',
    'First you open the file and read it. | Then you open the file and write it.',
    'We love it. Do we love it? We love it.',
    'If it works it works.',
    'The more you use it the more you like it.',
    'What is it for? | What is it made of?',
    'Click it again and again and again.',
    'We were late. | Sorry. | Now we look at the settings.',
    'You can say sorry. | You can also send flowers.',
    'The button is on the left side. | Sorry about the noise. | The wind is strong today.',
    ''
  ])('leaves what was meant: %s', (text) => expect(kept(text)).toBe(text.replaceAll('| ', '')))

  it('leaves the pause before the attempt and cuts the one after it', () => {
    const words = say('Fine. | So we open the | so we open the door.')
    const [cut] = findRepeats(words)
    expect(cut!.start).toBeCloseTo(words[1]!.startSec - 0.1)
    expect(cut!.end).toBeCloseTo(words[5]!.startSec - 0.1)
  })

  it('takes a word that lasts for seconds for a pause', () => {
    const words = say('Ein Kurs deckt, ein Kurs deckt alles.')
    expect(findRepeats(words)).toEqual([])
    words.slice(3).forEach((w) => { w.startSec += 3; w.endSec += 3 })
    words[2]!.endSec = words[3]!.startSec
    expect(findRepeats(words)).toHaveLength(1)
  })

  it('is quick with an hour of talking', () => {
    const many = Array.from({ length: 9000 }, (_, i) => `w${(i * 7919) % 613}`).join(' ')
    const began = performance.now()
    findRepeats(say(many))
    expect(performance.now() - began).toBeLessThan(1500)
  })
})

describe('captions of a recording with repeats', () => {
  const words = say('Fine. | So we open the | so we open the door and go in.')
  const project = applyTranscription(defaultProjectFile(), words, 12)

  it('never show words that were cut out', () => {
    const cuts = effectiveCuts([], project, 12)
    expect(cuts).toHaveLength(1)
    for (let t = 0; t < 12; t += 1 / 60) {
      if (cuts.some((c) => t >= c.start && t < c.end)) continue
      const text = captionStateAt(project.captions, t)?.lines.map((l) => l.text).join(' ') ?? ''
      expect(text, `${t}`).not.toMatch(/^So we open the$/)
    }
  })
  it('come back with the attempt, and repeats can be left in', () => {
    const [cut] = effectiveCuts([], project, 12)
    expect(effectiveCuts([], restoreRange(project, [], cut!), 12)).toEqual([])
    expect(effectiveCuts([], { ...project, cutRepeats: false }, 12)).toEqual([])
    expect(sanitizeProject(project).captions!.repeats).toEqual(project.captions!.repeats)
  })
  it('are found anew when captions are made again', () => {
    expect(applyTranscription(project, say('Just this.'), 12).captions!.repeats).toBeUndefined()
  })
})

describe('any mixture of attempts', () => {
  it('is searched to the end: what is left has no attempt in it any more', () => {
    const rnd = mulberry32(11)
    const some = 'now we open the settings and press this button to search inside every folder there'.split(' ')
    let cut = 0
    for (let round = 0; round < 200; round++) {
      const said: CaptionWord[] = []
      let t = 1
      const speak = (text: string): void => {
        said.push({ text, startSec: t, endSec: t + 0.3 })
        t += 0.35
      }
      while (said.length < 80) {
        if (said.length > 8 && rnd() < 0.3) {
          const n = 4 + Math.floor(rnd() * 5)
          for (const w of said.slice(-n)) speak(w.text)
        } else speak(some[Math.floor(rnd() * some.length)]!)
      }
      const cuts = findRepeats(said)
      cut += cuts.length
      // times stay, so only what the search itself has overlooked can be found now
      expect(findRepeats(said.filter((w) => !cuts.some((c) => w.startSec >= c.start && w.startSec < c.end)))).toEqual([])
    }
    expect(cut).toBeGreaterThan(200)
  })
})
