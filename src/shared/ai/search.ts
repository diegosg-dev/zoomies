import type { CaptionSegment } from '../recording/types'

/** Finds what was said in recordings. */

export interface Found {
  /** seconds of the recording */
  start: number
  end: number
  text: string
}

const plain = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * Places where all of these words are said close together, in any order; several words in "quotes" have to follow each
 * other. The beginning of a word is enough, so that "zoom" finds "zooming". Lines are short, so neighbours count.
 */
export function searchIn(segments: readonly CaptionSegment[], ask: string): Found[] {
  const phrases = [...ask.matchAll(/"([^"]+)"/g)].map((m) => plain(m[1]!)).filter(Boolean)
  const wanted = [...phrases, ...plain(ask.replace(/"[^"]*"/g, ' ')).split(' ').filter(Boolean)].map((w) => ` ${w}`)
  if (wanted.length === 0) return []
  const lines = segments.map((s) => ` ${plain(s.text)}`)
  const out: Found[] = []
  let last = -1
  for (let i = 0; i < segments.length; i++) {
    if (i <= last) continue
    // alone, or together with the next one or two
    for (let n = 1; n <= 3 && i + n <= segments.length; n++) {
      const text = lines.slice(i, i + n).join('')
      if (!wanted.every((w) => text.includes(w))) continue
      // what the next lines have by themselves is found there
      if (n > 1 && wanted.every((w) => lines.slice(i + 1, i + n).join('').includes(w))) break
      const found = segments.slice(i, i + n)
      out.push({ start: found[0]!.startSec, end: found.at(-1)!.endSec, text: found.map((s) => s.text).join(' ') })
      last = i + n - 1
      break
    }
  }
  return out
}
