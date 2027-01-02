export interface CutRange {
  start: number
  end: number
}

export interface SilenceOptions {
  frameSec: number
  hopSec: number
  minSilenceSec: number
  /** a sound shorter than this between two pauses is a click or a knock, not a word */
  mergeGapSec: number
  padStartSec: number
  padEndSec: number
  edgeGuardSec: number
  /** absolute ceiling for the silence threshold, dBFS */
  minThresholdDb: number
  /** never look for silence below this: noise suppression leaves near-zero levels between words */
  floorThresholdDb: number
  /** threshold = noiseFloor + this many dB */
  relThresholdDb: number
  /** safety: never cut more than this fraction of the recording */
  maxCutFraction: number
}

export const defaultSilenceOptions = (): SilenceOptions => ({
  frameSec: 0.03,
  hopSec: 0.01,
  minSilenceSec: 0.4,
  mergeGapSec: 0.1,
  padStartSec: 0.12,
  padEndSec: 0.2,
  edgeGuardSec: 0.25,
  minThresholdDb: -32,
  floorThresholdDb: -55,
  relThresholdDb: 12,
  maxCutFraction: 0.7
})

const MIN_CUT_SEC = 0.25
const EMPTY_I16 = new Int16Array(0)
const dbOf = (rms: number): number => 20 * Math.log10(rms + 1e-9)

/** Exact k-th smallest element via iterative Hoare quickselect: O(N) vs O(N log N) full sort. */
export function nthSmallest(values: number[], k: number): number {
  const arr = Float64Array.from(values)
  let lo = 0
  let hi = arr.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    // the middle one of three: values that are in order already, or all alike, stay fast
    const swapIfOver = (p: number, q: number): void => {
      const [x, y] = [arr[p]!, arr[q]!]
      if (x > y) { arr[p] = y; arr[q] = x }
    }
    swapIfOver(lo, mid)
    swapIfOver(mid, hi)
    swapIfOver(lo, mid)
    const pivot = arr[mid]!
    let i = lo
    let j = hi
    while (i <= j) {
      while (arr[i]! < pivot) i++
      while (arr[j]! > pivot) j--
      if (i <= j) {
        const tmp = arr[i]!
        arr[i] = arr[j]!
        arr[j] = tmp
        i++
        j--
      }
    }
    if (j < k) lo = i
    if (k < i) hi = j
  }
  return arr[k]!
}

/** Loudness over time. Fed in pieces of any size, so that long sound never has to be in memory at once. */
export class LoudnessMeter {
  /** level of each frame in dBFS, one per hop */
  readonly levels: number[] = []
  private readonly frameLen: number
  private readonly hop: number
  private rest = new Int16Array(0)

  constructor(readonly sampleRate: number, opts: SilenceOptions = defaultSilenceOptions()) {
    this.frameLen = Math.max(1, Math.round(opts.frameSec * sampleRate))
    this.hop = Math.max(1, Math.round(opts.hopSec * sampleRate))
  }

  push(piece: Int16Array): void {
    let samples = piece
    if (this.rest.length > 0) {
      samples = new Int16Array(this.rest.length + piece.length)
      samples.set(this.rest)
      samples.set(piece, this.rest.length)
    }
    const { frameLen, hop } = this
    const invScale = 1 / (32768 * 32768 * frameLen)
    let start = 0
    if (samples.length >= frameLen) {
      // Exact sliding/hopped energy accumulation: O(1) extra memory (no Float64Array(samples.length+1) allocation!)
      let sum = 0
      for (let i = 0; i < frameLen; i++) {
        const s = samples[i]!
        sum += s * s
      }
      this.levels.push(dbOf(Math.sqrt(sum * invScale)))
      start = hop
      if (hop < frameLen) {
        const prevLimit = samples.length - frameLen
        for (; start <= prevLimit; start += hop) {
          const dropEnd = start
          for (let i = start - hop; i < dropEnd; i++) {
            const s = samples[i]!
            sum -= s * s
          }
          const addStart = start + frameLen - hop
          const addEnd = start + frameLen
          for (let i = addStart; i < addEnd; i++) {
            const s = samples[i]!
            sum += s * s
          }
          // Guard against tiny floating-point cancellation drift
          if (sum < 0) sum = 0
          this.levels.push(dbOf(Math.sqrt(sum * invScale)))
        }
      } else {
        for (; start + frameLen <= samples.length; start += hop) {
          let e = 0
          const end = start + frameLen
          for (let i = start; i < end; i++) {
            const s = samples[i]!
            e += s * s
          }
          this.levels.push(dbOf(Math.sqrt(e * invScale)))
        }
      }
    }
    this.rest = start < samples.length ? samples.slice(start) : EMPTY_I16
  }

