import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it } from 'vitest'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile, type Rect } from '../recording/types'
import { bufferPicture, createRasterizer, nodeKit, type FrameInput } from './frameRenderer'
import { hiddenAt, hiding } from './hide'
import type { SceneFrame } from './scene'
import { defaultRenderStyle } from './style'

const screen = { width: 1280, height: 720 }
const place: Rect = { x: 400, y: 300, w: 500, h: 60 }

/** a page with a secret in large black letters on white; `scale`: the video can be smaller than the screen */
function page(secret: string, scale = 1): FrameInput {
  const c = createCanvas(screen.width * scale, screen.height * scale)
  const ctx = c.getContext('2d')
  ctx.scale(scale, scale)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, screen.width, screen.height)
  ctx.fillStyle = '#000'
  ctx.font = 'bold 40px sans-serif'
  ctx.fillText('This may be read', 400, 200)
  ctx.fillText(secret, 410, 345, 480)
  return { width: c.width, height: c.height, data: new Uint8Array(ctx.getImageData(0, 0, c.width, c.height).data) }
}
function hidden(input: FrameInput, areas = [place]): Uint8ClampedArray {
  const c = createCanvas(input.width, input.height)
  const ctx = c.getContext('2d')
  hiding(nodeKit(), bufferPicture(input), screen, areas).draw(ctx as unknown as CanvasRenderingContext2D, 0, 0, input.width, input.height, 0, 0, input.width, input.height)
  return ctx.getImageData(0, 0, input.width, input.height).data
}
const grey = (d: ArrayLike<number>, w: number, x: number, y: number): number => d[(y * w + x) * 4]!
/** the largest step from one pixel to the next */
function sharpest(d: ArrayLike<number>, w: number, r: Rect): number {
  let most = 0
  for (let y = r.y + 1; y < r.y + r.h; y++) {
    for (let x = r.x + 1; x < r.x + r.w; x++) most = Math.max(most, Math.abs(grey(d, w, x, y) - grey(d, w, x - 1, y)), Math.abs(grey(d, w, x, y) - grey(d, w, x, y - 1)))
  }
  return most
}

describe('hidden places', () => {
  it('have no letters any more, up to their edges, and nothing else changes', () => {
    const input = page('SECRET 4711-0815')
    const out = hidden(input)
    expect(sharpest(input.data, 1280, place)).toBeGreaterThan(200)
    expect(sharpest(out, 1280, place)).toBeLessThan(12)
    let other = 0
    for (let y = 0; y < 720; y++) {
      for (let x = 0; x < 1280; x++) {
        const inside = x >= place.x && x < place.x + place.w && y >= place.y && y < place.y + place.h
        if (!inside && grey(out, 1280, x, y) !== grey(input.data, 1280, x, y)) other++
      }
    }
    expect(other).toBe(0)
  })

  it('look almost the same whatever was written there', () => {
    const [a, b] = [hidden(page('KEY 8391 5527 MMQ')), hidden(page('KEY 6618 9034 WWX'))]
    let most = 0
    for (let y = place.y; y < place.y + place.h; y++) for (let x = place.x; x < place.x + place.w; x++) most = Math.max(most, Math.abs(grey(a, 1280, x, y) - grey(b, 1280, x, y)))
    expect(most).toBeLessThan(40)
  })

  it('are in the right place when the video is smaller than the screen, and at its edges', () => {
    const half = hidden(page('SECRET 4711', 0.5))
    expect(sharpest(half, 640, { x: 200, y: 150, w: 250, h: 30 })).toBeLessThan(16)
    const everywhere = hidden(page('SECRET'), [{ x: -5, y: -5, w: 5000, h: 5000 }, { x: 1279.5, y: 719.5, w: 0.2, h: 0.2 }])
    expect(sharpest(everywhere, 1280, { x: 0, y: 0, ...{ w: 1280, h: 720 } })).toBeLessThan(12)
  })

  it('stay hidden when the picture is close, moves, or is behind itself', () => {
    const input = page('SECRET 4711-0815')
    const draw = createRasterizer(1280, 720)
    const near = { x: 480, y: 280, w: 320, h: 180 }
    const scene = (more: Partial<SceneFrame>, blur = false): SceneFrame => ({
      out: screen, screen, view: near, uiScale: 1, t: 1, picture: bufferPicture(input), hidden: [place], cursor: null, caption: null, webcam: null,
      style: { ...defaultRenderStyle(), backdrop: blur ? 'blur' : 'solid', paddingPx: blur ? 80 : 0, cornerRadiusPx: 0, shadowAlpha: 0 }, ...more
    })
    const close = draw(scene({}))
    expect(sharpest(close, 1280, { x: 4, y: 90, w: 1270, h: 220 })).toBeLessThan(12)
    expect(sharpest(draw(scene({ hidden: [] })), 1280, { x: 4, y: 90, w: 1270, h: 220 })).toBeGreaterThan(60)
    expect(sharpest(draw(scene({ motion: { from: { ...near, x: 470 }, to: { ...near, x: 490 } } })), 1280, { x: 4, y: 90, w: 1270, h: 220 })).toBeLessThan(16)
    const whole = draw(scene({ view: { x: 0, y: 0, w: 1280, h: 720 } }, true))
    // the picture is 80 px smaller on each side: 0.777 as large
    const k = (720 - 160) / 720
    const at = { x: Math.ceil((1280 - 1280 * k) / 2 + place.x * k) + 2, y: Math.ceil(80 + place.y * k) + 2, w: Math.floor(place.w * k) - 5, h: Math.floor(place.h * k) - 5 }
    expect(sharpest(whole, 1280, at)).toBeLessThan(16)
  })

  it('tells the graphics card that it is another picture', () => {
    const plain = { ...bufferPicture(page('x')), texture: () => ({ width: 1280, height: 720, key: 'frame-1', send: () => undefined }) }
    const key = (areas: Rect[]) => hiding(nodeKit(), plain, screen, areas).texture!()!.key
    expect(key([])).toBe('frame-1')
    expect(new Set([key([]), key([place]), key([{ ...place, x: 401 }])]).size).toBe(3)
  })

  it('begin a little early and end a little late', () => {
    const all = [{ id: 'a', start: 2, end: 5, ...place }]
    expect([1.9, 1.97, 3, 5.03, 5.1].map((t) => hiddenAt(all, t).length)).toEqual([0, 1, 1, 1, 0])
    expect(hiddenAt(undefined, 3)).toEqual([])
  })

  it('are never dropped because of a missing or double name', () => {
    const r = { start: 0, end: 5, ...place }
    const { hidden: clean } = sanitizeProject({ ...defaultProjectFile(), hidden: [{ id: 'a', ...r }, { id: 'a', ...r }, r, { ...r, id: '<b>' }, { ...r, id: 'b', w: 0 }, { ...r, id: 'c', x: 'x' }, 7] })
    expect(clean).toHaveLength(4)
    expect(new Set(clean!.map((h) => h.id)).size).toBe(4)
  })
})
