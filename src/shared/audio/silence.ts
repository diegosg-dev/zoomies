import { spawn } from 'node:child_process'

export interface CutRange {
  start: number
  end: number
}

export interface SilenceOptions {
  frameSec: number
  hopSec: number
  minSilenceSec: number
  mergeGapSec: number
  padStartSec: number
  padEndSec: number
  edgeGuardSec: number
  /** absolute ceiling for the silence threshold, dBFS */
  minThresholdDb: number
  /** threshold = noiseFloor + this many dB */
  relThresholdDb: number
  /** safety: never cut more than this fraction of the recording */
  maxCutFraction: number
}

export const defaultSilenceOptions = (): SilenceOptions => ({
  frameSec: 0.03,
  hopSec: 0.01,
  minSilenceSec: 0.4,
  mergeGapSec: 0.3,
  padStartSec: 0.12,
  padEndSec: 0.2,
  edgeGuardSec: 0.25,
  minThresholdDb: -32,
  relThresholdDb: 12,
  maxCutFraction: 0.5
})

const dbOf = (rms: number): number => 20 * Math.log10(rms + 1e-9)

/**
 * Detect silent pauses in PCM audio and return the ranges to CUT (already
 * padded so words are not clipped, guarded at the recording edges). Pure
 * function: samples in, cut ranges out.
 *
 * Threshold is adaptive: noise floor (10th percentile of frame levels) plus
 * relThresholdDb, but never above minThresholdDb — so a continuous tone is
 * never mistaken for silence, and quiet speech above the floor is kept.
 */
export function detectSilences(
  samples: Int16Array,
  sampleRate: number,
  durationSec: number,
  opts: SilenceOptions = defaultSilenceOptions()
): CutRange[] {
  const frameLen = Math.max(1, Math.round(opts.frameSec * sampleRate))
  const hop = Math.max(1, Math.round(opts.hopSec * sampleRate))
  const frameDbs: number[] = []
  const frameTimes: number[] = []
  for (let start = 0; start + frameLen <= samples.length; start += hop) {
    let sum = 0
    for (let i = start; i < start + frameLen; i++) {
      const s = samples[i]! / 32768
      sum += s * s
    }
    frameDbs.push(dbOf(Math.sqrt(sum / frameLen)))
    frameTimes.push(start / sampleRate)
  }
  if (frameDbs.length === 0) return []

  const sorted = [...frameDbs].sort((a, b) => a - b)
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)]!
  const threshold = Math.min(noiseFloor + opts.relThresholdDb, opts.minThresholdDb)

  const runs: Array<{ start: number; end: number }> = []
  let runStart = -1
  for (let i = 0; i < frameDbs.length; i++) {
    const isSilent = frameDbs[i]! < threshold
    if (isSilent && runStart < 0) runStart = i
    if (runStart >= 0 && (!isSilent || i === frameDbs.length - 1)) {
      const endIdx = isSilent ? i : i - 1
      runs.push({ start: frameTimes[runStart]!, end: frameTimes[endIdx]! + opts.frameSec })
      runStart = -1
    }
  }

  const merged: Array<{ start: number; end: number }> = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && r.start - last.end < opts.mergeGapSec) last.end = r.end
    else merged.push({ start: r.start, end: r.end })
  }

  const cuts: CutRange[] = []
  for (const r of merged) {
    if (r.end - r.start < opts.minSilenceSec) continue
    const start = Math.max(r.start + opts.padStartSec, opts.edgeGuardSec)
    const end = Math.min(r.end - opts.padEndSec, durationSec - opts.edgeGuardSec)
    if (end - start >= 0.1) cuts.push({ start, end })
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
      if (tOld >= k.start && tOld <= k.end) return acc + (tOld - k.start)
      acc += k.end - k.start
    }
    return durationNew
  }
  return { cuts: sorted, kept, durationNew, timeSaved, toOld, toNew }
}

export interface PcmAudio {
  samples: Int16Array
  sampleRate: number
}

/** Decode any audio file to mono s16le PCM via ffmpeg (separate program). */
export async function decodeAudioPcm(ffmpeg: string, file: string, sampleRate = 44100): Promise<PcmAudio> {
  const proc = spawn(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    file,
    '-f',
    's16le',
    '-ac',
    '1',
    '-ar',
    String(sampleRate),
    'pipe:1'
  ])
  if (!proc.stdout) throw new Error('ffmpeg stdout unavailable')
  const chunks: Buffer[] = []
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => {
    err += d.toString()
  })
  for await (const chunk of proc.stdout) chunks.push(chunk as Buffer)
  const code = await new Promise<number>((res, rej) => {
    proc.on('error', rej)
    proc.on('close', (c) => res(c ?? 1))
  })
  if (code !== 0) throw new Error(`ffmpeg decode failed (exit ${code}): ${err}`)
  const buf = Buffer.concat(chunks)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer
  return { samples: new Int16Array(ab), sampleRate }
}
