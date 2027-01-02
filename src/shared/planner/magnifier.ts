import type { RecordedEvent, ScreenSize } from '../recording/types'
import { smoothInPlace } from './smooth'
import { glide, type ZoomSegment } from './zoomPlanner'

/**
 * The magnifying glass: a round glass over the spot that matters, while the
 * rest of the picture stays where it is. Planned like the camera, with the
 * whole way of the pointer known in advance, so it glides without lagging.
 */

export interface GlassState {
  /** what it shows, in pixels of the recorded screen */
  x: number
  y: number
  /** how much larger than around it, already growing or shrinking with `open` */
  zoom: number
  /** 0 = not there, 1 = fully open */
  open: number
}

export interface GlassPath {
  start: number
  end: number
  /** a glass that pops up instead of growing */
  instant: boolean
  zoom: number
  /** positions at a steady rate, the first at `start` */
  xs: Float64Array
  ys: Float64Array
}

/** width of the glass as a share of the shorter side of the video */
export const GLASS_SIZE = 0.52
const HZ = 60
const OPEN_SEC = 0.42
/** The glass ignores the pointer while it stays within this share of what it shows. */
const DEAD_ZONE = 0.12
const FOLLOW_SMOOTH_SEC = 0.12

export interface GlassOptions {
  screen: ScreenSize
  durationSec: number
  /** no glass opens or moves softly: every place is cut to */
  instant?: boolean
}

/** Plan every glass among the zooms; `events` and zooms are on the same clock. */
export function planGlasses(zooms: ZoomSegment[], events: RecordedEvent[], opts: GlassOptions): GlassPath[] {
  const glassZooms = zooms.filter((z) => z.glass)
  if (glassZooms.length === 0) return []
  const { screen } = opts
  const pointer = events.filter((e): e is Extract<RecordedEvent, { x: number; y: number }> => 'x' in e && 'y' in e)
  return glassZooms.map((z) => {
    // it stays open while it closes
    const end = Math.min(opts.durationSec, z.end + OPEN_SEC)
    const n = Math.max(2, Math.ceil((end - z.start) * HZ) + 1)
    const xs = new Float64Array(n).fill(z.x)
    const ys = new Float64Array(n).fill(z.y)
    if (!z.still) {
      const dead = (GLASS_SIZE * Math.min(screen.width, screen.height) * DEAD_ZONE) / z.zoom
      let { x, y } = z
      let i = 0
      for (let k = 0; k < n; k++) {
        const t = Math.min(z.end, z.start + k / HZ)
        while (i + 1 < pointer.length && pointer[i + 1]!.t <= t) i++
        const p = pointer[i]
        // before the action it waits where the action will be
        if (p && p.t >= z.actionT0) {
          const d = Math.hypot(p.x - x, p.y - y)
          if (d > dead) {
            x += ((p.x - x) * (d - dead)) / d
            y += ((p.y - y) * (d - dead)) / d
          }
        }
        xs[k] = x
        ys[k] = y
      }
    }
    return {
      start: z.start, end, instant: opts.instant === true || z.instant === true, zoom: z.zoom,
      xs: smoothInPlace(xs, FOLLOW_SMOOTH_SEC * HZ), ys: smoothInPlace(ys, FOLLOW_SMOOTH_SEC * HZ)
    }
  })
}

/** The glass at time t, or null when there is none. */
export function glassAt(paths: GlassPath[], t: number): GlassState | null {
  if (paths.length === 0) return null
  // when one is still closing, the next one counts
  let g: GlassPath | null = null
  for (let i = paths.length - 1; i >= 0; i--) {
    const p = paths[i]!
    if (t >= p.start && t < p.end) {
      g = p
      break
    }
  }
  if (!g) return null
  const closes = g.end - OPEN_SEC
  if (g.instant && t >= closes) return null
  const open = g.instant ? 1 : Math.min(glide((t - g.start) / OPEN_SEC), 1 - glide((t - closes) / OPEN_SEC))
  if (open <= 0) return null
  const at = Math.min(g.xs.length - 1, (t - g.start) * HZ)
  const i = Math.floor(at)
  const j = Math.min(g.xs.length - 1, i + 1)
  return {
    x: g.xs[i]! + (g.xs[j]! - g.xs[i]!) * (at - i),
    y: g.ys[i]! + (g.ys[j]! - g.ys[i]!) * (at - i),
    zoom: 1 + (g.zoom - 1) * open,
    open
  }
}
