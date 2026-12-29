import type { Rect, ScreenSize } from '../recording/types'

/** What can be recorded. In a file of its own, because the windows use it too. */

export interface CaptureSource {
  id: string
  /** `camera`: no screen at all, only the camera */
  kind: 'screen' | 'window' | 'camera'
  name: string
  rect?: Rect
  /** only this part of a screen, as parts (0..1) of its width and height */
  part?: Rect
  /** small picture of the source, as a data URL */
  thumbnail?: string
  /** icon of the program, as a data URL */
  icon?: string
}

/** What the camera alone is recorded as. */
export const CAMERA_SOURCE: CaptureSource = { id: 'camera', kind: 'camera', name: 'Only my camera' }
/** the background behind the camera, which nobody sees */
export const CAMERA_SCREEN: ScreenSize = { width: 1920, height: 1080 }
/** pixels of the screen; a smaller part cannot be filmed on every graphics card */
const SMALLEST_PART = 160

/** The pixels of a part of a screen: whole and even numbers, inside of it, and not too small. */
export function partOf(whole: Rect, part: Rect): Rect {
  const even = (v: number): number => Math.round(v / 2) * 2
  const side = (from: number, size: number, all: number): [number, number] => {
    const most = all - (all % 2)
    const long = Math.min(most, Math.max(Math.min(SMALLEST_PART, most), even(size * all)))
    return [Math.min(most - long, Math.max(0, even(from * all))), long]
  }
  if (![part.x, part.y, part.w, part.h].every(Number.isFinite)) throw new Error('That part of the screen cannot be read.')
  const [x, w] = side(part.x, part.w, whole.w)
  const [y, h] = side(part.y, part.h, whole.h)
  return { x: whole.x + x, y: whole.y + y, w, h }
}
