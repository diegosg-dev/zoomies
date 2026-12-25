import type { CutRange } from '../audio/silence'
import type { ProjectFile, TimeRange } from '../recording/types'

/** Shorter gaps than this are inside a sentence, not before one. */
const BREATH_SEC = 0.45
/** Less talking than this is the "oh no" after a slip, not the sentence that went wrong. */
const MIN_ATTEMPT_SEC = 1.2
/** Whoever talks this long without a breath did not mean all of it: then nothing is cut, and only the mark stays. */
const LONGEST_SEC = 30
/** left before the first word that goes, so that the cut is not heard */
const LEAD_SEC = 0.12
/** the key is often pressed while the last word is still being said */
const REST_OF_WORD_SEC = 0.8

/**
 * What the mistake key leaves out: from the last pause before the attempt that went wrong to the key.
 * `moments` and `beginSec` (where the video begins) are seconds of the recording, `pauses` where nobody speaks.
 * One answer for each moment, in order; null = it is not clear where the attempt began.
 */
export function mistakeCuts(moments: number[], pauses: CutRange[], beginSec = 0): Array<TimeRange | null> {
  return moments.map((at, i) => {
    // what came before the last mark is dealt with there
    const from = Math.max(beginSec, moments[i - 1] ?? 0)
    const before = pauses.filter((p) => p.end - p.start >= BREATH_SEC && p.end > from && p.end <= at - MIN_ATTEMPT_SEC).at(-1)
    const start = before ? Math.max(before.start, from, before.end - LEAD_SEC) : from
    if (at - start > LONGEST_SEC) return null
    const speaking = !pauses.some((p) => p.start <= at && p.end >= at)
    const next = speaking ? pauses.find((p) => p.start > at) : undefined
    const end = next && next.start - at <= REST_OF_WORD_SEC ? next.start : at
    return end > start ? { start, end } : null
  })
}

/**
 * Whether what was said right before a press of the key is out of the video. Only cuts by hand count, which the key makes
 * too: a pause before the press says nothing about the attempt.
 */
export const mistakeIsCut = (at: number, { cuts = [], trim }: Pick<ProjectFile, 'cuts' | 'trim'>): boolean =>
  cuts.some((c) => c.start < at - 0.3 && c.end >= at - 0.05) || (trim !== undefined && (at <= trim.start || at - 0.3 >= trim.end))
