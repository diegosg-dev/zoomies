/**
 * Average every value with its neighbours, near ones counting most (a normal
 * distribution, `sigma` in samples). It looks both ways, so the result moves
 * at the same time as the input instead of trailing behind, starts and stops
 * softly, and never leaves the range of the input. Beyond the ends the first
 * and last value continue.
 */
export function smooth(values: Float64Array, sigma: number): Float64Array {
  const n = values.length
  const radius = Math.max(1, Math.ceil(sigma * 3))
  const kernel = Array.from({ length: radius + 1 }, (_, j) => Math.exp(-(j * j) / (2 * sigma * sigma)))
  const sum = kernel.reduce((s, v, j) => s + (j === 0 ? v : 2 * v), 0)
  const out = new Float64Array(n)
  // most of a recording stands still: count how long the value has been the same
  let same = 0
  for (let k = 1; k <= radius && k < n && values[k] === values[0]; k++) same++
  let ahead = Math.min(radius, n - 1)
  let run = same === ahead ? Infinity : 0 // samples up to `ahead` that equal it
  for (let k = 0; k < n; k++) {
    const reach = Math.min(n - 1, k + radius)
    while (ahead < reach) {
      ahead++
      run = values[ahead] === values[ahead - 1] ? run + 1 : 0
    }
    if (run >= ahead - Math.max(0, k - radius)) {
      out[k] = values[k]!
      continue
    }
    let v = values[k]! * kernel[0]!
    for (let j = 1; j <= radius; j++) v += (values[Math.max(0, k - j)]! + values[Math.min(n - 1, k + j)]!) * kernel[j]!
    out[k] = v / sum
  }
  return out
}
