import type { TimelineMap } from '../audio/silence'

export const MIX_RATE = 48000
const CHANNELS = 2
/** Length of the fade at each cut; without it a splice can click. */
const FADE_SAMPLES = Math.round(0.008 * MIX_RATE)

const volume = (gain = 1): string => (gain === 1 ? '' : `volume=${gain.toFixed(3)},`)

/**
 * FFmpeg filter graph that mixes the separate audio tracks (inputs 0, 1, ...)
 * into one stereo track [aout] of exactly the recording's length, kept from
 * clipping. `gains` make tracks louder or quieter; one with a single channel needs √2 to stay as loud as it
 * was, because FFmpeg shares it out between the two loudspeakers. Silence is cut afterwards,
 * on the mixed samples.
 */
export function audioMixGraph(tracks: number, durationSec: number, gains: number[] = []): string {
  const end = durationSec.toFixed(4)
  const parts = Array.from(
    { length: tracks },
    (_, i) => `[${i}:a]aresample=${MIX_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,${volume(gains[i])}apad=whole_dur=${end},atrim=end=${end}[t${i}]`
  )
  const labels = Array.from({ length: tracks }, (_, i) => `[t${i}]`).join('')
  const mix = tracks > 1 ? `${labels}amix=inputs=${tracks}:duration=longest:normalize=0,` : labels
  return [...parts, `${mix}alimiter=limit=0.95:level=false[aout]`].join(';')
}

/**
 * Cuts ranges out of a stream of interleaved 16-bit stereo samples. Works
 * chunk by chunk, so memory use does not depend on the length of the
 * recording, and cuts on the exact sample. (An FFmpeg graph with one branch
 * per kept range needs time proportional to length x number of cuts.)
 */
export class PcmCutter {
  private pos = 0
  private range = 0
  private carry: Buffer = Buffer.alloc(0)
  private readonly kept: Array<{ from: number; to: number; fadeIn: boolean; fadeOut: boolean }>

  constructor(timeline: TimelineMap | null) {
    const kept = timeline?.kept ?? [{ start: 0, end: Infinity }]
    this.kept = kept.map((k, i) => ({
      from: Math.round(k.start * MIX_RATE),
      to: Math.round(k.end * MIX_RATE),
      fadeIn: i > 0,
      fadeOut: i < kept.length - 1
    }))
  }

  push(chunk: Buffer): Buffer {
    const frameBytes = CHANNELS * 2
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk
    const frames = Math.floor(data.length / frameBytes)
    this.carry = Buffer.from(data.subarray(frames * frameBytes))
    const out: Buffer[] = []
    const end = this.pos + frames
    while (this.range < this.kept.length) {
      const k = this.kept[this.range]!
      const from = Math.max(k.from, this.pos)
      const to = Math.min(k.to, end)
      if (from < to) {
        const part = Buffer.from(data.subarray((from - this.pos) * frameBytes, (to - this.pos) * frameBytes))
        this.fade(part, from, k)
        out.push(part)
      }
      if (k.to > end) break
      this.range++
    }
    this.pos = end
    return Buffer.concat(out)
  }

  private fade(part: Buffer, start: number, k: { from: number; to: number; fadeIn: boolean; fadeOut: boolean }): void {
    const n = part.length / (CHANNELS * 2)
    const fade = Math.min(FADE_SAMPLES, Math.floor((k.to - k.from) / 4))
    const scale = (i: number, gain: number): void => {
      for (let c = 0; c < CHANNELS; c++) {
        const p = (i * CHANNELS + c) * 2
        part.writeInt16LE(Math.round(part.readInt16LE(p) * gain), p)
      }
    }
    if (k.fadeIn) for (let i = 0; i < n && start + i < k.from + fade; i++) scale(i, (start + i - k.from) / fade)
    if (k.fadeOut) for (let i = Math.max(0, k.to - fade - start); i < n; i++) scale(i, (k.to - 1 - start - i) / fade)
  }
}
