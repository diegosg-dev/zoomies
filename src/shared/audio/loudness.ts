/** Quieter than this shows as nothing, dBFS. */
const FLOOR_DB = -60

/** Loudness of samples as the height of a meter, 0..1, on the scale people hear. */
export function loudness(samples: Float32Array): number {
  let sum = 0
  for (const s of samples) sum += s * s
  const db = 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-12)
  return Math.min(1, Math.max(0, 1 - db / FLOOR_DB))
}

/**
 * Loudest sample of each of `count` equal parts, 0..1, for drawing a waveform. Fed in
 * pieces, so that long sound never has to be in memory at once.
 */
export class WaveformMeter {
  private readonly tops: Float32Array
  private seen = 0

  /** `length`: samples of one channel that will come */
  constructor(count: number, private readonly length: number) {
    this.tops = new Float32Array(count)
  }

  /** 16-bit samples of all channels, taking turns; the first channel counts */
  push(samples: Int16Array, channels = 1): void {
    const { tops, length } = this
    const count = tops.length
    const frames = Math.floor(samples.length / channels)
    if (frames <= 0 || count === 0) return
    let done = 0
    while (done < frames) {
      const globalPos = this.seen + done
      const bin = Math.min(count - 1, Math.floor((globalPos * count) / length))
      // Last frame index (exclusive) that still maps to `bin`
      const binEndGlobal = bin === count - 1 ? length : Math.ceil(((bin + 1) * length) / count)
      const take = Math.max(1, Math.min(frames - done, binEndGlobal - globalPos))
      let peak = 0
      for (let i = done * channels, end = (done + take) * channels; i < end; i += channels) {
        const s = samples[i]!
        const a = s < 0 ? -s : s
        if (a > peak) peak = a
      }
      const height = peak / 32768
      if (height > tops[bin]!) tops[bin] = height
      done += take
    }
    this.seen += frames
  }

  /** scaled so that a quiet recording still fills the track */
  result(): Float32Array {
    const tops = this.tops
    // pure noise stays small instead of being blown up to full height
    let max = 0.05
    for (let i = 0; i < tops.length; i++) if (tops[i]! > max) max = tops[i]!
    const gain = 1 / max
    const out = new Float32Array(tops.length)
    for (let i = 0; i < tops.length; i++) out[i] = tops[i]! * gain
    return out
  }
}
