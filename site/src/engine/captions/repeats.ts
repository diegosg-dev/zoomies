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

/** said on its own after a sentence, only these say for certain that it was dropped */
const SORRY = new Set('sorry entschuldigung verzeihung perdón pardon'.split(' '))
/** the new sentence has to say the same thing: so many of its first words, in the same order ... */
const SAME_WORDS = 3
const FIRST_WORDS = 12
/** ... and so many of them long enough to mean something */
const TELLING = 2
const TELLING_LETTERS = 4
/** speech recognition may have split the dropped sentence with a full stop */
const MOST_SENTENCES = 2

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

const PLAIN_ASCII = /^[a-z0-9]+$/
const BROKEN_RE = /(-|–|—|…|\.\.\.)["'”»)]*$/
const ENDS_RE = /[.?!]["'”»)]*$/
const ELLIPSIS_END_RE = /\.\.\.$/
const NON_WORD_RE = /[^\p{L}\p{N}]/gu

const spoken = (w: CaptionWord): Spoken => {
  const raw = w.text.trim()
  const lower = raw.toLowerCase()
  if (PLAIN_ASCII.test(lower)) {
    return { key: lower, broken: false, ends: false, start: w.startSec, end: w.endSec }
  }
  return {
    key: lower.normalize('NFKC').replace(NON_WORD_RE, ''),
    broken: BROKEN_RE.test(raw),
    ends: ENDS_RE.test(raw) && !ELLIPSIS_END_RE.test(raw),
    start: w.startSec, end: w.endSec
  }
}

/** Misheard by a letter is still the same word (zero string allocations). */
function same(a: string, b: string): boolean {
  if (a === b) return true
  const la = a.length
  const lb = b.length
  if ((la < lb ? la : lb) < 5) return false
  const diff = la - lb
  if (diff > 1 || diff < -1) return false
  let i = 0
  const lim = la < lb ? la : lb
  while (i < lim && a.charCodeAt(i) === b.charCodeAt(i)) i++
  // Substitute (diff === 0), insert in b (diff === -1), or delete from a (diff === 1)
  let ia = diff === -1 ? i : i + 1
  let ib = diff === 1 ? i : i + 1
  while (ia < la && ib < lb) {
    if (a.charCodeAt(ia) !== b.charCodeAt(ib)) return false
    ia++
    ib++
  }
  return ia === la && ib === lb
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
  let tookBack = false
  while (k > 0 && j - k < MOST_ASIDE) {
    const key = w[k - 1]!.key
    if (!ASIDE.has(key)) break
    if (TAKES_BACK.has(key)) tookBack = true
    k--
  }
  return tookBack ? k : j
}

/** The words both have, in the same order. */
function common(a: Spoken[], b: Spoken[]): string[] {
  let before: string[][] = Array.from({ length: b.length + 1 }, () => [])
  for (const x of a) {
    const now: string[][] = [[]]
    b.forEach((y, j) => {
      now.push(same(x.key, y.key) ? [...before[j]!, y.key] : before[j + 1]!.length >= now[j]!.length ? before[j + 1]! : now[j]!)
    })
    before = now
  }
  return before[b.length]!
}

/** "..., which is the best, um, way. Sorry. And we also ...": where the sentence begins that "sorry" at `k` takes back and `j` says in other words. */
function takenBack(w: Spoken[], k: number, j: number): number | null {
  const next = w.slice(j, j + FIRST_WORDS)
  const end = next.findIndex((x) => x.ends)
  if (end >= 0) next.length = end + 1
  let sentences = 0
  for (let i = k - 1; i >= 0 && k - i <= MOST_WORDS && w[j]!.start - w[i]!.start <= LONGEST_SEC; i--) {
    if (i > 0 && !w[i - 1]!.ends) continue
    const both = common(w.slice(i, k), next)
    if (both.length >= SAME_WORDS && both.filter((x) => x.length >= TELLING_LETTERS).length >= TELLING) return i
    if (++sentences === MOST_SENTENCES) break
  }
  return null
}

/** The attempts that were dropped, in seconds of the recording. */
export function findRepeats(words: CaptionWord[]): TimeRange[] {
  const left = words.map(spoken).filter((w) => w.key.length > 0).sort((a, b) => a.start - b.start)
  const out: TimeRange[] = []
  let resume = left.length - 1
  while (resume >= 2) {
    let matched = false
    search: for (let j = resume; j >= 2; j--) {
      const aside = asideBefore(left, j)
      const wjStart = left[j]!.start
      const wjKey = left[j]!.key
      const wjLen = wjKey.length
      const kListLen = aside === j ? 1 : 2
      for (let ki = 0; ki < kListLen; ki++) {
        const k = ki === 0 ? aside : j
        // the longest attempt first: with "I want I want to go. I want to go" only one is right
        const iStart = Math.max(0, k - MOST_WORDS)
        for (let i = iStart; i <= k - 2; i++) {
          const wi = left[i]!
          if (wjStart - wi.start > LONGEST_SEC) continue
          // Fast rejection: first word of an attempt must match word j (exact or 1-char typo for len >= 5)
          const wiKey = wi.key
          if (wiKey !== wjKey) {
            if (Math.min(wiKey.length, wjLen) < 5 || Math.abs(wiKey.length - wjLen) > 1) continue
          }
          if (!isAttempt(left, i, k, j)) continue
          const before = left[i - 1]
          const room = Math.max(0, Math.min(ROOM_SEC, before ? (wi.start - before.end) / 2 : ROOM_SEC, (wjStart - left[j - 1]!.end) / 2))
          out.push({ start: Math.max(0, wi.start - room), end: wjStart - room })
          left.splice(i, j - i)
          // Only windows that can touch index i need re-checking; suffix beyond that is unchanged
          resume = Math.min(left.length - 1, i + MOST_WORDS + MOST_ASIDE + 1)
          matched = true
          break search
        }
      }
    }
    if (!matched) break
  }
  for (let j = left.length - 1; j >= 2; j--) {
    let k = j
    while (k > 0 && j - k < MOST_ASIDE && ASIDE.has(left[k - 1]!.key)) k--
    if (k === j || !left.slice(k, j).some((w) => SORRY.has(w.key))) continue
    const i = takenBack(left, k, j)
    if (i === null) continue
    const [first, before] = [left[i]!, left[i - 1]]
    const room = Math.max(0, Math.min(ROOM_SEC, before ? (first.start - before.end) / 2 : ROOM_SEC, (left[j]!.start - left[j - 1]!.end) / 2))
    out.push({ start: Math.max(0, first.start - room), end: left[j]!.start - room })
    left.splice(i, j - i)
    j = Math.min(i + 1, left.length)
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
