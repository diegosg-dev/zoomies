import type { CaptionWord, TimeRange } from '../recording/types'

/**
 * The speech program knows which words were said, but only roughly when: it adds a pause to the word after
 * it, and spreads words over up to a second of silence. Where nobody speaks can be heard exactly, so the
 * pauses are matched with the gaps between words, and the words in between moved to where the voice is.
 */

/** a pause this far from every gap between words is within a word, such as before a loud consonant */
const FARTHEST_SEC = 0.6
/** a sentence is more likely to end at a pause than a word in its middle */
const ENDS_SEC = 0.25
const COMMA_SEC = 0.12
/** nobody suddenly talks this much faster or slower than the speech program thinks; then the match is wrong */
const FASTEST = 0.35
const SLOWEST = 2.5
const SHORTEST_SEC = 0.05

interface Anchor {
  /** the pause is before this word */
  word: number
  pause: TimeRange
  cost: number
}

export function settleWords(words: CaptionWord[], pauses: TimeRange[]): CaptionWord[] {
  if (words.length === 0) return words
  const costOf = (k: number, p: TimeRange): number => {
    const from = words[k - 1]?.endSec ?? words[0]!.startSec
    const to = words[k]?.startSec ?? from
    const far = Math.max(0, p.start - Math.max(from, to), Math.min(from, to) - p.end)
    const text = words[k - 1]?.text ?? '.'
    return far - (/[.?!…—–-]["'”»)]*$/.test(text) ? ENDS_SEC : /[,;:]["'”»)]*$/.test(text) ? COMMA_SEC : 0)
  }
  let anchors: Anchor[] = []
  let from = 0
  for (const pause of [...pauses].sort((a, b) => a.start - b.start)) {
    while (from < words.length && words[from]!.startSec < pause.start - 2) from++
    let best: Anchor | null = null
    for (let k = from; k <= words.length; k++) {
      if (k > from && words[k - 1]!.endSec > pause.end + 2) break
      const cost = costOf(k, pause)
      if (!best || cost < best.cost) best = { word: k, pause, cost }
    }
    if (!best || best.cost > FARTHEST_SEC - ENDS_SEC) continue
    const last = anchors.at(-1)
    if (last && last.word >= best.word) {
      if (last.cost <= best.cost) continue
      anchors.pop()
    }
    if ((anchors.at(-1)?.word ?? -1) < best.word) anchors.push(best)
  }

  /** the words from one pause to the next, and where the voice is between the two */
  const parts = (of: Anchor[]) => [null, ...of].map((a, i) => {
    const next = of[i] ?? null
    const [first, end] = [a?.word ?? 0, next?.word ?? words.length]
    if (first >= end) return null
    const old = { start: words[first]!.startSec, end: Math.max(words[end - 1]!.endSec, words[first]!.startSec + SHORTEST_SEC) }
    return { i, first, end, old, now: { start: a?.pause.end ?? old.start, end: next?.pause.start ?? old.end } }
  })
  for (let wrong = true; wrong; ) {
    wrong = false
    for (const p of parts(anchors)) {
      if (!p) continue
      const pace = (p.now.end - p.now.start) / (p.old.end - p.old.start)
      if ((pace >= FASTEST && pace <= SLOWEST) || (p.now.end - p.now.start > SHORTEST_SEC && p.end - p.first === 1)) continue
      const [a, b] = [anchors[p.i - 1], anchors[p.i]]
      const worse = !a || (b && b.cost > a.cost) ? b : a
      anchors = anchors.filter((x) => x !== worse)
      wrong = true
      break
    }
  }
  return parts(anchors).flatMap((p) => {
    if (!p) return []
    const pace = (p.now.end - p.now.start) / (p.old.end - p.old.start)
    const at = (t: number): number => p.now.start + (Math.min(p.old.end, Math.max(p.old.start, t)) - p.old.start) * pace
    return words.slice(p.first, p.end).map((w) => ({ ...w, startSec: at(w.startSec), endSec: Math.max(at(w.endSec), at(w.startSec) + 0.01) }))
  })
}

/**
 * For exact times: they need no matching, but no word reaches into a pause, where it can be heard that nobody
 * speaks. One that lies in it is the first after it: the program listens for a word before it comes.
 */
export function clearOfPauses(words: CaptionWord[], pauses: TimeRange[]): CaptionWord[] {
  const sorted = [...pauses].sort((a, b) => a.start - b.start)
  let from = 0
  /** a word that was moved pushes the next ones along */
  let free = 0
  return words.map((w) => {
    let { startSec, endSec } = w
    const sec = endSec - startSec
    while (from < sorted.length && sorted[from]!.end <= startSec) from++
    for (let i = from; i < sorted.length && sorted[i]!.start < endSec; i++) {
      const p = sorted[i]!
      if (p.start <= startSec) {
        startSec = p.end
        if (endSec <= p.end) endSec = p.end + sec
      } else if (p.end >= endSec) endSec = p.start
    }
    if (startSec < free) [startSec, endSec] = [free, Math.max(endSec, free + Math.min(sec, 0.1))]
    if (startSec > w.startSec) free = endSec
    return { ...w, startSec, endSec: Math.max(endSec, startSec + 0.01) }
  })
}
