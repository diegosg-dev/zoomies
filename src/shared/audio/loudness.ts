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
 * Loudest sample of each of `count` equal parts, 0..1, for drawing a waveform.
 * The result is scaled so that a quiet recording still fills the track.
 */
export function peaks(samples: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count)
  const step = samples.length / count
  let top = 0
  for (let i = 0; i < count; i++) {
    let max = 0
    const end = Math.min(samples.length, Math.floor((i + 1) * step))
    for (let j = Math.floor(i * step); j < end; j++) max = Math.max(max, Math.abs(samples[j]!))
    out[i] = max
    top = Math.max(top, max)
  }
  // pure noise stays small instead of being blown up to full height
  const gain = 1 / Math.max(0.05, top)
  for (let i = 0; i < count; i++) out[i]! *= gain
  return out
}
