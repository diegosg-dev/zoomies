import type { CaptionWord, TimeRange } from '../recording/types'

/**
 * Mistakes that cut themselves out: a sentence that is begun, dropped and said again. Only the last take
 * stays. A pure decision, words in, cuts out, and a careful one: what is not clearly a new attempt stays,
 * because a repeat that is left in is easy to cut, and one that was meant and is missing is a broken video.
 */

/** an attempt this short is as likely a way of speaking ("very, very good") */
const FEWEST = 3
/** as many when nothing else says that it was dropped */
const FEWEST_FLUENT = 5
/** nobody goes further back than this */
const MOST_WORDS = 40
const LONGEST_SEC = 25
/** taking a breath before saying it again */
const PAUSE_SEC = 0.3
/** no word lasts this long: there is a pause in it that background noise hides */
const STRETCHED_SEC = 1
/** room that stays before the words, so that none is clipped */
const ROOM_SEC = 0.1

/** what people say between two attempts, not a part of either */
const ASIDE = new Set(
  ('sorry no nope wait um uh uhm hmm er ah oh ok okay again actually well right so let me us lets try start over that redo one more time i mean ' +
   'sorry entschuldigung nein nochmal noch mal äh ähm moment stopp also perdón no espera otra vez eh').split(' ')
)
const MOST_ASIDE = 8
/** at least one of these has to be there, or the words between belong to the sentence */
const TAKES_BACK = new Set('sorry wait again redo over actually entschuldigung nochmal moment stopp perdón espera'.split(' '))

interface Spoken {
  /** without case and punctuation */
  key: string
  /** broken off: "the bu-", "the…" */
  broken: boolean
  /** the sentence ends here */
  ends: boolean
  start: number
  end: number
}

const spoken = (w: CaptionWord): Spoken => ({
  key: w.text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, ''),
  broken: /(-|–|—|…|\.\.\.)["'”»)]*$/.test(w.text.trim()),
  ends: /[.?!]["'”»)]*$/.test(w.text.trim()) && !/\.\.\.$/.test(w.text.trim()),
  start: w.startSec, end: w.endSec
})

/** Misheard by a letter is still the same word. */
function same(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y
}

/** Whether the words from `i` to before `k` are an attempt at what begins at `j`. */
function isAttempt(w: Spoken[], i: number, k: number, j: number): boolean {
  const n = k - i
  if (n < 2 || j + n > w.length + 1) return false
  const last = w[k - 1]!
  let wrong = 0
  for (let q = 0; q < n - 1; q++) {
    if (same(w[i + q]!.key, w[j + q]!.key)) continue
    // one word heard differently in a long attempt; never the first, which says what it is an attempt at
    if (q === 0 || n < 8 || ++wrong > 1) return false
  }
  const again = w[j + n - 1]
  const whole = again !== undefined && same(last.key, again.key)
  // "the but-" and then "the button"; "save the-" and then something else
  const begun = again !== undefined && last.key.length > 0 && again.key.startsWith(last.key)
  if (!whole && !begun && !last.broken) return false
  const pause = w[j]!.start - last.end >= PAUSE_SEC || last.end - last.start >= STRETCHED_SEC
  const aside = j > k
  if (last.broken || aside) return n >= FEWEST || (n === 2 && last.broken && whole)
  // said completely, twice: a new take, or something meant ("never again. Never again.")
  if (whole && last.ends) return n >= FEWEST_FLUENT && (pause || n >= 2 * FEWEST_FLUENT)
  return n >= (pause ? FEWEST : FEWEST_FLUENT)
}

/** Where the words that take something back begin, when `j` comes right after them; `j` = there are none. */
function asideBefore(w: Spoken[], j: number): number {
  let k = j
  while (k > 0 && j - k < MOST_ASIDE && ASIDE.has(w[k - 1]!.key)) k--
  return w.slice(k, j).some((x) => TAKES_BACK.has(x.key)) ? k : j
}

/** The attempts that were dropped, in seconds of the recording. */
export function findRepeats(words: CaptionWord[]): TimeRange[] {
  const all = words.map(spoken).filter((w) => w.key.length > 0).sort((a, b) => a.start - b.start)
  /** what is still in; dropping one attempt brings an earlier one next to the last */
  let left = all
  const out: TimeRange[] = []
  for (let found = true; found; ) {
    found = false
    search: for (let j = left.length - 1; j >= 2; j--) {
      const aside = asideBefore(left, j)
      for (const k of aside === j ? [j] : [aside, j]) {
        // the longest attempt first: with "I want I want to go. I want to go" only one is right
        for (let i = Math.max(0, k - MOST_WORDS); i <= k - 2; i++) {
          if (left[j]!.start - left[i]!.start > LONGEST_SEC || !isAttempt(left, i, k, j)) continue
          const before = left[i - 1]
          const room = Math.max(0, Math.min(ROOM_SEC, before ? (left[i]!.start - before.end) / 2 : ROOM_SEC, (left[j]!.start - left[j - 1]!.end) / 2))
          out.push({ start: Math.max(0, left[i]!.start - room), end: left[j]!.start - room })
          left = [...left.slice(0, i), ...left.slice(j)]
          found = true
          break search
        }
      }
    }
  }
  // attempts within one another, and one right after the other, are a single cut
  const sorted = out.sort((a, b) => a.start - b.start)
  const joined: TimeRange[] = []
  for (const r of sorted) {
    const last = joined.at(-1)
    if (last && r.start <= last.end + 0.02) last.end = Math.max(last.end, r.end)
    else joined.push({ ...r })
  }
  return joined
}
