import type { ViewStretch } from '../planner/viewPlanner'
import type { Corner, Rect, ScreenSize, ZoomSpeed } from '../recording/types'

/**
 * Where the screen and the camera are in the picture, for the three views and
 * for every moment on the way from one to another. All in pixels of the video.
 */

/** the camera next to the screen is this wide for its height */
const SIDE_FACE = 0.8
/** and this wide when it is above the screen */
const TOP_FACE = 4 / 3
/** share of the height the screen gets in an upright video */
const SCREEN_SHARE = 0.56
/** room between the two, and the least room around them (pixels of a 1080p video) */
const GAP_PX = 28
const MIN_PAD_PX = 32

/** seconds from one view to the next */
export const VIEW_MOVE_SEC: Record<ZoomSpeed, number> = { calm: 1.2, normal: 0.9, quick: 0.6, instant: 0 }

export interface LayoutRects {
  /** the whole room for a picture: the screen with the small camera on it, or the camera alone */
  frame: Rect
  /** both next to each other */
  sideScreen: Rect
  sideFace: Rect
}

export interface LayoutInput {
  out: ScreenSize
  frame: Rect
  /** width / height of the recorded screen */
  screenAspect: number
  /** the video has another shape than the screen, so a part of the screen may be left out */
  reshaped: boolean
  paddingPx: number
  uiScale: number
  /** where the small camera rests: that side is the camera's side */
  corner: Corner
}

const rounded = (x: number, y: number, w: number, h: number): Rect => {
  const [left, top] = [Math.round(x), Math.round(y)]
  return { x: left, y: top, w: Math.round(x + w) - left, h: Math.round(y + h) - top }
}

export function layoutRects(i: LayoutInput): LayoutRects {
  const { out, frame, screenAspect, uiScale: k } = i
  const pad = Math.min(Math.max(i.paddingPx, MIN_PAD_PX) * k, out.width / 4, out.height / 4)
  const gap = GAP_PX * k
  const W = out.width - 2 * pad
  const H = out.height - 2 * pad
  if (out.width / out.height >= 1.2) {
    // equally high, as one block in the middle
    const h = Math.min(H, (W - gap) / (screenAspect + SIDE_FACE))
    const screenW = h * screenAspect
    const faceW = h * SIDE_FACE
    const x = (out.width - screenW - gap - faceW) / 2
    const y = (out.height - h) / 2
    const right = i.corner === 'tr' || i.corner === 'br'
    return {
      frame,
      sideScreen: rounded(right ? x : x + faceW + gap, y, screenW, h),
      sideFace: rounded(right ? x + screenW + gap : x, y, faceW, h)
    }
  }
  // Upright: the camera above, because captions and the buttons of Shorts and TikTok are at the bottom
  let w = W
  let screenH: number
  let faceH: number
  if (i.reshaped) {
    screenH = Math.min((H - gap) * 0.75, Math.max((H - gap) * SCREEN_SHARE, W / screenAspect))
    faceH = H - gap - screenH
  } else {
    w = Math.min(W, (H - gap) / (1 / screenAspect + 1 / TOP_FACE))
    screenH = w / screenAspect
    faceH = w / TOP_FACE
  }
  // never wider than the screen is
  const screenW = Math.min(w, screenH * screenAspect)
  const y = (out.height - faceH - gap - screenH) / 2
  return {
    frame,
    sideScreen: rounded((out.width - screenW) / 2, y + faceH + gap, screenW, screenH),
    sideFace: rounded((out.width - w) / 2, y, w, faceH)
  }
}

export interface ViewShares {
  /** 0..1: how far the camera alone, or both next to each other, has got; the rest is the normal view */
  face: number
  side: number
  /** the same for where the screen is, which goes to its next place while the camera hides it */
  under: number
}

/** 0 to 1 while x goes from 0 to 1, setting off and arriving softly */
const ease = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (x * 6 - 15) + 10))

/** How far each view has got at moment t; a change is halfway where one stretch meets the next. */
export function viewShares(views: ViewStretch[], t: number, moveSec: number): ViewShares {
  const passed = (at: number): number => (moveSec > 0 ? ease((t - at) / moveSec + 0.5) : t >= at ? 1 : 0)
  const sideways = (n: number): number => (views[n]?.view === 'side' ? 1 : 0)
  let [face, side, under] = [0, 0, 0]
  views.forEach((v, n) => {
    if (v.view === 'screen') return
    const reach = moveSec
    if (t < v.start - reach || t > v.end + reach) return
    const there = (n === 0 ? 1 : passed(v.start)) - (n === views.length - 1 ? 0 : passed(v.end))
    if (v.view === 'side') {
      side += there
      under += there
      return
    }
    face += there
    const before = n > 0 ? sideways(n - 1) : sideways(n + 1)
    const after = n < views.length - 1 ? sideways(n + 1) : before
    under += there * (t < (v.start + v.end) / 2 ? before : after)
  })
  return { face, side, under }
}

export interface Layout {
  frame: Rect
  screen: Rect
  webcam: Rect
  /** 1 = the small camera with its own look, 0 = framed like the screen */
  small: number
  /** the camera fills the frame, nothing of the screen can be seen */
  covered: boolean
  /** nothing is on its way */
  still: boolean
}

const mix = (parts: Array<[share: number, r: Rect]>): Rect => {
  const sum = (key: keyof Rect): number => parts.reduce((s, [share, r]) => s + share * r[key], 0)
  return { x: sum('x'), y: sum('y'), w: sum('w'), h: sum('h') }
}

/** null while it is the normal view: the screen, and the camera small on it (`bubble`). */
export function layoutFrom({ frame, sideScreen, sideFace }: LayoutRects, { face, side, under }: ViewShares, bubble: Rect): Layout | null {
  if (face === 0 && side === 0) return null
  const covered = face === 1
  const small = covered ? 0 : Math.max(0, 1 - face - side)
  return {
    frame,
    screen: under === 0 ? frame : under === 1 ? sideScreen : mix([[1 - under, frame], [under, sideScreen]]),
    webcam: covered ? frame : side === 1 ? sideFace : mix([[small, bubble], [side, sideFace], [face, frame]]),
    small,
    covered,
    still: covered || side === 1
  }
}