  timeOf(frame: number): number {
    return (frame * this.hop) / this.sampleRate
  }
}

/**
 * Detect silent pauses in PCM audio and return the ranges to CUT (already
 * padded so words are not clipped, guarded at the recording edges). Pure
 * function: samples in, cut ranges out.
 *
 * Threshold is adaptive: noise floor (10th percentile of frame levels) plus
 * relThresholdDb, but never above minThresholdDb — so a continuous tone is
 * never mistaken for silence, and quiet speech above the floor is kept.
 * When almost everything seems silent (maxCutFraction), nothing is cut: then
 * the microphone was off or the recording is a silent demonstration.
 */
export function detectSilences(
  samples: Int16Array,
  sampleRate: number,
  durationSec: number,
  opts: SilenceOptions = defaultSilenceOptions()
): CutRange[] {
  const meter = new LoudnessMeter(sampleRate, opts)
  meter.push(samples)
  return silencesIn(meter, durationSec, opts)
}

/** Where nobody speaks, exactly: nothing is added at the ends, unlike for cuts. */
export const pausesIn = (meter: LoudnessMeter, durationSec: number): CutRange[] =>
  silencesIn(meter, durationSec, { ...defaultSilenceOptions(), minSilenceSec: 0.2, mergeGapSec: 0.05, padStartSec: 0, padEndSec: 0, edgeGuardSec: 0, maxCutFraction: 1 })

/** The other way round: when something can be heard. */
export function soundsBetween(pauses: CutRange[], durationSec: number): CutRange[] {
  const edges = [0, ...pauses.flatMap((p) => [p.start, p.end]), durationSec]
  return Array.from({ length: edges.length / 2 }, (_, i) => ({ start: edges[2 * i]!, end: edges[2 * i + 1]! })).filter((s) => s.end - s.start > 0.01)
}

function silencesIn(meter: LoudnessMeter, durationSec: number, opts: SilenceOptions): CutRange[] {
  const frameDbs = meter.levels
  if (frameDbs.length === 0) return []

  const noiseFloor = nthSmallest(frameDbs, Math.floor(frameDbs.length * 0.1))
  const threshold = Math.min(Math.max(noiseFloor + opts.relThresholdDb, opts.floorThresholdDb), opts.minThresholdDb)

  const runs: Array<{ start: number; end: number }> = []
  let runStart = -1
  for (let i = 0; i < frameDbs.length; i++) {
    const isSilent = frameDbs[i]! < threshold
    if (isSilent && runStart < 0) runStart = i
    if (runStart >= 0 && (!isSilent || i === frameDbs.length - 1)) {
      const endIdx = isSilent ? i : i - 1
      runs.push({ start: meter.timeOf(runStart), end: meter.timeOf(endIdx) + opts.frameSec })
      runStart = -1
    }
  }

  // drop the tiny gaps between syllables first: joined up they would make a
  // stretch of ordinary words look like one long pause
  const pauses = runs.filter((r) => r.end - r.start >= opts.minSilenceSec)
  const merged: Array<{ start: number; end: number }> = []
  for (const r of pauses) {
    const last = merged[merged.length - 1]
    if (last && r.start - last.end < opts.mergeGapSec) last.end = r.end
    else merged.push({ ...r })
  }

  const cuts: CutRange[] = []
  for (const r of merged) {
    const start = Math.max(r.start + opts.padStartSec, opts.edgeGuardSec)
    const end = Math.min(r.end - opts.padEndSec, durationSec - opts.edgeGuardSec)
    // anything shorter saves no time and only makes the picture jump
    if (end - start >= MIN_CUT_SEC) cuts.push({ start, end })
  }

  const saved = cuts.reduce((a, c) => a + (c.end - c.start), 0)
  if (saved > durationSec * opts.maxCutFraction) return []
  return cuts
}

