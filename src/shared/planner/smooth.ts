const kernelCache = new Map<number, Float64Array>()

function kernelFor(sigma: number): Float64Array {
  let kernel = kernelCache.get(sigma)
  if (kernel) return kernel
  const radius = Math.max(1, Math.ceil(sigma * 3))
  kernel = new Float64Array(radius + 1)
  let sum = 0
  const inv2s2 = 1 / (2 * sigma * sigma)
  for (let j = 0; j <= radius; j++) {
    const w = Math.exp(-(j * j) * inv2s2)
    kernel[j] = w
    sum += j === 0 ? w : 2 * w
  }
  const invSum = 1 / sum
  for (let j = 0; j <= radius; j++) kernel[j] = kernel[j]! * invSum
  if (kernelCache.size > 32) kernelCache.clear()
  kernelCache.set(sigma, kernel)
  return kernel
}

/**
 * Average every value with its neighbours, near ones counting most (a normal
 * distribution, `sigma` in samples). It looks both ways, so the result moves
 * at the same time as the input instead of trailing behind, starts and stops
 * softly, and never leaves the range of the input. Beyond the ends the first
 * and last value continue.
 */
/**
 * Smooth `values` in-place with the exact same symmetric Gaussian kernel as `smooth`,
 * using only a tiny O(radius) ring buffer (~1 KB) instead of allocating a second full-length array.
 */
export function smoothInPlace(values: Float64Array, sigma: number): Float64Array {
  const n = values.length
  if (n <= 1) return values
  const kernel = kernelFor(sigma)
  const radius = kernel.length - 1
  let ringSize = 1
  while (ringSize <= radius) ringSize <<= 1
  const mask = ringSize - 1
  const hist = new Float64Array(ringSize)
  const firstVal = values[0]!
  const lastVal = values[n - 1]!
  let same = 0
  for (let k = 1; k <= radius && k < n && values[k] === firstVal; k++) same++
  let ahead = Math.min(radius, n - 1)
  let run = same === ahead ? Infinity : 0
  const k0 = kernel[0]!
  const innerEnd = n - radius
  for (let k = 0; k < n; k++) {
    const reach = k + radius < n ? k + radius : n - 1
    while (ahead < reach) {
      ahead++
      run = values[ahead] === values[ahead - 1] ? run + 1 : 0
    }
    const orig = values[k]!
    if (run >= ahead - (k > radius ? k - radius : 0)) {
      hist[k & mask] = orig
      continue
    }
    let v = orig * k0
    if (k >= radius && k < innerEnd) {
      for (let j = 1; j <= radius; j++) v += (hist[(k - j) & mask]! + values[k + j]!) * kernel[j]!
    } else {
      for (let j = 1; j <= radius; j++) {
        const l = k - j < 0 ? firstVal : hist[(k - j) & mask]!
        const r = k + j >= n ? lastVal : values[k + j]!
        v += (l + r) * kernel[j]!
      }
    }
    hist[k & mask] = orig
    values[k] = v
  }
  return values
}

export function smooth(values: Float64Array, sigma: number): Float64Array {
  return smoothInPlace(new Float64Array(values), sigma)
}
