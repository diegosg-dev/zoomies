import type { HeldZoom } from '../shared/planner/liveCamera'
import type { CameraState } from '../shared/planner/zoomPlanner'

export interface Point {
  x: number
  y: number
}

/** The place of an event in an element, as parts (0..1) of its width and height. */
export function placeIn(e: MouseEvent, el: HTMLElement): Point {
  const r = el.getBoundingClientRect()
  const part = (v: number): number => Math.min(1, Math.max(0, v))
  return { x: part((e.clientX - r.left) / r.width), y: part((e.clientY - r.top) / r.height) }
}

/** the mouse always moves a little during a click */
const CLICK_PX = 5

/** One press of the mouse: a click, or a drag from one place to another. */
export function press(e: PointerEvent, on: { drag?(from: Point, to: Point): void; dragged?(from: Point, to: Point): void; click(at: Point): void }): void {
  const el = e.currentTarget as HTMLElement
  const from = placeIn(e, el)
  let far = false
  el.setPointerCapture(e.pointerId)
  const move = (m: PointerEvent): void => {
    far ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > CLICK_PX
    if (far) on.drag?.(from, placeIn(m, el))
  }
  const up = (u: PointerEvent): void => {
    move(u)
    end()
    if (far) on.dragged?.(from, placeIn(u, el))
    else on.click(from)
  }
  const end = (): void => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', end)
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', end)
}

/** Turns of the wheel, gathered so that at most one per picture is sent. */
export function wheelSteps(send: (steps: number, at: Point) => void): (e: WheelEvent) => void {
  let steps = 0
  let waiting = false
  return (e) => {
    e.preventDefault()
    // one notch of a wheel is 100 pixels, or three lines
    steps -= e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY / 100 : e.deltaY / 3
    if (waiting) return
    waiting = true
    const at = placeIn(e, e.currentTarget as HTMLElement)
    requestAnimationFrame(() => {
      waiting = false
      send(steps, at)
      steps = 0
    })
  }
}

/** Put a frame around what the camera shows. */
export function placeFrame(el: HTMLElement, c: CameraState, visible: boolean): void {
  el.style.opacity = visible ? '1' : '0'
  el.style.left = `${(c.cx - 0.5 / c.zoom) * 100}%`
  el.style.top = `${(c.cy - 0.5 / c.zoom) * 100}%`
  el.style.width = el.style.height = `${100 / c.zoom}%`
}

export const cameraOf = (z: HeldZoom | null): CameraState => (z ? { cx: z.x, cy: z.y, zoom: z.zoom } : { cx: 0.5, cy: 0.5, zoom: 1 })