/** A part of the recording that is in the video. */
export interface KeptRange extends CutRange {
  /** how many times faster it goes by, without its sound; absent = as it was */
  rate?: number
}

/** how long it takes in the finished video */
export const lengthOf = (k: KeptRange): number => (k.end - k.start) / (k.rate ?? 1)

export interface TimelineMap {
  cuts: CutRange[]
  /** stretches that go by faster, as they were given */
  speeds: Array<CutRange & { rate: number }>
  /** ranges of original time that are kept, contiguous and covering [0, durationSec] minus cuts; a new one begins where the speed changes */
  kept: KeptRange[]
  /** where nothing of the recording is heard: cut out, or going by faster. Sorted, not overlapping. */
  unheard: CutRange[]
  durationNew: number
  timeSaved: number
  toOld(tNew: number): number
  toNew(tOld: number): number
}

/** Build the old<->new time mapping for a set of cuts, and of stretches that go by faster (`speeds` do not overlap). */
export function makeTimelineMap(cuts: CutRange[], durationSec: number, speeds: ReadonlyArray<CutRange & { rate: number }> = []): TimelineMap {
  const sorted = [...cuts].sort((a, b) => a.start - b.start)
  const fast = [...speeds].sort((a, b) => a.start - b.start)
  const whole: CutRange[] = []
  let cursor = 0
  for (const c of sorted) {
    if (c.start > cursor) whole.push({ start: cursor, end: Math.min(c.start, durationSec) })
    cursor = Math.max(cursor, c.end)
  }
  if (cursor < durationSec) whole.push({ start: cursor, end: durationSec })
  const kept: KeptRange[] = fast.length === 0 ? whole : whole.flatMap((k) => {
    const parts: KeptRange[] = []
    let at = k.start
    for (const s of fast) {
      const [from, to] = [Math.max(at, s.start), Math.min(k.end, s.end)]
      if (to - from < 1e-6) continue
      if (from - at > 1e-6) parts.push({ start: at, end: from })
      parts.push({ start: from, end: to, rate: s.rate })
      at = to
    }
    if (k.end - at > 1e-6) parts.push({ start: at, end: k.end })
    return parts
  })
  const cutSec = sorted.reduce((a, c) => a + Math.max(0, c.end - c.start), 0)
  const durationNew = fast.length === 0 ? Math.max(0, durationSec - cutSec) : kept.reduce((a, k) => a + lengthOf(k), 0)
  const timeSaved = fast.length === 0 ? cutSec : durationSec - durationNew
  const unheard: CutRange[] = fast.length === 0 ? sorted : []
  if (fast.length > 0) {
    for (const r of [...sorted, ...kept.filter((k) => k.rate)].sort((a, b) => a.start - b.start)) {
      const last = unheard[unheard.length - 1]
      if (last && r.start <= last.end + 1e-6) last.end = Math.max(last.end, r.end)
      else unheard.push({ start: r.start, end: r.end })
    }
  }

  const kCount = kept.length
  const kStarts = new Float64Array(kCount)
  const kEnds = new Float64Array(kCount)
  const kAcc = new Float64Array(kCount + 1)
  const kRates = new Float64Array(kCount)
  for (let i = 0; i < kCount; i++) {
    const k = kept[i]!
    kStarts[i] = k.start
    kEnds[i] = k.end
    kRates[i] = k.rate ?? 1
    kAcc[i + 1] = kAcc[i]! + lengthOf(k)
  }

  let lastOldIdx = 0
  let lastNewIdx = 0
  const toOld = (tNew: number): number => {
    if (kCount === 0) return durationSec
    if (tNew <= 0) return kStarts[0]!
    if (tNew >= kAcc[kCount]!) return durationSec
    if (tNew > kAcc[lastOldIdx]! && tNew <= kAcc[lastOldIdx + 1]!) {
      return kStarts[lastOldIdx]! + (tNew - kAcc[lastOldIdx]!) * kRates[lastOldIdx]!
    }
    const next = lastOldIdx + 1
    if (next < kCount && tNew > kAcc[next]! && tNew <= kAcc[next + 1]!) {
      lastOldIdx = next
      return kStarts[next]! + (tNew - kAcc[next]!) * kRates[next]!
    }
    let lo = 0
    let hi = kCount - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (tNew <= kAcc[mid + 1]!) hi = mid
      else lo = mid + 1
    }
    lastOldIdx = lo
    return kStarts[lo]! + Math.max(0, tNew - kAcc[lo]!) * kRates[lo]!
  }
  const toNew = (tOld: number): number => {
    if (kCount === 0) return durationNew
    if (tOld < kStarts[0]!) return 0
    if (tOld > kEnds[kCount - 1]!) return durationNew
    const h = lastNewIdx
    if (tOld >= kStarts[h]! && tOld <= kEnds[h]!) return kAcc[h]! + (tOld - kStarts[h]!) / kRates[h]!
    const next = h + 1
    if (next < kCount && tOld > kEnds[h]! && tOld <= kEnds[next]!) {
      lastNewIdx = next
      return tOld < kStarts[next]! ? kAcc[next]! : kAcc[next]! + (tOld - kStarts[next]!) / kRates[next]!
    }
    let lo = 0
    let hi = kCount - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (tOld <= kEnds[mid]!) hi = mid
      else lo = mid + 1
    }
    lastNewIdx = lo
    if (tOld < kStarts[lo]!) return kAcc[lo]! // inside a cut: where the two sides meet
    return kAcc[lo]! + (tOld - kStarts[lo]!) / kRates[lo]!
  }
  return { cuts: sorted, speeds: fast, kept, unheard, durationNew, timeSaved, toOld, toNew }
}

