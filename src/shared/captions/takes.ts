import type { CaptionWord, TimeRange } from '../recording/types'

/**
 * Sentences that were said more than once, however far apart. repeats.ts cuts the obvious ones by itself and is
 * careful; this only points them out, for somebody who can judge which take is the good one.
 */

/** a pause this long ends a sentence, with or without a full stop */
const PAUSE_SEC = 0.7
const MOST_WORDS = 40
/** shorter ones are said again all the time: "and then I click here" */
const FEWEST = 5
/** share of the words of the shorter one that comes again in the same order */
const ALIKE = 0.75
/** the longer one may go on, but is still about the same */
const MOST_LONGER = 2.5
const MOST_FOUND = 40

export interface Said extends TimeRange {
  text: string
}
export interface SaidTwice {
  first: Said
  again: Said
}

const key = (text: string): string => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')

/** What was said, sentence by sentence. */
export function sentencesOf(words: CaptionWord[]): Array<Said & { keys: string[] }> {
  const out: Array<Said & { keys: string[] }> = []
  let ended = true
  for (const w of [...words].sort((a, b) => a.startSec - b.startSec)) {
    const last = out.at(-1)
    const k = key(w.text)
    if (!last || ended || w.startSec - last.end > PAUSE_SEC || last.keys.length >= MOST_WORDS) out.push({ start: w.startSec, end: w.endSec, text: w.text, keys: k ? [k] : [] })
    else {
      last.end = Math.max(last.end, w.endSec)
      last.text += ` ${w.text}`
      if (k) last.keys.push(k)
    }
    ended = /[.?!]["'”»)]*$/.test(w.text.trim()) && !/\.\.\.$/.test(w.text.trim())
  }
  return out
}

/** How many words they have in common in the same order. */
function inOrder(a: string[], b: string[]): number {
  const m = b.length
  let prev = new Uint16Array(m + 1)
  let curr = new Uint16Array(m + 1)
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    curr[0] = 0
    for (let j = 0; j < m; j++) {
      curr[j + 1] = x === b[j] ? prev[j]! + 1 : prev[j + 1]! > curr[j]! ? prev[j + 1]! : curr[j]!
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }
  return prev[m]!
}

/** `words`: only those that are still in the video. */
export function saidTwice(words: CaptionWord[]): SaidTwice[] {
  const all = sentencesOf(words).filter((s) => s.keys.length >= FEWEST)
  const bags = all.map((s) => new Set(s.keys))
  const plain = ({ start, end, text }: Said): Said => ({ start, end, text })
  const out: SaidTwice[] = []
  for (let i = 0; i < all.length && out.length < MOST_FOUND; i++) {
    // the next time it was said is enough: three takes are two pairs
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i]!, all[j]!]
      const [few, many] = a.keys.length <= b.keys.length ? [a, b] : [b, a]
      if (many.keys.length > few.keys.length * MOST_LONGER) continue
      const other = many === a ? bags[i]! : bags[j]!
      if (few.keys.filter((k) => other.has(k)).length < ALIKE * few.keys.length || inOrder(few.keys, many.keys) < ALIKE * few.keys.length) continue
      out.push({ first: plain(a), again: plain(b) })
      break
    }
  }
  return out
}
