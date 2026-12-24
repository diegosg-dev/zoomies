import { bubbleSize, cornerCenter, cornerRect, defaultWebcamBubbleOptions } from '../planner/webcamBubble'
import type { ViewStretch } from '../planner/viewPlanner'
import { CORNERS, type Corner, type Rect, type SceneView, type ScreenSize, type ZoomSpeed } from '../recording/types'
import { layoutFrom, layoutRects, VIEW_MOVE_SEC, viewShares, type Layout, type LayoutRects } from '../render/layout'
import { contentRect } from '../render/scene'

const HOME: Corner = 'br'
/** speed of the small camera on its way; about as calm as in the finished video */
const PULL = 7
/** longer pauses between two pictures would make it jump */
const MAX_STEP_SEC = 0.1

export interface FacePlace {
  /** null = the screen, with the small camera on it */
  layout: Layout | null
  /** the small camera, in parts of the content area */
  rect: Rect
}

export interface FaceOptions {
  out: ScreenSize
  screen: ScreenSize
  webcam: ScreenSize
  paddingPx: number
  uiScale: number
  circle: boolean
  speed: ZoomSpeed
}

/**
 * Where the camera is in the picture for OBS. The finished video plans this
 * from the whole recording; here only the next second is known, which is
 * enough: a change of the view is on its way when it is heard about.
 */
export class LiveFace {
  private stretches: ViewStretch[] = [{ start: -Infinity, end: Infinity, view: 'screen', own: true }]
  private readonly rects: LayoutRects
  private readonly moveSec: number
  private readonly home: Rect
  private readonly away: Record<Corner, Rect>
  private goal: Rect
  private zoomedIn = false
  private at: Rect
  private pace: Rect = { x: 0, y: 0, w: 0, h: 0 }
  private last: number | null = null

  constructor(o: FaceOptions) {
    const aspect = o.screen.width / o.screen.height
    const frame = contentRect(o.out, aspect, o.paddingPx * o.uiScale)
    this.rects = layoutRects({ out: o.out, frame, screenAspect: aspect, reshaped: false, paddingPx: o.paddingPx, uiScale: o.uiScale, corner: HOME })
    this.moveSec = VIEW_MOVE_SEC[o.speed]
    const how = defaultWebcamBubbleOptions(o.screen, 0, frame.w / frame.h, o.circle ? 1 : o.webcam.width / o.webcam.height)
    const width = how.widthFrac * (o.circle ? 0.72 : 1)
    const place = (corner: Corner, w: number): Rect => {
      const size = bubbleSize(w, how)
      return cornerRect(corner, size.w, size.h, how.marginFrac)
    }
    const small = width * how.shrinkDuringZoom
    this.home = place(HOME, width)
    this.away = { tl: place('tl', small), tr: place('tr', small), bl: place('bl', small), br: place('br', small) }
    this.goal = this.home
    this.at = { ...this.home }
  }

  /** From moment t on (seconds on the clock of the pictures) this view; it is halfway there at that moment. */
  show(view: SceneView, t: number): void {
    const last = this.stretches.at(-1)!
    if (last.view === view) return
    last.end = Math.max(t, last.start)
    this.stretches.push({ start: last.end, end: Infinity, view, own: true })
  }

  /** The place at moment t. `view`: what the zoom shows of the screen, `zoom`: how close, `pointer`: where the user is at work. */
  step(t: number, view: Rect, zoom: number, pointer: { x: number; y: number }): FacePlace {
    // what is over and can no longer be seen
    while (this.stretches.length > 1 && this.stretches[0]!.end < t - 2 * this.moveSec - 1) this.stretches.shift()
    this.choose(view, zoom, pointer)
    const dt = Math.min(MAX_STEP_SEC, Math.max(0, t - (this.last ?? t)))
    this.last = t
    const fade = Math.exp(-PULL * dt)
    for (const k of ['x', 'y', 'w', 'h'] as const) {
      const off = this.at[k] - this.goal[k]
      const push = this.pace[k] + PULL * off
      this.at[k] = this.goal[k] + (off + push * dt) * fade
      this.pace[k] = (this.pace[k] - PULL * push * dt) * fade
    }
    const { frame } = this.rects
    const { x, y, w, h } = this.at
    return {
      rect: { x, y, w, h },
      layout: layoutFrom(this.rects, viewShares(this.stretches, t, this.moveSec), { x: frame.x + x * frame.w, y: frame.y + y * frame.h, w: w * frame.w, h: h * frame.h })
    }
  }

  /** While zoomed in: small, and as far as possible from where it all happens. One corner for the whole zoom. */
  private choose(view: Rect, zoom: number, pointer: { x: number; y: number }): void {
    const zoomedIn = zoom > (this.zoomedIn ? 1.1 : 1.15)
    if (zoomedIn === this.zoomedIn) return
    this.zoomedIn = zoomedIn
    if (!zoomedIn) {
      this.goal = this.home
      return
    }
    const part = (v: number): number => Math.min(1, Math.max(0, v))
    const at = { x: part((pointer.x - view.x) / view.w), y: part((pointer.y - view.y) / view.h) }
    const far = (c: Corner): number => {
      const m = cornerCenter(this.away[c])
      return Math.hypot(m.x - at.x, m.y - at.y)
    }
    // it only leaves its corner when another one is clearly better
    this.goal = this.away[CORNERS.reduce((best, c) => (far(c) > far(best) + 0.05 ? c : best), HOME)]
  }
}
