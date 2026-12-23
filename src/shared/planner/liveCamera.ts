import { clampCenter, defaultPlannerOptions, type CameraState } from './zoomPlanner'

/** What the user does in the filmed area; places as parts (0..1) of its width and height. */
export type LiveInput = { type: 'move' | 'click'; x: number; y: number } | { type: 'active' }

/** A zoom the user holds while recording. */
export interface HeldZoom {
  x: number
  y: number
  /** stays there instead of following the pointer */
  still: boolean
}

const WHOLE = { width: 1, height: 1 }
const { maxZoom, followDeadZone } = defaultPlannerOptions(WHOLE, 0)
/** With nothing more to do the camera leaves after this. The finished video knows what comes next and can leave sooner. */
const HOLD_SEC = 5
/** speed of the movement; a zoom takes about a second, as in the finished video */
const PULL = 5.2
/** longer pauses between two pictures would make the camera jump */
const MAX_STEP_SEC = 0.1

/**
 * The camera while recording. The planner of the finished video knows the whole
 * recording and moves before a click; this one can only react. So it shows where
 * and when there will be a zoom, a moment later and less elegantly.
 */
export class LiveCamera {
  auto = true
  private held: HeldZoom | null = null
  private pointer = { x: 0.5, y: 0.5 }
  private target = { x: 0.5, y: 0.5 }
  /** an automatic zoom lasts until then */
  private until = -Infinity
  private last: number | null = null
  private at = { cx: 0.5, cy: 0.5, zoom: 0 } // zoom as a logarithm, which the eye sees as an even speed
  private speed = { cx: 0, cy: 0, zoom: 0 }

  hold(zoom: HeldZoom | null): void {
    if (zoom) this.target = { x: zoom.x, y: zoom.y }
    this.held = zoom
    if (!zoom) this.until = -Infinity
  }

  input(e: LiveInput, now: number): void {
    if (e.type === 'active') {
      // typing and scrolling keep a zoom going but never start one
      if (now < this.until) this.until = now + HOLD_SEC
      return
    }
    this.pointer = { x: e.x, y: e.y }
    if (e.type === 'click') {
      if (!this.held && now > this.until) this.target = { ...this.pointer }
      this.until = now + HOLD_SEC
    }
    this.follow(now)
  }

  zoomed(now: number): boolean {
    return this.held !== null || (this.auto && now < this.until)
  }

  /** The camera at this moment; call it for every picture. */
  step(now: number): CameraState {
    const dt = Math.min(MAX_STEP_SEC, Math.max(0, now - (this.last ?? now)))
    this.last = now
    const zoom = this.zoomed(now) ? maxZoom : 1
    const goal = clampCenter(zoom > 1 ? this.target.x : 0.5, zoom > 1 ? this.target.y : 0.5, zoom, WHOLE)
    // a spring that never swings past its goal
    const fade = Math.exp(-PULL * dt)
    const pull = (k: 'cx' | 'cy' | 'zoom', to: number): void => {
      const off = this.at[k] - to
      const push = this.speed[k] + PULL * off
      this.at[k] = to + (off + push * dt) * fade
      this.speed[k] = (this.speed[k] - PULL * push * dt) * fade
    }
    pull('cx', goal.cx)
    pull('cy', goal.cy)
    pull('zoom', Math.log(zoom))
    return clampCenter(this.at.cx, this.at.cy, Math.exp(this.at.zoom), WHOLE)
  }

  /** Like the planner: the pointer may move freely in the middle of the picture. */
  private follow(now: number): void {
    if (!this.zoomed(now) || this.held?.still) return
    const free = followDeadZone / maxZoom
    const chase = (v: number, to: number): number => (to > v + free ? to - free : to < v - free ? to + free : v)
    const c = clampCenter(chase(this.target.x, this.pointer.x), chase(this.target.y, this.pointer.y), maxZoom, WHOLE)
    this.target = { x: c.cx, y: c.cy }
  }
}
