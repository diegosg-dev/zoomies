import { LiveCamera, type HeldZoom } from '../planner/liveCamera'
import { partsOf } from '../planner/frames'
import type { ZoomSpeed, Rect, ScreenSize } from '../recording/types'
import type { CursorState } from '../render/cursor'

/** What the user does, `t` in seconds on the clock of the pictures; places in pixels of the filmed picture. */
export type StreamInput =
  | { t: number; type: 'move'; x: number; y: number }
  | { t: number; type: 'down' | 'up'; x: number; y: number; button: string }
  /** the pointer went off the filmed picture */
  | { t: number; type: 'leave' }
  /** the window the user works in, then the field in it where that is known */
  | { t: number; type: 'window'; areas: Rect[] }
  /** typing or scrolling */
  | { t: number; type: 'active' }
  /** a zoom by hand, until the next one; null = none */
  | { t: number; type: 'hold'; zoom: HeldZoom | null }

/** How far the stream runs behind reality, so that zooms can begin before the click. */
export const STREAM_DELAY_SEC = 1
/** The camera knows this much of the future. It needs about as long to arrive; the rest of the delay is for the pictures to get here. */
export const CAMERA_LEAD_SEC = 0.7
const CURSOR_SMOOTH_SEC = 0.06
const HISTORY_SEC = 3

interface Spot {
  t: number
  x: number
  y: number
  on: boolean
}

export interface StreamPicture {
  view: Rect
  cursor: CursorState
}

/**
 * Turns what the user does into camera and pointer, for pictures shown
 * STREAM_DELAY_SEC late. The camera is the one that is used while recording;
 * here it only hears everything a little early. Call `step` with increasing times.
 */
export class StreamDirector {
  private readonly camera = new LiveCamera()
  private ahead: StreamInput[] = []
  private track: Spot[] = []
  private clicks: CursorState['clicks'] = []
  private pressed = new Set<string>()

  constructor(private readonly screen: ScreenSize, how: { auto: boolean; speed: ZoomSpeed }) {
    this.camera.auto = how.auto
    this.camera.speed = how.speed
  }

  push(events: StreamInput[]): void {
    for (const e of events) {
      this.ahead.push(e)
      if (e.type === 'move' || e.type === 'down') this.track.push({ t: e.t, x: e.x, y: e.y, on: true })
      if (e.type === 'leave') {
        const last = this.track.at(-1)
        if (last) this.track.push({ ...last, t: e.t, on: false })
      } else if (e.type === 'down') this.clicks.push({ t: e.t, x: e.x, y: e.y, button: e.button })
    }
  }

  step(t: number): StreamPicture {
    const now = t + CAMERA_LEAD_SEC
    while (this.ahead[0] && this.ahead[0].t <= now) this.lead(this.ahead.shift()!)
    // a drag keeps the zoom for as long as it lasts
    if (this.pressed.size > 0) this.camera.input({ type: 'active' }, now)
    const { cx, cy, zoom } = this.camera.step(now)
    const { width, height } = this.screen
    const w = width / zoom
    const h = height / zoom
    this.forgetBefore(t - HISTORY_SEC)
    return { view: { x: cx * width - w / 2, y: cy * height - h / 2, w, h }, cursor: this.cursorAt(t) }
  }

  private lead(e: StreamInput): void {
    if (e.type === 'hold') return this.camera.hold(e.zoom)
    if (e.type === 'active') return this.camera.input(e, e.t)
    if (e.type === 'leave') return
    if (e.type === 'window') return this.camera.input({ type: 'window', areas: partsOf(e.areas, this.screen) }, e.t)
    const at = { x: e.x / this.screen.width, y: e.y / this.screen.height }
    if (e.type === 'up') this.pressed.delete(e.button)
    else {
      if (e.type === 'down') this.pressed.add(e.button)
      this.camera.input({ type: e.type === 'down' ? 'click' : 'move', ...at }, e.t)
    }
  }

  private spotAt(t: number): Spot | null {
    const tr = this.track
    if (tr.length === 0 || t < tr[0]!.t) return null
    let lo = 0
    let hi = tr.length
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (tr[mid]!.t <= t) lo = mid
      else hi = mid
    }
    const a = tr[lo]!
    const b = tr[lo + 1]
    // after a longer gap the mouse had been standing still
    if (!b || !a.on || !b.on || b.t - a.t > 0.1) return a
    const u = (t - a.t) / (b.t - a.t)
    return { t, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, on: true }
  }

  /** Averaged around t, not before it: smooth without trailing the real pointer. */
  private cursorAt(t: number): CursorState {
    const clicks = this.clicks.filter((c) => c.t <= t)
    const now = this.spotAt(t)
    if (!now) return { x: 0, y: 0, visible: false, clicks }
    let x = 0
    let y = 0
    let n = 0
    for (let i = -4; i <= 4; i++) {
      const p = this.spotAt(t + (i / 4) * CURSOR_SMOOTH_SEC)
      if (!p) continue
      x += p.x
      y += p.y
      n++
    }
    return { x: x / n, y: y / n, visible: now.on, clicks }
  }

  private forgetBefore(t: number): void {
    this.clicks = this.clicks.filter((c) => c.t >= t)
    let drop = 0
    while (drop + 1 < this.track.length && this.track[drop + 1]!.t < t) drop++
    if (drop > 0) this.track.splice(0, drop)
  }
}
