import type { Rect, ZoomSpeed } from '../recording/types'
import { contains, fitting, showAll, shows, zoomFor } from './frames'
import { clampCenter, defaultPlannerOptions, MIN_FIT_ZOOM, PACE, recenter, type CameraState } from './zoomPlanner'

/** What the user does in the filmed area; places as parts (0..1) of its width and height. */
export type LiveInput =
  | { type: 'move' | 'click'; x: number; y: number }
  | { type: 'active' }
  /** the window the user works in, then the field in it where that is known; until the next one */
  | { type: 'window'; areas: Rect[] }

/** A zoom the user holds while recording. */
export interface HeldZoom {
  x: number
  y: number
  /** stays there instead of following the pointer */
  still: boolean
  /** how close, 1 = the whole picture */
  zoom: number
}

const WHOLE = { width: 1, height: 1 }
/** frames.ts thinks in pixels: the filmed area as if it had this many in both directions */
const GRID = 2000
const GRID_SCREEN = { width: GRID, height: GRID }
const { maxZoom, followFree } = defaultPlannerOptions(WHOLE, 0)
export const NORMAL_ZOOM = maxZoom
export const CLOSEST_ZOOM = 5
/** one step of the wheel or a key */
export const ZOOM_STEP = 1.25
/** With nothing more to do the camera leaves after this. The finished video knows what comes next and can leave sooner. */
const HOLD_SEC = 5
/** closer to the whole picture than this is the whole picture */
export const BARELY_ZOOM = 1.1
/** speed of zooming in and out; it takes about a second, as in the finished video */
const PULL = 5.2
/** speed of going to another place, a little calmer */
const PAN_PULL = 4.2
/** ...but it hurries when the pointer would leave the picture */
const HURRY = 3
/** longer pauses between two pictures would make the camera jump */
const MAX_STEP_SEC = 0.1
/** A pointer that comes back sooner than this was only passing by... */
const PASSING_SEC = 0.3
/** ...unless it is about to leave the picture, in shares of the view from the middle. */
const LEAVING = 0.44

/** The zoom that shows an area drawn from one corner to the other, all of it; null when that is nearly everything. */
export function zoomOnArea(a: { x: number; y: number }, b: { x: number; y: number }): HeldZoom | null {
  const zoom = Math.min(CLOSEST_ZOOM, 1 / Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), 0.01))
  if (zoom < BARELY_ZOOM) return null
  const c = clampCenter((a.x + b.x) / 2, (a.y + b.y) / 2, zoom, WHOLE)
  return { x: c.cx, y: c.cy, still: true, zoom }
}

/**
 * The camera while recording. The planner of the finished video knows the whole
 * recording; this one can only react. Otherwise it behaves the same: it stands
 * still while the pointer works in the free part of the picture, and goes
 * after it once when it leaves.
 */
export class LiveCamera {
  auto = true
  speed: ZoomSpeed = 'normal'
  private held: HeldZoom | null = null
  /** how close an automatic zoom is */
  private level = maxZoom
  /** window and field on the grid */
  private areas: Rect[] = []
  private pointer = { x: 0.5, y: 0.5 }
  private target = { x: 0.5, y: 0.5 }
  /** since when the pointer is outside the free part */
  private away: number | null = null
  /** an automatic zoom lasts until then */
  private until = -Infinity
  private last: number | null = null
  private at = { cx: 0.5, cy: 0.5, zoom: 0 } // zoom as a logarithm, which the eye sees as an even speed
  private pace = { cx: 0, cy: 0, zoom: 0 }

  hold(zoom: HeldZoom | null): void {
    // only closer or wider: it stays where the pointer has led it
    const same = zoom && this.held && zoom.x === this.held.x && zoom.y === this.held.y
    if (zoom && !same) this.target = { x: zoom.x, y: zoom.y }
    this.held = zoom
    this.away = null
    if (!zoom) this.until = -Infinity
  }

  input(e: LiveInput, now: number): void {
    if (e.type === 'active') {
      // typing and scrolling keep a zoom going but never start one
      if (now < this.until) this.until = now + HOLD_SEC
      return
    }
    if (e.type === 'window') {
      this.areas = e.areas.map((a) => ({ x: a.x * GRID, y: a.y * GRID, w: a.w * GRID, h: a.h * GRID }))
      return
    }
    this.pointer = { x: e.x, y: e.y }
    if (e.type === 'click') {
      if (!this.held) {
        // like the finished video: all of the window or field, if that is still a zoom
        const level = Math.min(maxZoom, zoomFor(this.around(), GRID_SCREEN, MIN_FIT_ZOOM) ?? maxZoom)
        const isNew = now > this.until
        if (isNew || level < this.level - 0.01) {
          this.target = this.framed(isNew ? this.pointer : this.target, level)
          this.level = level
        }
      }
      this.until = now + HOLD_SEC
    }
    this.follow(now, e.type === 'click')
  }

