import { lengthOf, type KeptRange, type TimelineMap } from '../audio/silence'

export const MIX_RATE = 48000
const CHANNELS = 2
/** Length of the fade at each cut; without it a splice can click. */
const FADE_SAMPLES = Math.round(0.008 * MIX_RATE)

const volume = (gain = 1): string => (gain === 1 ? '' : `volume=${gain.toFixed(3)},`)
/** A changing loudness is worked out anew for this many samples: 5 ms, so that no step can be heard. */
const FORMULA_SAMPLES = 240
const changing = (formula: string | null | undefined): string => (formula ? `asetnsamples=n=${FORMULA_SAMPLES}:p=0,volume=volume='${formula}':eval=frame,` : '')

/**
 * FFmpeg filter graph that mixes the separate audio tracks (inputs 0, 1, ...)
 * into one stereo track [aout] of exactly the recording's length, kept from
 * clipping. `gains` make tracks louder or quieter; one with a single channel needs √2 to stay as loud as it
 * was, because FFmpeg shares it out between the two loudspeakers. `formulas` (edit/volumes.ts) make parts of a track
 * louder or quieter. Silence is cut afterwards, on the mixed samples.
 */
export function audioMixGraph(tracks: number, durationSec: number, gains: number[] = [], formulas: Array<string | null> = []): string {
  const end = durationSec.toFixed(4)
  const parts = Array.from(
    { length: tracks },
    (_, i) => `[${i}:a]aresample=${MIX_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,${volume(gains[i])}${changing(formulas[i])}apad=whole_dur=${end},atrim=end=${end}[t${i}]`
  )
  const labels = Array.from({ length: tracks }, (_, i) => `[t${i}]`).join('')
  const mix = tracks > 1 ? `${labels}amix=inputs=${tracks}:duration=longest:normalize=0,` : labels
  return [...parts, `${mix}alimiter=limit=0.95:level=false[aout]`].join(';')
}

/**
 * Cuts ranges out of a stream of interleaved 16-bit stereo samples. Works
 * chunk by chunk, so memory use does not depend on the length of the
 * recording, and cuts on the exact sample. (An FFmpeg graph with one branch
 * per kept range needs time proportional to length x number of cuts.) What goes
 * by faster is silent, for exactly as long as it takes in the video.
 */
const EMPTY_BUF = Buffer.alloc(0)

export class PcmCutter {
  private pos = 0
  private range = 0
  private carry: Buffer = EMPTY_BUF
  private readonly kept: Array<{ from: number; to: number; fadeIn: boolean; fadeOut: boolean; fade: number; silent: number | null }>
  /** samples of the silent part that is being made */
  private made = 0

  constructor(timeline: TimelineMap | null) {
    const kept: KeptRange[] = timeline?.kept ?? [{ start: 0, end: Infinity }]
    /** where this part ends in the finished sound: exact, and in whole samples */
    let [exact, whole] = [0, 0]
    this.kept = kept.map((k, i) => {
      const from = Math.round(k.start * MIX_RATE)
      const to = Math.round(k.end * MIX_RATE)
      exact += lengthOf(k) * MIX_RATE
      const silent = k.rate ? Math.max(0, Math.round(exact) - whole) : null
      whole += silent ?? to - from
      return {
        from,
        to,
        fadeIn: i > 0,
        fadeOut: i < kept.length - 1,
        fade: Math.min(FADE_SAMPLES, Math.floor((to - from) / 4)),
        silent
      }
    })
  }

  push(chunk: Buffer): Buffer {
    const frameBytes = CHANNELS * 2
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk
    const frames = Math.floor(data.length / frameBytes)
    const usedBytes = frames * frameBytes
    this.carry = usedBytes < data.length ? Buffer.from(data.subarray(usedBytes)) : EMPTY_BUF
    const end = this.pos + frames
    // Fast path: whole chunk falls inside a single kept range with no fade needed -> zero-copy
    if (this.range < this.kept.length) {
      const k = this.kept[this.range]!
      if (k.silent === null && this.pos >= k.from && end <= k.to && (!k.fadeIn || this.pos >= k.from + k.fade) && (!k.fadeOut || end <= k.to - k.fade)) {
        this.pos = end
        if (end === k.to) this.range++
        return usedBytes === data.length ? data : data.subarray(0, usedBytes)
      }
    }
    const out: Buffer[] = []
    while (this.range < this.kept.length) {
      const k = this.kept[this.range]!
      const from = Math.max(k.from, this.pos)
      const to = Math.min(k.to, end)
      if (k.silent !== null) {
        const until = to >= k.to ? k.silent : from < to ? Math.floor(((to - k.from) / (k.to - k.from)) * k.silent) : this.made
        if (until > this.made) out.push(Buffer.alloc((until - this.made) * frameBytes))
        this.made = to >= k.to ? 0 : until
      } else if (from < to) {
        const slice = data.subarray((from - this.pos) * frameBytes, (to - this.pos) * frameBytes)
        const needFade = (k.fadeIn && from < k.from + k.fade) || (k.fadeOut && to > k.to - k.fade)
        if (needFade) {
          const part = Buffer.from(slice)
          this.fade(part, from, k)
          out.push(part)
        } else {
          out.push(slice)
        }
      }
      if (k.to > end) break
      this.range++
    }
    this.pos = end
    if (out.length === 0) return EMPTY_BUF
    return out.length === 1 ? out[0]! : Buffer.concat(out)
  }

  private fade(part: Buffer, start: number, k: { from: number; to: number; fadeIn: boolean; fadeOut: boolean; fade: number }): void {
    const n = part.length / (CHANNELS * 2)
    const fade = k.fade
    if (fade <= 0) return
    const invFade = 1 / fade
    if (k.fadeIn) {
      const stop = Math.min(n, k.from + fade - start)
      for (let i = 0; i < stop; i++) {
        const gain = (start + i - k.from) * invFade
        const p = i * 4
        part.writeInt16LE(Math.round(part.readInt16LE(p) * gain), p)
        part.writeInt16LE(Math.round(part.readInt16LE(p + 2) * gain), p + 2)
      }
    }
    if (k.fadeOut) {
      const begin = Math.max(0, k.to - fade - start)
      for (let i = begin; i < n; i++) {
        const gain = (k.to - 1 - start - i) * invFade
        const p = i * 4
        part.writeInt16LE(Math.round(part.readInt16LE(p) * gain), p)
        part.writeInt16LE(Math.round(part.readInt16LE(p + 2) * gain), p + 2)
      }
    }
  }
}
