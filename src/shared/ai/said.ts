import type { CaptionSegment, CaptionWord, TimeRange } from '../recording/types'

/** What an AI program does with what was said, by the lines it read instead of by times. */

/** what stays before a word and after one; the times of words are only good to about a tenth of a second */
const BEFORE_SEC = 0.1
const AFTER_SEC = 0.15
/** a longer pause may be there to show something, so it stays */
const PAUSE_SEC = 1

const wordsOf = (s: CaptionSegment): CaptionWord[] => (s.words && s.words.length > 0 ? s.words : [{ text: s.text, startSec: s.startSec, endSec: s.endSec }])

/** The parts to cut so that these lines are gone and the words around them stay whole. Lines that follow each other are one part. */
export function partsSaid(segments: readonly CaptionSegment[], ids: ReadonlySet<string>, durationSec: number): TimeRange[] {
  const all = [...segments].sort((a, b) => a.startSec - b.startSec)
  const out: TimeRange[] = []
  for (let i = 0; i < all.length; i++) {
    if (!ids.has(all[i]!.id)) continue
    const first = i
    while (i + 1 < all.length && ids.has(all[i + 1]!.id)) i++
    const [before, after] = [all[first - 1], all[i + 1]]
    const from = wordsOf(all[first]!)[0]!.startSec
    const to = wordsOf(all[i]!).at(-1)!.endSec
    const last = before ? wordsOf(before).at(-1)!.endSec + AFTER_SEC : 0
    const next = after ? wordsOf(after)[0]!.startSec - BEFORE_SEC : durationSec
    // short pauses go along, or two would follow each other
    out.push({
      start: Math.min(from, from - last <= PAUSE_SEC ? last : from - BEFORE_SEC),
      end: Math.max(to, next - to <= PAUSE_SEC ? next : to + AFTER_SEC)
    })
  }
  return out.filter((r) => r.end > r.start)
}

const bare = (w: string): string => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

/** Every place of the text where these words stand, whole words only, whatever is written large or small. Signs around them stay. */
export function replaceWords(text: string, find: string, by: string): { text: string; times: number } {
  const wanted = find.trim().split(/\s+/).map(bare)
  const words = text.trim().split(/\s+/)
  const out: string[] = []
  let times = 0
  for (let i = 0; i < words.length; i++) {
    if (!wanted[0] || !wanted.every((w, k) => words[i + k] !== undefined && bare(words[i + k]!) === w)) {
      out.push(words[i]!)
      continue
    }
    const [first, last] = [words[i]!, words[i + wanted.length - 1]!]
    const lead = /^[^\p{L}\p{N}]*/u.exec(first)![0]
    const tail = /[^\p{L}\p{N}]*$/u.exec(last)![0]
    if (by.trim()) out.push(`${lead}${by.trim()}${tail}`)
    times++
    i += wanted.length - 1
  }
  return { text: out.join(' '), times }
}