  /** Where the camera is going at this moment, and how close; without the softness on the way. */
  aim(now: number): CameraState {
    this.follow(now, false)
    return this.goal(now)
  }

  zoomed(now: number): boolean {
    return this.held !== null || (this.auto && now < this.until)
  }

  /** Where the camera is going, and how close. */
  private goal(now: number): CameraState {
    if (!this.zoomed(now)) return { cx: 0.5, cy: 0.5, zoom: 1 }
    return clampCenter(this.target.x, this.target.y, this.held?.zoom ?? this.level, WHOLE)
  }

  /** The camera at this moment; call it for every picture. */
  step(now: number): CameraState {
    const dt = Math.min(MAX_STEP_SEC, Math.max(0, now - (this.last ?? now)))
    this.last = now
    this.follow(now, false)
    const goal = this.goal(now)
    if (this.speed === 'instant') {
      this.at = { cx: goal.cx, cy: goal.cy, zoom: Math.log(goal.zoom) }
      this.pace = { cx: 0, cy: 0, zoom: 0 }
      return goal
    }
    // a spring that never swings past its goal
    const pull = (k: 'cx' | 'cy' | 'zoom', to: number, strength: number): void => {
      const p = strength / PACE[this.speed]
      const fade = Math.exp(-p * dt)
      const off = this.at[k] - to
      const push = this.pace[k] + p * off
      this.at[k] = to + (off + push * dt) * fade
      this.pace[k] = (this.pace[k] - p * push * dt) * fade
    }
    // while the size changes both belong to one movement
    let pan = Math.abs(this.at.zoom - Math.log(goal.zoom)) > 0.05 ? PULL : PAN_PULL
    if (this.zoomed(now) && !this.held?.still) {
      const shown = Math.exp(this.at.zoom)
      const off = Math.max(Math.abs(this.pointer.x - this.at.cx), Math.abs(this.pointer.y - this.at.cy)) * shown
      pan += HURRY * Math.min(1, Math.max(0, off - followFree) / 0.3)
    }
    pull('cx', goal.cx, pan)
    pull('cy', goal.cy, pan)
    pull('zoom', Math.log(goal.zoom), PULL)
    return clampCenter(this.at.cx, this.at.cy, Math.exp(this.at.zoom), WHOLE)
  }

  /** What the pointer is in, the largest first. */
  private around(): Rect[] {
    const p = { x: this.pointer.x * GRID, y: this.pointer.y * GRID }
    return this.areas[0] && contains(this.areas[0], p) ? this.areas.filter((a) => contains(a, p)) : []
  }

  /** The middle of the picture, moved so that all of the window or field is in it, where that is possible. */
  private framed(c: { x: number; y: number }, zoom: number): { x: number; y: number } {
    const size = GRID / zoom
    const area = fitting(this.around(), size, size)
    if (!area) return { ...c }
    const to = showAll({ x: c.x * GRID, y: c.y * GRID }, area, size, size)
    return { x: to.x / GRID, y: to.y / GRID }
  }

  private follow(now: number, clicked: boolean): void {
    if (!this.zoomed(now) || this.held?.still) return
    const c = this.goal(now)
    const size = 1 / c.zoom
    const off = Math.max(Math.abs(this.pointer.x - c.cx), Math.abs(this.pointer.y - c.cy)) / size
    const area = fitting(this.around(), size * GRID, size * GRID)
    if (off <= followFree || (area && shows({ x: c.cx * GRID, y: c.cy * GRID }, area, size * GRID, size * GRID))) {
      this.away = null
      return
    }
    this.away ??= now
    if (!clicked && off < LEAVING && now - this.away < PASSING_SEC) return
    this.away = null
    const to = this.framed({ x: recenter(c.cx, this.pointer.x, size), y: recenter(c.cy, this.pointer.y, size) }, c.zoom)
    const next = clampCenter(to.x, to.y, c.zoom, WHOLE)
    this.target = { x: next.cx, y: next.cy }
  }
}
