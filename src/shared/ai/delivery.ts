import type { LoudnessMeter } from '../audio/silence'
import { saidTwice } from '../captions/takes'
import type { CaptionSegment, CaptionWord, TimeRange } from '../recording/types'

/**
 * How something was said, for a program that reads words but cannot hear them: louder or quieter than usual, faster or
 * slower, and where the speaker hesitated. That is what tells two takes of a sentence apart.
 */

export interface Delivery extends TimeRange {
  id?: string
  text: string
  /** decibels louder (+) or quieter (-) than this speaker usually is */
  loudness: number | null
  words_per_second: number
  /** the longest silence between two of its words, if it is long enough to be heard */
  hesitates?: number
  /** seconds nobody spoke before it */
  pause_before: number
}

export interface Listened {
  /** what is usual for this speaker */
  usual: { words_per_second: number }
  lines: Delivery[]
  /** sentences that were said more than once, take by take */
  takes: Array<{ first: Delivery; again: Delivery }>
}

type Levels = Pick<LoudnessMeter, 'levels' | 'timeOf'>

/** shorter ones belong to speaking */
const HESITATION_SEC = 0.35
/** quieter than this nobody speaks, dBFS */
const SILENT_DB = -60

const round = (v: number, to = 10): number => Math.round(v * to) / to
const median = (all: number[]): number => {
  const s = [...all].sort((a, b) => a - b)
  return s.length === 0 ? 0 : (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2
}

/** Mean loudness while these words are said, in dBFS. */
function levelOf({ levels, timeOf }: { levels: readonly number[]; timeOf(frame: number): number }, words: CaptionWord[]): number | null {
  const step = timeOf(1)
  let [sum, n] = [0, 0]
  for (const w of words) {
    for (let i = Math.max(0, Math.ceil(w.startSec / step)); i < levels.length && i * step < w.endSec; i++) {
      if (levels[i]! < SILENT_DB) continue
      sum += 10 ** (levels[i]! / 10)
      n++
    }
  }
  return n === 0 ? null : 10 * Math.log10(sum / n)
}

export function deliveryOf(segments: readonly CaptionSegment[], meter: Levels | null, part: { from?: number; to?: number } = {}): Listened {
  const { from = 0, to = Infinity } = part
  const words = segments.flatMap((s) => s.words ?? []).sort((a, b) => a.startSec - b.startSec)
  const heard = meter && { levels: meter.levels, timeOf: (frame: number) => meter.timeOf(frame) }
  const measured = (said: CaptionWord[]): { level: number | null; pace: number } => {
    const sec = said.reduce((n, w) => n + w.endSec - w.startSec, 0)
    return { level: heard && levelOf(heard, said), pace: said.length / Math.max(0.1, sec) }
  }
  const lines = segments.filter((s) => s.words && s.words.length > 0).map((s) => ({ s, ...measured(s.words!) }))
  const usualLevel = median(lines.flatMap((l) => (l.level === null ? [] : [l.level])))
  const describe = (said: CaptionWord[], text: string, id?: string): Delivery => {
    const { level, pace } = measured(said)
    const [first, last] = [said[0]!, said.at(-1)!]
    const gap = said.slice(1).reduce((most, w, i) => Math.max(most, w.startSec - said[i]!.endSec), 0)
    const before = words[words.indexOf(first) - 1]
    return {
      ...(id ? { id } : {}), start: round(first.startSec, 100), end: round(last.endSec, 100), text,
      loudness: level === null ? null : round(level - usualLevel), words_per_second: round(pace),
      ...(gap >= HESITATION_SEC ? { hesitates: round(gap, 100) } : {}), pause_before: round(Math.max(0, first.startSec - (before?.endSec ?? 0)), 100)
    }
  }
  const within = (r: TimeRange): boolean => r.end >= from && r.start <= to
  const take = (t: TimeRange & { text: string }): Delivery => describe(words.filter((w) => w.startSec >= t.start - 0.01 && w.endSec <= t.end + 0.01), t.text)
  return {
    usual: { words_per_second: round(median(lines.map((l) => l.pace))) },
    lines: lines.filter(({ s }) => within({ start: s.startSec, end: s.endSec })).map(({ s }) => describe(s.words!, s.text, s.id)),
    takes: saidTwice(words).filter(({ first, again }) => within(first) || within(again)).map(({ first, again }) => ({ first: take(first), again: take(again) }))
  }
}
