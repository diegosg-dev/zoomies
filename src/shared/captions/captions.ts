import type { CaptionSegment, CaptionsSettings, CaptionWord, ProjectFile, TimeRange } from '../recording/types'
import { findRepeats } from './repeats'

/**
 * Captions are pure decisions, like the zoom planner: words in, caption
 * segments out; time in, the overlay to draw out. Preview and export both
 * call captionStateAt, so the burned-in captions match the preview exactly.
 * This module is node-free so the renderer can import it.
 */

export interface GroupingOptions {
  /** stop a segment before it holds more than this many words */
  maxWordsPerSegment: number
  /** stop a segment before its text exceeds this many characters */
  maxCharsPerSegment: number
  /** stop a segment before it spans more than this many seconds */
  maxSegmentSec: number
  /** a pause longer than this starts a new segment */
  gapSec: number
  /** segment starts this much before its first word */
  leadSec: number
  /** segment ends this much after its last word */
  tailSec: number
  /** segments shorter than this are extended (clamped to the recording) */
  minSegmentSec: number
}

export const defaultGroupingOptions = (): GroupingOptions => ({
  maxWordsPerSegment: 6,
  maxCharsPerSegment: 44,
  maxSegmentSec: 3.5,
  gapSec: 0.7,
  leadSec: 0.08,
  tailSec: 0.35,
  minSegmentSec: 0.9
})

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * Group transcribed words into caption segments. Rules: a new segment starts
 * on a long pause, or before a segment would exceed the word, character or
 * duration budget. Segments get a small lead/tail so they appear slightly
 * before the first word and linger after the last, and a minimum duration.
 * Deterministic: same words in, same segments out, ids `cap-0`, `cap-1`, ...
 */
