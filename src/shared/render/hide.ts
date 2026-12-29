import type { HiddenArea, Rect, ScreenSize } from '../recording/types'
import type { Picture, SceneKit } from './scene'

/**
 * Makes places of the recorded screen unreadable: an address, a key, a name. A mild blur can be calculated back, so
 * only a few colours stay of each place, spread over it. At most eight patches along the longer side are not enough
 * to tell one text from another.
 */

/** Patches are never smaller than this many pixels of a screen that is 1080 high: about two lines of text. */
const SMALLEST_PATCH = 40
const MOST_PATCHES = 8
/** Recorded pictures come up to a frame early or late. */
const ROOM_SEC = 0.05

const NONE: Rect[] = []

/** The places that are hidden at moment t of the recording. */
export function hiddenAt(all: readonly HiddenArea[] | undefined, t: number): Rect[] {
  if (!all || all.length === 0) return NONE
  const now = all.filter((h) => t >= h.start - ROOM_SEC && t <= h.end + ROOM_SEC)
  return now.length === 0 ? NONE : now.map(({ x, y, w, h }) => ({ x, y, w, h }))
}

/** The picture without what is in these places of the screen. Painted when it is needed; to be used before the next one is made. */
export function hiding(kit: SceneKit, picture: Picture, screen: ScreenSize, places: readonly Rect[]): Picture {
  const { width: W, height: H } = picture
  // outwards to whole pixels, so that no edge shines through
  const areas = places.flatMap((p) => {
    const [fx, fy] = [W / screen.width, H / screen.height]
    const x = Math.max(0, Math.floor(p.x * fx))
    const y = Math.max(0, Math.floor(p.y * fy))
    const w = Math.min(W, Math.ceil((p.x + p.w) * fx)) - x
    const h = Math.min(H, Math.ceil((p.y + p.h) * fy)) - y
    return w > 0 && h > 0 ? [{ x, y, w, h }] : []
  })
  if (areas.length === 0) return picture
  let painted: CanvasImageSource | null = null
  const paint = (): CanvasImageSource => {
    if (painted) return painted
    const { ctx, image } = kit.hiddenLayer('screen', W, H)
    picture.draw(ctx, 0, 0, W, H, 0, 0, W, H)
    ctx.imageSmoothingEnabled = true
    for (const a of areas) {
      const patch = Math.max((SMALLEST_PATCH * H) / 1080, Math.max(a.w, a.h) / MOST_PATCHES)
      const cols = Math.max(1, Math.round(a.w / patch))
      const rows = Math.max(1, Math.round(a.h / patch))
      // in halves: shrinking in one go would leave out most of the pixels, and flicker
      let from = { image, ...a }
      // at least once: the place itself is painted over before its patches are drawn
      for (let turn = 0; turn === 0 || from.w > cols || from.h > rows; turn++) {
        const [w, h] = [Math.max(cols, Math.ceil(from.w / 2)), Math.max(rows, Math.ceil(from.h / 2))]
        // to and fro between two, because none can be read and painted at once
        const step = kit.hiddenLayer(turn % 2 === 0 ? 'one' : 'other', Math.ceil(W / 2) + MOST_PATCHES, Math.ceil(H / 2) + MOST_PATCHES)
        step.ctx.imageSmoothingEnabled = true
        step.ctx.imageSmoothingQuality = 'low'
        step.ctx.drawImage(from.image, from.x, from.y, from.w, from.h, 0, 0, w, h)
        from = { image: step.image, x: 0, y: 0, w, h }
      }
      // nothing of the place is left under what is painted now
      ctx.fillStyle = '#000'
      ctx.fillRect(a.x, a.y, a.w, a.h)
      // hard patches first: they fill all of it, whatever a canvas does at soft edges
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(from.image, from.x, from.y, from.w, from.h, a.x, a.y, a.w, a.h)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      if (cols > 1 || rows > 1) {
        // between the middles of the patches, softly
        const [mx, my] = [cols > 1 ? 0.5 : 0, rows > 1 ? 0.5 : 0]
        ctx.drawImage(from.image, from.x + mx, from.y + my, from.w - 2 * mx, from.h - 2 * my, a.x, a.y, a.w, a.h)
      }
    }
    return (painted = image)
  }
  const name = areas.map((a) => `${a.x},${a.y},${a.w},${a.h}`).join(';')
  return {
    width: W, height: H,
    ...(picture.texture ? {
      texture: () => {
        const own = picture.texture!()
        return own && { width: W, height: H, key: own.key === null ? null : `${own.key}|hidden:${name}`, send: (take) => take(paint() as TexImageSource) }
      }
    } : {}),
    draw: (ctx, ...rect) => ctx.drawImage(paint(), ...rect)
  }
}
