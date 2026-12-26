import { describe, expect, it } from 'vitest'
import type { RecordedEvent } from '../recording/types'
import { isReadable, LayoutReader, LOOKS_PER_SEC, pageFinder, type ScreenLayout } from './layout'
import type { Gray } from './picture'

const [W, H] = [960, 540]
const screen = { width: 1920, height: 1080 }

/** A picture of a page, places in its own pixels: stripes for words, plain areas for cards. */
class Page {
  readonly data: Uint8Array
  constructor(colour = 250) { this.data = new Uint8Array(W * H).fill(colour) }
  box(x: number, y: number, w: number, h: number, colour: number): this {
    for (let r = Math.max(0, y); r < Math.min(H, y + h); r++) this.data.fill(colour, r * W + x, r * W + x + w)
    return this
  }
  text(x: number, y: number, w: number, lines: number, ink = 20): this {
    for (let l = 0; l < lines; l++) {
      for (let r = y + l * 16; r < y + l * 16 + 8; r++) if (r >= 0 && r < H) for (let c = x; c < x + w; c++) if ((c * 7 + l * 5) % 11 < 5) this.data[r * W + c] = ink
    }
    return this
  }
  get gray(): Gray { return { width: W, height: H, data: this.data } }
}
const read = (parts: Array<[number, Page]>, events: RecordedEvent[] = []): ScreenLayout => {
  const reader = new LayoutReader(screen, pageFinder(events, screen))
  let sec = 0
  for (const [n, p] of parts) {
    for (let i = 0; i < n * LOOKS_PER_SEC; i++) reader.push(p.gray)
    sec += n
  }
  return reader.done(sec)
}
const article = (scrolled = 0): Page => new Page().text(100, 80 - scrolled, 500, 10).text(100, 300 - scrolled, 420, 10).text(100, 520 - scrolled, 460, 12)

describe('LayoutReader', () => {
  it('reads lines and cards', () => {
    const { looks } = read([[3, new Page().text(60, 60, 300, 3).box(480, 120, 320, 240, 225).text(500, 150, 260, 5)]])
    expect(looks).toHaveLength(1)
    const card = looks[0]!.cards.find((c) => c.w < 1000)!
    expect(Math.abs(card.x - 960)).toBeLessThanOrEqual(16)
    expect(Math.abs(card.w - 640)).toBeLessThanOrEqual(24)
    expect(Math.abs(card.h - 480)).toBeLessThanOrEqual(24)
    expect(looks[0]!.lines.length).toBeGreaterThanOrEqual(8)
  })

  it('tells a scroll from a dialog that hides as much text', () => {
    const scroll = read([[3, article()], [3, article(130)]])
    expect(scroll.looks.map((l) => l.scene)).toEqual([1, 2])
    expect(scroll.moved).toHaveLength(1)
    const dialog = read([[3, article()], [3, article().box(150, 70, 340, 180, 40).text(180, 100, 200, 4, 230)]])
    expect(dialog.looks.map((l) => l.scene)).toEqual([1, 1])
    expect(dialog.moved).toEqual([])
    expect(dialog.looks[1]!.changed).toBeDefined()
    expect(dialog.looks[1]!.cards.some((c) => Math.abs(c.x - 300) <= 16 && Math.abs(c.w - 680) <= 24)).toBe(true)
  })

  it('sees what moves by itself', () => {
    const parts: Array<[number, Page]> = [[2, article()]]
    for (let i = 0; i < 15; i++) parts.push([0.2, article().box(640 + i * 12, 200, 60, 60, 90)])
    parts.push([2, article()])
    const { alive, moved } = read(parts)
    expect(moved).toEqual([])
    expect(alive).toHaveLength(1)
    expect(alive[0]!.end - alive[0]!.start).toBeGreaterThan(2.5)
  })

  it('finds nothing to go by where the picture never stands still', () => {
    const parts = Array.from({ length: 40 }, (_, i): [number, Page] => [0.2, new Page(i % 2 ? 40 : 200).text(20 + i * 3, 30 + i, 700, 25, i % 2 ? 250 : 0)])
    expect(isReadable(read(parts), 8)).toBe(false)
    expect(isReadable(read([[8, article()]]), 8)).toBe(true)
  })
})

describe('pageFinder', () => {
  const window = (t: number, control?: { x: number; y: number; w: number; h: number }): RecordedEvent =>
    ({ t, type: 'window', bounds: { x: 0, y: 0, w: 1920, h: 1032 }, ...(control ? { control } : {}) }) as RecordedEvent
  it('leaves out the bars of the browser as soon as they are known, also before', () => {
    const page = { x: 5, y: 82, w: 1910, h: 933 }
    const at = pageFinder([window(1), window(8, page)], screen)
    expect(at(0)).toEqual(page)
    expect(at(9)).toEqual(page)
    expect(pageFinder([], screen)(3)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 })
  })
})