export function groupWordsIntoSegments(
  words: CaptionWord[],
  durationSec: number,
  opts: GroupingOptions = defaultGroupingOptions(),
  /** attempts that are cut out: no caption reaches across their ends, or it would show words that are gone */
  repeats: TimeRange[] = []
): CaptionSegment[] {
  const sorted = [...words]
    .filter((w) => typeof w.text === 'string' && w.text.trim().length > 0)
    .map((w) => ({
      text: w.text.trim(),
      startSec: clamp(w.startSec, 0, durationSec),
      endSec: clamp(Math.max(w.endSec, w.startSec + 0.05), 0, durationSec)
    }))
    .sort((a, b) => a.startSec - b.startSec)

  const segments: CaptionSegment[] = []
  const groups: Array<{ words: CaptionWord[]; continues: boolean }> = []
  let current: CaptionWord[] = []
  let currentChars = 0
  /** the next group goes on with the same sentence, only the room ran out */
  let continues = false
  let repIdx = 0
  const attempt = (w: CaptionWord): number => {
    while (repIdx < repeats.length && w.startSec >= repeats[repIdx]!.end - 1e-6) repIdx++
    if (repIdx < repeats.length && w.startSec >= repeats[repIdx]!.start - 1e-6) return repIdx
    return -1
  }
  const flush = (full = false): void => {
    if (current.length > 0) groups.push({ words: current, continues })
    continues = full
    current = []
    currentChars = 0
  }
  const addSegment = (current: CaptionWord[]): void => {
    const first = current[0]!
    const last = current[current.length - 1]!
    const startSec = clamp(first.startSec - opts.leadSec, 0, durationSec)
    let endSec = clamp(last.endSec + opts.tailSec, 0, durationSec)
    if (endSec - startSec < opts.minSegmentSec) {
      endSec = clamp(startSec + opts.minSegmentSec, 0, durationSec)
    }
    segments.push({
      id: `cap-${segments.length}`,
      startSec,
      endSec,
      text: current.map((w) => w.text).join(' '),
      words: current.map((w) => ({ ...w }))
    })
  }

  for (const w of sorted) {
    const prev = current[current.length - 1]
    if (prev) {
      const wouldExceedWords = current.length >= opts.maxWordsPerSegment
      const wouldExceedChars = currentChars + 1 + w.text.length > opts.maxCharsPerSegment
      const wouldExceedTime = w.startSec - current[0]!.startSec > opts.maxSegmentSec
      const gap = w.startSec - prev.endSec > opts.gapSec
      // a new sentence starts a new caption, unless the last one was a single word ("OK.")
      const sentence = current.length > 1 && /[.?!…]["'”»)]*$/.test(prev.text)
      if (sentence || gap || attempt(prev) !== attempt(w)) flush()
      else if (wouldExceedWords || wouldExceedChars || wouldExceedTime) flush(true)
    }
    currentChars = current.length === 0 ? w.text.length : currentChars + 1 + w.text.length
    current.push(w)
  }
  flush()
  // the last word of a sentence does not stand alone
  groups.forEach((g, i) => {
    const before = groups[i - 1]?.words
    if (g.continues && g.words.length === 1 && before && before.length >= 3) g.words.unshift(before.pop()!)
  })
  for (const g of groups) addSegment(g.words)
  // one caption at a time, on screen and in subtitle players
  segments.forEach((seg, i) => {
    const next = segments[i + 1]
    if (next) seg.endSec = Math.max(seg.startSec, Math.min(seg.endSec, next.startSec))
    // cuts are moved to whole pictures, so stay clear of the end
    const gone = repeats.find((r) => seg.startSec < r.end && seg.endSec > r.end - 0.04 && seg.words![0]!.startSec < r.end)
    if (gone) seg.endSec = Math.max(seg.startSec, gone.end - 0.04)
  })
  return segments
}

/** what is left of a caption with so few words, and seen for less than this, goes to the next one */
const FEW_WORDS = 2
const GLIMPSE_SEC = 0.7
const cleaned = new WeakMap<CaptionSegment[], { cuts: TimeRange[]; segments: CaptionSegment[] }>()

/**
 * The captions of the finished video: without the words that are cut out of it. A caption whose text was written by
 * hand has no words of its own and stays as it is, unless nearly all of it is gone.
 */
export function captionsInVideo(segments: CaptionSegment[], cuts: TimeRange[]): CaptionSegment[] {
  if (cuts.length === 0) return segments
  const known = cleaned.get(segments)
  if (known?.cuts === cuts) return known.segments
  const goneOf = (from: number, to: number): number => {
    // the first cut that ends after the beginning
    let [lo, hi] = [0, cuts.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cuts[mid]!.end <= from) lo = mid + 1; else hi = mid }
    let sum = 0
    for (let i = lo; i < cuts.length && cuts[i]!.start < to; i++) sum += Math.min(to, cuts[i]!.end) - Math.max(from, cuts[i]!.start)
    return sum
  }
  const out: CaptionSegment[] = []
  const lost = new Set<CaptionSegment>()
  for (const s of segments) {
    if (!s.words || s.words.length === 0) {
      if (s.endSec - s.startSec - goneOf(s.startSec, s.endSec) >= 0.1) out.push(s)
      continue
    }
    const words = s.words.filter((w) => goneOf(w.startSec, w.endSec) <= (w.endSec - w.startSec) / 2)
    if (words.length === s.words.length) out.push(s)
    else if (words.length > 0) {
      const left = { ...s, words, text: words.map((w) => w.text).join(' ') }
      lost.add(left)
      out.push(left)
    }
  }
  for (let i = out.length - 2; i >= 0; i--) {
    const [a, b] = [out[i]!, out[i + 1]!]
    if (!lost.has(a) || a.words!.length > FEW_WORDS || !b.words || b.words.length === 0) continue
    if (a.endSec - a.startSec - goneOf(a.startSec, a.endSec) >= GLIMPSE_SEC || b.startSec - a.endSec - goneOf(a.endSec, b.startSec) > 0.3) continue
    const words = [...a.words!, ...b.words]
    out.splice(i, 2, { ...b, startSec: a.startSec, words, text: `${a.text} ${b.text}` })
  }
  cleaned.set(segments, { cuts, segments: out })
  return out
}

/** Fixed wrap width so preview (small canvas) and export (full res) wrap identically. */
export const CAPTION_MAX_CHARS_PER_LINE = 22
export const CAPTION_MAX_LINES = 2

export interface CaptionLineWord {
  text: string
  /** character column range within the line, [colStart, colEnd) */
  colStart: number
  colEnd: number
}

export interface CaptionLine {
  text: string
  words: CaptionLineWord[]
}

export interface CaptionOverlay {
  lines: CaptionLine[]
  /** karaoke highlight: the word being spoken now; null when there are no word timings */
  activeWord: { line: number; word: number } | null
}

/** Greedy word wrap; overflow words stay on the last line rather than being cut. */
export function wrapCaptionWords(words: CaptionWord[], maxChars = CAPTION_MAX_CHARS_PER_LINE, maxLines = CAPTION_MAX_LINES): CaptionLine[] {
  const lines: CaptionLine[] = []
  let line: CaptionLineWord[] = []
  let len = 0
  const pushLine = (): void => {
    if (line.length === 0) return
    const text = line.map((w) => w.text).join(' ')
    lines.push({ text, words: line })
    line = []
    len = 0
  }
  for (const w of words) {
    const add = len === 0 ? w.text.length : len + 1 + w.text.length
    if (len > 0 && add > maxChars && lines.length < maxLines - 1) pushLine()
    const colStart = len === 0 ? 0 : len + 1
    line.push({ text: w.text, colStart, colEnd: colStart + w.text.length })
    len = colStart + w.text.length
  }
  pushLine()
  return lines
}

