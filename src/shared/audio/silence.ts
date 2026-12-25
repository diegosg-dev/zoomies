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
const dbOf = (rms: number): number => 20 * Math.log10(rms + 1e-9)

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
    let start = 0
    for (; start + this.frameLen <= samples.length; start += this.hop) {
      let sum = 0
      for (let i = start; i < start + this.frameLen; i++) {
        const s = samples[i]! / 32768
        sum += s * s
      }
      this.levels.push(dbOf(Math.sqrt(sum / this.frameLen)))
    }
    this.rest = samples.slice(start)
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

function silencesIn(meter: LoudnessMeter, durationSec: number, opts: SilenceOptions): CutRange[] {
  const frameDbs = meter.levels
  if (frameDbs.length === 0) return []

  const sorted = [...frameDbs].sort((a, b) => a - b)
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)]!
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

export interface TimelineMap {
  cuts: CutRange[]
  /** ranges of original time that are kept, contiguous and covering [0, durationSec] minus cuts */
  kept: Array<{ start: number; end: number }>
  durationNew: number
  timeSaved: number
  toOld(tNew: number): number
  toNew(tOld: number): number
}

/** Build the old<->new time mapping for a set of cuts. */
export function makeTimelineMap(cuts: CutRange[], durationSec: number): TimelineMap {
  const sorted = [...cuts].sort((a, b) => a.start - b.start)
  const timeSaved = sorted.reduce((a, c) => a + Math.max(0, c.end - c.start), 0)
  const durationNew = Math.max(0, durationSec - timeSaved)

  const kept: Array<{ start: number; end: number }> = []
  let cursor = 0
  for (const c of sorted) {
    if (c.start > cursor) kept.push({ start: cursor, end: Math.min(c.start, durationSec) })
    cursor = Math.max(cursor, c.end)
  }
  if (cursor < durationSec) kept.push({ start: cursor, end: durationSec })

  const toOld = (tNew: number): number => {
    let acc = 0
    for (const k of kept) {
      const len = k.end - k.start
      if (tNew <= acc + len) return k.start + Math.max(0, tNew - acc)
      acc += len
    }
    return durationSec
  }
  const toNew = (tOld: number): number => {
    let acc = 0
    for (const k of kept) {
      if (tOld < k.start) return acc // inside a cut: where the two sides meet
      if (tOld <= k.end) return acc + (tOld - k.start)
      acc += k.end - k.start
    }
    return durationNew
  }
  return { cuts: sorted, kept, durationNew, timeSaved, toOld, toNew }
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
  let out = cuts
  for (const t of activity) {
    out = out.flatMap((c) => {
      const a = (typeof t === 'number' ? t : t.start) - padSec
      const b = (typeof t === 'number' ? t : t.end) + padSec
      if (b <= c.start || a >= c.end) return [c]
      return [
        { start: c.start, end: a },
        { start: b, end: c.end }
      ].filter((r) => r.end - r.start >= MIN_CUT_SEC)
    })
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
  const kept = timeline ? timeline.kept : [{ start: 0, end: durationSec }]
  const durationNew = timeline ? timeline.durationNew : durationSec
  const from = Math.max(0, Math.min(fromTNew, durationNew))
  const out: ScheduledSegment[] = []
  let acc = 0
  for (const k of kept) {
    const len = k.end - k.start
    const n0 = acc
    const n1 = acc + len
    acc = n1
    if (n1 <= from) continue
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
