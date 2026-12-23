/** Distances between marks that read well, in seconds. */
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]

/** Distance between labelled marks so that they stay at least `minPx` apart. */
export const tickStep = (pxPerSec: number, minPx = 84): number => STEPS.find((s) => s * pxPerSec >= minPx) ?? 3600

/** 1:05, 1:01:05, and with `digits` 1:05.4 */
export function clock(sec: number, digits = 0): string {
  const f = 10 ** digits
  const all = Math.floor(Math.max(0, sec) * f + 1e-6)
  const whole = Math.floor(all / f)
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = String(whole % 60).padStart(2, '0')
  const rest = digits > 0 ? '.' + String(all % f).padStart(digits, '0') : ''
  return (h > 0 ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + `:${s}${rest}`
}

/** "about 40 seconds", in words */
export function roughly(sec: number): string {
  if (sec < 50) return `${Math.max(5, Math.ceil(sec / 5) * 5)} seconds`
  const min = Math.round(sec / 60)
  if (min < 60) return min <= 1 ? '1 minute' : `${min} minutes`
  const h = Math.floor(min / 60)
  return `${h} h ${min % 60} min`
}
