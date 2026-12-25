import type { Rect, ScreenSize } from '../recording/types'
import type { CapturedEvent } from './finalize'

/** A window as Windows describes it, in pixels of the desktop. There is no title in it, and none is asked for. */
export interface WindowPlace {
  hwnd: string
  area: Rect
  /** the field, list or button in it, where that is known */
  control?: Rect
}

const same = (a: Rect | undefined, b: Rect | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

/**
 * Remembers which window the user works in, for zooms that show all of it. Only
 * places are written down, and only when they change: no titles, no programs,
 * and in place of the number Windows gives a window just w1, w2, ...
 */
export class WindowLog {
  private readonly ids = new Map<string, string>()
  private last: { id: string; bounds: Rect; control?: Rect } | null = null

  /** The event to write down, or null when nothing changed or it lies outside of the picture. */
  see(at: number, w: WindowPlace | null, { area, video }: { area: Rect; video: ScreenSize }): CapturedEvent | null {
    if (!w) return null
    const inVideo = (r: Rect): Rect | null => {
      const x = (v: number): number => Math.round(Math.min(video.width, Math.max(0, ((v - area.x) / area.w) * video.width)))
      const y = (v: number): number => Math.round(Math.min(video.height, Math.max(0, ((v - area.y) / area.h) * video.height)))
      const out = { x: x(r.x), y: y(r.y), w: x(r.x + r.w) - x(r.x), h: y(r.y + r.h) - y(r.y) }
      return out.w > 0 && out.h > 0 ? out : null
    }
    const bounds = inVideo(w.area)
    if (!bounds) return null
    const control = (w.control && inVideo(w.control)) ?? undefined
    const id = this.ids.get(w.hwnd) ?? `w${this.ids.size + 1}`
    this.ids.set(w.hwnd, id)
    if (this.last?.id === id && same(this.last.bounds, bounds) && same(this.last.control, control)) return null
    this.last = { id, bounds, ...(control ? { control } : {}) }
    return { at, type: 'window', ...this.last }
  }
}