/** Greedy char wrap for hand-edited text (no word timings). */
export function wrapCaptionText(text: string, maxChars = CAPTION_MAX_CHARS_PER_LINE, maxLines = CAPTION_MAX_LINES): CaptionLine[] {
  const words = text
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((text2, i) => ({ text: text2, startSec: i, endSec: i }))
  return wrapCaptionWords(words, maxChars, maxLines).map((l) => ({ text: l.text, words: [] }))
}

const wrappedWordsCache = new WeakMap<CaptionWord[], CaptionLine[]>()
const wrappedTextCache = new WeakMap<CaptionSegment, { text: string; lines: CaptionLine[] }>()

/**
 * The caption overlay to draw at original-timeline time `t`, or null when
 * nothing should be drawn. Segments are matched on the ORIGINAL timeline:
 * export and preview both map their clock back to original time before
 * rendering, so cuts never desync captions from the picture.
 */
export function captionStateAt(captions: CaptionsSettings | undefined, t: number, forceEnabled = false): CaptionOverlay | null {
  if (!captions || (!forceEnabled && !captions.enabled) || captions.segments.length === 0) return null
  const segments = captions.segments
  // binary search over segments sorted by startSec
  let lo = 0
  let hi = segments.length - 1
  let found: CaptionSegment | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = segments[mid]!
    if (t < s.startSec) hi = mid - 1
    else if (t >= s.endSec) lo = mid + 1
    else {
      found = s
      break
    }
  }
  if (!found || found.text.trim().length === 0) return null

  if (found.words && found.words.length > 0) {
    let lines = wrappedWordsCache.get(found.words)
    if (!lines) {
      lines = wrapCaptionWords(found.words)
      wrappedWordsCache.set(found.words, lines)
    }
    // karaoke: the last word that has started by now stays highlighted
    // until the next word starts (gaps keep the previous word lit)
    let activeLine = -1
    let activeWordIdx = -1
    let flat = 0
    for (let li = 0; li < lines.length; li++) {
      const lw = lines[li]!.words.length
      for (let wi = 0; wi < lw; wi++) {
        if (found.words[flat]!.startSec <= t) {
          activeLine = li
          activeWordIdx = wi
        }
        flat++
      }
    }
    return { lines, activeWord: activeLine >= 0 ? { line: activeLine, word: activeWordIdx } : null }
  }
  const cached = wrappedTextCache.get(found)
  if (cached && cached.text === found.text) return { lines: cached.lines, activeWord: null }
  const lines = wrapCaptionText(found.text)
  wrappedTextCache.set(found, { text: found.text, lines })
  return { lines, activeWord: null }
}

const srtTime = (t: number): string => {
  const ms = Math.max(0, Math.round(t * 1000))
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  const r = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`
}

/**
 * SRT text for the given segments. `toNew` maps original-timeline seconds to
 * the exported (silence-cut) timeline, so the SRT matches the exported MP4.
 * Segments that a cut removed entirely (zero length after mapping) are
 * skipped, as are empty texts.
 */
export function captionsToSrt(segments: CaptionSegment[], toNew?: (tOld: number) => number): string {
  const map = toNew ?? ((t: number) => t)
  const blocks: string[] = []
  let index = 1
  for (const s of segments) {
    if (s.text.trim().length === 0) continue
    const start = map(s.startSec)
    const end = map(s.endSec)
    if (end - start < 0.04) continue
    blocks.push(`${index}\n${srtTime(start)} --> ${srtTime(end)}\n${s.text.trim()}`)
    index++
  }
  return blocks.length === 0 ? '' : blocks.join('\n\n') + '\n'
}

/**
 * Put transcribed words into a project as captions (enabled), replacing any
 * previous caption segments. Pure: returns a new project object.
 */
export function applyTranscription(project: ProjectFile, words: CaptionWord[], durationSec: number): ProjectFile {
  const repeats = findRepeats(words)
  const { repeats: _, ...captions } = project.captions ?? {}
  return {
    ...project,
    captions: {
      ...captions,
      enabled: true,
      segments: groupWordsIntoSegments(words, durationSec, defaultGroupingOptions(), repeats),
      ...(repeats.length > 0 ? { repeats } : {})
    }
  }
}

/** New captions in the place of the old ones, in the size that was chosen. */
export function withNewCaptions(now: ProjectFile, made: CaptionsSettings): ProjectFile {
  const { captionSize, ...rest } = now
  const size = now.captions ? now.captions.size : captionSize
  return { ...rest, captions: { ...made, ...(size ? { size } : {}) } }
}
