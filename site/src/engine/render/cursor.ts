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

interface CursorTrack {
  t0: number
  xs: Float32Array
  ys: Float32Array
  clicks: CursorClick[]
}

/**
 * Resample the mouse events to a steady rate and smooth them with a symmetric
 * window. Being symmetric it adds no lag: the drawn cursor is where the mouse
 * was, reaches every point it stopped at, and sits on the target when a click
 * lands. (Smoothing only from past events, as before, did none of these.)
 */
function buildTrack(events: RecordedEvent[], opts: CursorOptions): CursorTrack | null {
  const pts: Array<{ t: number; x: number; y: number }> = []
  const clicks: CursorClick[] = []
  for (const e of events) {
    if (e.type === 'click') clicks.push({ t: e.t, x: e.x, y: e.y, button: e.button })
    if ('x' in e && 'y' in e) pts.push({ t: e.t, x: e.x, y: e.y })
  }
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (!first || !last) return null

  const radius = Math.max(1, Math.ceil(opts.sigmaSec * 3 * HZ))
  // room after the last event for the smoothed path to come to rest on it
  const n = Math.ceil((last.t - first.t) * HZ) + 2 * radius + 1
  const rawX = new Float32Array(n)
  const rawY = new Float32Array(n)
  let i = 0
  for (let k = 0; k < n; k++) {
    const t = first.t + k / HZ
    while (i + 1 < pts.length && pts[i + 1]!.t <= t) i++
    const a = pts[i]!
    const b = pts[i + 1]
    let u = 0
    if (b && b.t > a.t) {
      const from = b.t - a.t > opts.stillGapSec ? b.t - 1 / HZ : a.t
      u = Math.max(0, (t - from) / (b.t - from))
    }
    rawX[k] = b ? a.x + (b.x - a.x) * u : a.x
    rawY[k] = b ? a.y + (b.y - a.y) * u : a.y
  }

  const kernel = Array.from({ length: 2 * radius + 1 }, (_, j) =>
    Math.exp(-(((j - radius) / HZ) ** 2) / (2 * opts.sigmaSec * opts.sigmaSec))
  )
  const sum = kernel.reduce((s, v) => s + v, 0)
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    let x = 0
    let y = 0
    for (let j = -radius; j <= radius; j++) {
      const q = Math.max(0, Math.min(n - 1, k + j))
      const w = kernel[j + radius]!
      x += rawX[q]! * w
      y += rawY[q]! * w
    }
    xs[k] = x / sum
    ys[k] = y / sum
  }
  return { t0: first.t, xs, ys, clicks }
}

// Recorded events never change, so each list is prepared once and every frame
// after that is a lookup. Walking all events per frame made long exports
// quadratically slower.
const tracks = new WeakMap<RecordedEvent[], Map<string, CursorTrack | null>>()

function trackFor(events: RecordedEvent[], opts: CursorOptions): CursorTrack | null {
  const key = `${opts.sigmaSec}:${opts.stillGapSec}`
  let byOpts = tracks.get(events)
  if (!byOpts) tracks.set(events, (byOpts = new Map()))
  let track = byOpts.get(key)
  if (track === undefined) byOpts.set(key, (track = buildTrack(events, opts)))
  return track
}

/** Smoothed cursor position at time t, plus every click up to t. Events must be sorted by t. */
export function cursorStateAt(events: RecordedEvent[], t: number, opts: CursorOptions): CursorState {
  const track = trackFor(events, opts)
  if (!track || t < track.t0) return { x: 0, y: 0, visible: false, clicks: [] }
  const n = track.xs.length
  const pos = Math.min(n - 1, (t - track.t0) * HZ)
  const i = Math.floor(pos)
  const j = Math.min(n - 1, i + 1)
  const u = pos - i
  return {
    x: track.xs[i]! + (track.xs[j]! - track.xs[i]!) * u,
    y: track.ys[i]! + (track.ys[j]! - track.ys[i]!) * u,
    visible: true,
    clicks: track.clicks.filter((c) => c.t <= t)
  }
}
