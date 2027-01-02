import type { RecordedEvent } from '../recording/types'

export interface CursorClick {
  t: number
  x: number
  y: number
  button: string
}

export interface CursorState {
  x: number
  y: number
  visible: boolean
  clicks: CursorClick[]
}

export interface CursorOptions {
  /** width of the smoothing window (standard deviation), seconds */
  sigmaSec: number
  /** a gap longer than this between mouse events means the mouse stood still */
  stillGapSec: number
}

export const defaultCursorOptions = (): CursorOptions => ({ sigmaSec: 0.045, stillGapSec: 0.1 })

const HZ = 120
const EMPTY_CLICKS: CursorClick[] = []

export interface CursorTrack {
  t0: number
  xs: Float32Array
  ys: Float32Array
  clicks: CursorClick[]
}

const cursorKernelCache = new Map<number, Float64Array>()

function cursorKernelFor(sigmaSec: number): Float64Array {
  let kernel = cursorKernelCache.get(sigmaSec)
  if (kernel) return kernel
  const radius = Math.max(1, Math.ceil(sigmaSec * 3 * HZ))
  kernel = new Float64Array(radius + 1)
  let sum = 0
  const inv2s2 = 1 / (2 * sigmaSec * sigmaSec)
  for (let j = 0; j <= radius; j++) {
    const tj = j / HZ
    const w = Math.exp(-(tj * tj) * inv2s2)
    kernel[j] = w
    sum += j === 0 ? w : 2 * w
  }
  const invSum = 1 / sum
  for (let j = 0; j <= radius; j++) kernel[j] = kernel[j]! * invSum
  if (cursorKernelCache.size > 16) cursorKernelCache.clear()
  cursorKernelCache.set(sigmaSec, kernel)
  return kernel
}

/**
 * Resample the mouse events to a steady rate and smooth them with a symmetric
 * window. Being symmetric it adds no lag: the drawn cursor is where the mouse
 * was, reaches every point it stopped at, and sits on the target when a click
 * lands. (Smoothing only from past events, as before, did none of these.)
 */
function buildTrack(events: RecordedEvent[], opts: CursorOptions): CursorTrack | null {
  const pts: Array<Extract<RecordedEvent, { x: number; y: number }>> = []
  const clicks: CursorClick[] = []
  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx]!
    if (e.type === 'click') clicks.push({ t: e.t, x: e.x, y: e.y, button: e.button })
    if ('x' in e && 'y' in e) pts.push(e)
  }
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (!first || !last) return null

  const kernel = cursorKernelFor(opts.sigmaSec)
  const radius = kernel.length - 1
  const n = Math.ceil((last.t - first.t) * HZ) + 2 * radius + 1
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)
  const invHz = 1 / HZ
  let i = 0
  const ptsLen = pts.length
  for (let k = 0; k < n; k++) {
    const t = first.t + k * invHz
    while (i + 1 < ptsLen && pts[i + 1]!.t <= t) i++
    const a = pts[i]!
    const b = pts[i + 1]
    if (b && b.t > a.t) {
      const from = b.t - a.t > opts.stillGapSec ? b.t - invHz : a.t
      const u = t > from ? (t - from) / (b.t - from) : 0
      xs[k] = a.x + (b.x - a.x) * u
      ys[k] = a.y + (b.y - a.y) * u
    } else {
      xs[k] = a.x
      ys[k] = a.y
    }
  }

  let ringSize = 1
  while (ringSize <= radius) ringSize <<= 1
  const mask = ringSize - 1
  const histX = new Float32Array(ringSize)
  const histY = new Float32Array(ringSize)
  const firstX = xs[0]!
  const firstY = ys[0]!
  const lastX = xs[n - 1]!
  const lastY = ys[n - 1]!
  let same = 0
  for (let k = 1; k <= radius && k < n && xs[k] === firstX && ys[k] === firstY; k++) same++
  let ahead = Math.min(radius, n - 1)
  let run = same === ahead ? Infinity : 0
  const k0 = kernel[0]!
  const innerEnd = n - radius
  for (let k = 0; k < n; k++) {
    const reach = k + radius < n ? k + radius : n - 1
    while (ahead < reach) {
      ahead++
      run = xs[ahead] === xs[ahead - 1] && ys[ahead] === ys[ahead - 1] ? run + 1 : 0
    }
    const ox = xs[k]!
    const oy = ys[k]!
    if (run >= ahead - (k > radius ? k - radius : 0)) {
      histX[k & mask] = ox
      histY[k & mask] = oy
      continue
    }
    let x = ox * k0
    let y = oy * k0
    if (k >= radius && k < innerEnd) {
      for (let j = 1; j <= radius; j++) {
        const w = kernel[j]!
        const hi = (k - j) & mask
        x += (histX[hi]! + xs[k + j]!) * w
        y += (histY[hi]! + ys[k + j]!) * w
      }
    } else {
      for (let j = 1; j <= radius; j++) {
        const w = kernel[j]!
        const hi = (k - j) & mask
        const lx = k - j < 0 ? firstX : histX[hi]!
        const ly = k - j < 0 ? firstY : histY[hi]!
        const rx = k + j >= n ? lastX : xs[k + j]!
        const ry = k + j >= n ? lastY : ys[k + j]!
        x += (lx + rx) * w
        y += (ly + ry) * w
      }
    }
    histX[k & mask] = ox
    histY[k & mask] = oy
    xs[k] = x
    ys[k] = y
  }
  return { t0: first.t, xs, ys, clicks }
}

