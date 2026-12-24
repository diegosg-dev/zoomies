import type { TimeRange } from '../recording/types'

/**
 * Finds out when much of the screen changed, without decoding anything: an
 * encoder needs many bytes for a picture that differs from the one before.
 * A blinking caret or a small spinner needs 2 to 10 kB per second at 1080p,
 * scrolling 60 to 170, a video playing in a part of the screen 150 to 500
 * (measured with libx264 and h264_qsv as they record).
 */
const BYTES_PER_PIXEL = 0.012
/**
 * Encoders improve a detailed picture that stands still, in one large step
 * after each complete picture: a photo on the desktop would look like movement
 * all the time. Real movement is spread over many pictures, so the largest few
 * of every second do not count.
 */
const LARGEST_LEFT_OUT = 3

/** `list`: what FFmpeg's `framecrc` prints for the copied video. */
export function busyFrom(list: string, pixels: number): TimeRange[] {
  const base = /^#tb 0: (\d+)\/(\d+)/m.exec(list)
  if (!base || pixels <= 0) return []
  const unit = Number(base[1]) / Number(base[2])
  const sizes = new Map<number, number[]>()
  for (const line of list.split('\n')) {
    // complete pictures are always large; only the others say what changed, and only they carry a flag
    const m = /^0,\s*-?\d+,\s*(-?\d+),\s*\d+,\s*(\d+),.*F=/.exec(line)
    if (!m) continue
    const second = Math.floor(Number(m[1]) * unit)
    const all = sizes.get(second)
    if (all) all.push(Number(m[2]))
    else sizes.set(second, [Number(m[2])])
  }
  const out: TimeRange[] = []
  for (const [second, all] of [...sizes].sort((a, b) => a[0] - b[0])) {
    const sum = all.sort((a, b) => b - a).slice(LARGEST_LEFT_OUT).reduce((n, size) => n + size, 0)
    if (second < 0 || sum < pixels * BYTES_PER_PIXEL) continue
    const last = out.at(-1)
    if (last && last.end === second) last.end++
    else out.push({ start: second, end: second + 1 })
  }
  return out
}