/** Convert float samples (-1..1, e.g. from WebAudio decodeAudioData) to s16. */
export function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = Math.round(s * 32767)
  }
  return out
}

/**
 * Snap cut points to the output frame grid so audio trims and video frames
 * share boundaries (no half-frame drift per cut). Sub-frame cuts are dropped.
 */
export function quantizeCutsToFrameGrid(cuts: CutRange[], fps: number): CutRange[] {
  const safeFps = fps > 0 ? fps : 30
  return cuts
    .map((c) => ({
      start: Math.round(c.start * safeFps) / safeFps,
      end: Math.round(c.end * safeFps) / safeFps
    }))
    .filter((c) => c.end - c.start >= 1 / safeFps)
}

/** Silence around these moments is kept: something is happening on screen. */
export const ACTIVITY_PAD_SEC = 0.35

/** A moment, or a stretch of time. */
export type Activity = number | CutRange

/**
 * Take the moments out of the cuts when the user did something. A quiet
 * stretch in which something is being demonstrated is not a pause.
 */
export function protectActivity(cuts: CutRange[], activity: Activity[], padSec = ACTIVITY_PAD_SEC): CutRange[] {
  if (cuts.length === 0 || activity.length === 0) return cuts
  // Merge padded activity windows once so splitting cuts is O(A log A + C) instead of O(A * C)
  const raw = activity
    .map((t) => ({ start: (typeof t === 'number' ? t : t.start) - padSec, end: (typeof t === 'number' ? t : t.end) + padSec }))
    .sort((a, b) => a.start - b.start)
  const guards: CutRange[] = []
  for (const r of raw) {
    const last = guards[guards.length - 1]
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end
    } else {
      guards.push(r)
    }
  }
  const out: CutRange[] = []
  let gi = 0
  let prevStart = -Infinity
  for (const cut of cuts) {
    if (cut.start < prevStart) gi = 0
    prevStart = cut.start
    while (gi < guards.length && guards[gi]!.end <= cut.start) gi++
    let cur = cut.start
    let k = gi
    while (k < guards.length && guards[k]!.start < cut.end) {
      const g = guards[k]!
      if (g.start > cur && g.start - cur >= MIN_CUT_SEC) out.push({ start: cur, end: g.start })
      if (g.end > cur) cur = g.end
      if (cur >= cut.end) break
      k++
    }
    if (cur < cut.end && cut.end - cur >= MIN_CUT_SEC) out.push({ start: cur, end: cut.end })
  }
  return out
}