// Recorded events never change, so each list is prepared once and every frame
// after that is a lookup. Walking all events per frame made long exports
// quadratically slower.
interface TrackCache {
  lastOpts: CursorOptions
  lastTrack: CursorTrack | null
  byOpts: Map<string, CursorTrack | null>
}
const tracks = new WeakMap<RecordedEvent[], TrackCache>()

export function cursorTrackFor(events: RecordedEvent[], opts: CursorOptions): CursorTrack | null {
  let entry = tracks.get(events)
  if (entry) {
    if (entry.lastOpts === opts) return entry.lastTrack
    const key = `${opts.sigmaSec}:${opts.stillGapSec}`
    let track = entry.byOpts.get(key)
    if (track === undefined) entry.byOpts.set(key, (track = buildTrack(events, opts)))
    entry.lastOpts = opts
    entry.lastTrack = track
    return track
  }
  const track = buildTrack(events, opts)
  const byOpts = new Map<string, CursorTrack | null>()
  byOpts.set(`${opts.sigmaSec}:${opts.stillGapSec}`, track)
  tracks.set(events, { lastOpts: opts, lastTrack: track, byOpts })
  return track
}

function upperBoundClicks(clicks: CursorClick[], t: number): number {
  let lo = 0
  let hi = clicks.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (clicks[mid]!.t <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

function lowerBoundClicks(clicks: CursorClick[], t: number, hi: number): number {
  let lo = 0
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (clicks[mid]!.t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Smoothed cursor position from a pre-resolved track without allocating a clicks array. */
export function cursorPosFromTrack(track: CursorTrack | null, t: number): { x: number; y: number; visible: boolean } {
  if (!track || t < track.t0) return { x: 0, y: 0, visible: false }
  const n = track.xs.length
  const pos = Math.min(n - 1, (t - track.t0) * HZ)
  const i = Math.floor(pos)
  const j = i + 1 < n ? i + 1 : i
  const u = pos - i
  return {
    x: track.xs[i]! + (track.xs[j]! - track.xs[i]!) * u,
    y: track.ys[i]! + (track.ys[j]! - track.ys[i]!) * u,
    visible: true
  }
}

/** Smoothed cursor state from a pre-resolved track. */
export function cursorStateFromTrack(track: CursorTrack | null, t: number, recentSec?: number): CursorState {
  if (!track || t < track.t0) return { x: 0, y: 0, visible: false, clicks: EMPTY_CLICKS }
  const n = track.xs.length
  const pos = Math.min(n - 1, (t - track.t0) * HZ)
  const i = Math.floor(pos)
  const j = i + 1 < n ? i + 1 : i
  const u = pos - i
  const clicks = track.clicks
  if (clicks.length === 0) {
    return {
      x: track.xs[i]! + (track.xs[j]! - track.xs[i]!) * u,
      y: track.ys[i]! + (track.ys[j]! - track.ys[i]!) * u,
      visible: true,
      clicks: EMPTY_CLICKS
    }
  }
  const hi = upperBoundClicks(clicks, t)
  const lo = recentSec !== undefined ? lowerBoundClicks(clicks, t - recentSec, hi) : 0
  return {
    x: track.xs[i]! + (track.xs[j]! - track.xs[i]!) * u,
    y: track.ys[i]! + (track.ys[j]! - track.ys[i]!) * u,
    visible: true,
    clicks: lo >= hi ? EMPTY_CLICKS : clicks.slice(lo, hi)
  }
}

/** Smoothed cursor position at time t without allocating a clicks array. */
export function cursorPosAt(events: RecordedEvent[], t: number, opts: CursorOptions): { x: number; y: number; visible: boolean } {
  return cursorPosFromTrack(cursorTrackFor(events, opts), t)
}

/** Smoothed cursor position at time t, plus clicks up to t (optionally only within `recentSec`). Events must be sorted by t. */
export function cursorStateAt(events: RecordedEvent[], t: number, opts: CursorOptions, recentSec?: number): CursorState {
  return cursorStateFromTrack(cursorTrackFor(events, opts), t, recentSec)
}
