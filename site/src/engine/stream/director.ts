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
  | { t: number; type: 'typing' }
  | { t: number; type: 'scroll' }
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

const EMPTY_CLICKS: CursorState['clicks'] = []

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
  private aheadHead = 0
  private track: Spot[] = []
  private trackHead = 0
  private clicks: CursorState['clicks'] = []
  private clicksHead = 0
  private pressed = new Set<string>()
  private readonly scratchSpot: Spot = { t: 0, x: 0, y: 0, on: true }

  constructor(private readonly screen: ScreenSize, how: { auto: boolean; speed: ZoomSpeed }) {
    this.camera.auto = how.auto
    this.camera.speed = how.speed
  }

  push(events: StreamInput[]): void {
    for (const e of events) {
      this.ahead.push(e)
      if (e.type === 'move' || e.type === 'down') this.track.push({ t: e.t, x: e.x, y: e.y, on: true })
      if (e.type === 'leave') {
        const last = this.track.length > this.trackHead ? this.track[this.track.length - 1] : undefined
        if (last) this.track.push({ ...last, t: e.t, on: false })
      } else if (e.type === 'down') this.clicks.push({ t: e.t, x: e.x, y: e.y, button: e.button })
    }
  }

  step(t: number): StreamPicture {
    const now = t + CAMERA_LEAD_SEC
    while (this.aheadHead < this.ahead.length && this.ahead[this.aheadHead]!.t <= now) {
      this.lead(this.ahead[this.aheadHead++]!)
    }
    if (this.aheadHead === this.ahead.length) {
      this.ahead.length = 0
      this.aheadHead = 0
    } else if (this.aheadHead > 128) {
      this.ahead.splice(0, this.aheadHead)
      this.aheadHead = 0
    }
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
    if (e.type === 'hold') return this.camera.hold(e.zoom, e.t)
    if (e.type === 'typing' || e.type === 'scroll') return this.camera.input({ type: e.type === 'scroll' ? 'scroll' : 'active' }, e.t)
    if (e.type === 'leave') return
    if (e.type === 'window') return this.camera.input({ type: 'window', areas: partsOf(e.areas, this.screen) }, e.t)
    const at = { x: e.x / this.screen.width, y: e.y / this.screen.height }
    if (e.type === 'up') this.pressed.delete(e.button)
    else {
      if (e.type === 'down') this.pressed.add(e.button)
      this.camera.input({ type: e.type === 'down' ? 'click' : 'move', ...at }, e.t)
    }
  }

  private spotAt(t: number, out: Spot): boolean {
    const tr = this.track
    const base = this.trackHead
    const len = tr.length
    if (base >= len || t < tr[base]!.t) return false
    let lo = base
    let hi = len
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (tr[mid]!.t <= t) lo = mid
      else hi = mid
    }
    const a = tr[lo]!
    const b = lo + 1 < len ? tr[lo + 1] : undefined
    // after a longer gap the mouse had been standing still
    if (!b || !a.on || !b.on || b.t - a.t > 0.1) {
      out.t = a.t
      out.x = a.x
      out.y = a.y
      out.on = a.on
      return true
    }
    const u = (t - a.t) / (b.t - a.t)
    out.t = t
    out.x = a.x + (b.x - a.x) * u
    out.y = a.y + (b.y - a.y) * u
    out.on = true
    return true
  }

  /** Averaged around t, not before it: smooth without trailing the real pointer. */
  private cursorAt(t: number): CursorState {
    let clickEnd = this.clicksHead
    const clicksLen = this.clicks.length
    while (clickEnd < clicksLen && this.clicks[clickEnd]!.t <= t) clickEnd++
    const clicks = clickEnd === this.clicksHead ? EMPTY_CLICKS : this.clicks.slice(this.clicksHead, clickEnd)
    const p = this.scratchSpot
    if (!this.spotAt(t, p)) return { x: 0, y: 0, visible: false, clicks }
    const visible = p.on
    let x = 0
    let y = 0
    let n = 0
    for (let i = -4; i <= 4; i++) {
      if (!this.spotAt(t + (i / 4) * CURSOR_SMOOTH_SEC, p)) continue
      x += p.x
      y += p.y
      n++
    }
    return { x: x / n, y: y / n, visible, clicks }
  }

  private forgetBefore(t: number): void {
    while (this.clicksHead < this.clicks.length && this.clicks[this.clicksHead]!.t < t) this.clicksHead++
    if (this.clicksHead === this.clicks.length) {
      this.clicks.length = 0
      this.clicksHead = 0
    } else if (this.clicksHead > 64) {
      this.clicks.splice(0, this.clicksHead)
      this.clicksHead = 0
    }
    const len = this.track.length
    while (this.trackHead + 1 < len && this.track[this.trackHead + 1]!.t < t) this.trackHead++
    if (this.trackHead > 128) {
      this.track.splice(0, this.trackHead)
      this.trackHead = 0
    }
  }
}