/** Times at which the user did something other than move the mouse. */
export const activityTimes = (events: Array<{ t: number; type: string }>): number[] =>
  events.filter((e) => e.type === 'click' || e.type === 'scroll' || e.type === 'typing').map((e) => e.t)

/**
 * Full silence-cut pipeline as one pure function: PCM in, timeline map out.
 * Used by export AND the preview player so both cut identically. Returns
 * null when cutting is disabled or nothing worth cutting was found.
 */
export function buildTimelineMap(
  samples: Int16Array,
  sampleRate: number,
  durationSec: number,
  opts: TimelineOptions & { enabled?: boolean } = {}
): TimelineMap | null {
  if (opts.enabled === false) return null
  const meter = new LoudnessMeter(sampleRate, opts.silence)
  meter.push(samples)
  return timelineFromLoudness(meter, durationSec, opts)
}

export interface TimelineOptions {
  fps?: number
  silence?: SilenceOptions
  activity?: Activity[]
}

/** The same, for sound that was measured piece by piece. */
export function timelineFromLoudness(meter: LoudnessMeter, durationSec: number, opts: TimelineOptions = {}): TimelineMap | null {
  const raw = silencesIn(meter, durationSec, opts.silence ?? defaultSilenceOptions())
  const cuts = quantizeCutsToFrameGrid(protectActivity(raw, opts.activity ?? []), opts.fps ?? 30)
  if (cuts.length === 0) return null
  return makeTimelineMap(cuts, durationSec)
}

/** One audio segment to schedule on the WebAudio clock during preview. */
export interface ScheduledSegment {
  /** seconds from now (new timeline) when this segment starts playing */
  atSec: number
  /** offset into the source buffer (old timeline seconds) */
  offsetSec: number
  durationSec: number
}

/**
 * Which source-buffer segments to schedule when (re)starting playback at
 * new-timeline time `fromTNew`. Pure function; the preview player schedules
 * every audio track with the same list so tracks stay in sync.
 */
export function segmentsToSchedule(
  timeline: TimelineMap | null,
  durationSec: number,
  fromTNew: number
): ScheduledSegment[] {
  const kept: KeptRange[] = timeline ? timeline.kept : [{ start: 0, end: durationSec }]
  const durationNew = timeline ? timeline.durationNew : durationSec
  const from = Math.max(0, Math.min(fromTNew, durationNew))
  const out: ScheduledSegment[] = []
  let acc = 0
  for (const k of kept) {
    const len = lengthOf(k)
    const n0 = acc
    const n1 = acc + len
    acc = n1
    if (n1 <= from || k.rate) continue // what goes by faster is not heard
    const skip = Math.max(0, from - n0)
    out.push({
      atSec: Math.max(0, n0 - from),
      offsetSec: k.start + skip,
      durationSec: len - skip
    })
  }
  return out
}

/** The segments in pieces of at most `maxSec`, so that only the next few seconds of sound need loading. */
export function splitSegments(segments: ScheduledSegment[], maxSec: number): ScheduledSegment[] {
  return segments.flatMap((s) =>
    Array.from({ length: Math.max(0, Math.ceil(s.durationSec / maxSec - 1e-9)) }, (_, i) => ({
      atSec: s.atSec + i * maxSec,
      offsetSec: s.offsetSec + i * maxSec,
      durationSec: Math.min(maxSec, s.durationSec - i * maxSec)
    }))
  )
}
