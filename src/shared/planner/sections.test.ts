import { describe, expect, it } from 'vitest'
import type { CaptionWord, RecordedEvent, Rect } from '../recording/types'
import type { ScreenLayout, ScreenLook } from '../screen/layout'
import { cutBy, frameFor, LEAST_SCALE, MOST_SCALE, planSections, sentencesOf } from './sections'
import { defaultPlannerOptions } from './zoomPlanner'

const screen = { width: 1920, height: 1080 }
const page: Rect = { x: 0, y: 80, w: 1920, h: 950 }
const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
const text = (x: number, y: number, w: number, n: number): Rect[] => Array.from({ length: n }, (_, i) => ({ x, y: y + i * 32, w, h: 20 }))
const card: Rect = { x: 900, y: 300, w: 800, h: 460 }
const look = (start: number, end: number, scene: number, more: Partial<ScreenLook> = {}): ScreenLook =>
  ({ start, end, scene, page, lines: [...text(100, 200, 500, 12), ...text(940, 340, 700, 10)], cards: [card], ...more })
const layout = (looks: ScreenLook[]): ScreenLayout => ({ version: 1, looks, alive: [], moved: [] })
const plan = (looks: ScreenLook[], events: RecordedEvent[] = [], words: CaptionWord[] = [], unseen = [] as Array<{ start: number; end: number }>) =>
  planSections(layout(looks), events, words, defaultPlannerOptions(screen, looks.at(-1)!.end), unseen)
const rect = (z: { x: number; y: number; zoom: number }): Rect => ({ x: z.x - 960 / z.zoom, y: z.y - 540 / z.zoom, w: 1920 / z.zoom, h: 1080 / z.zoom })
const word = (text: string, startSec: number, endSec: number): CaptionWord => ({ text, startSec, endSec })

describe('frameFor', () => {
  it('shows all of the thing, on the page, and cuts through nothing next to it', () => {
    const l = look(0, 10, 1)
    const v = frameFor(card, l, screen)!
    const r = rect({ ...v, zoom: v.scale })
    expect(v.scale).toBeGreaterThan(1.7)
    expect(v.scale).toBeLessThanOrEqual(MOST_SCALE)
    expect(r.x).toBeLessThanOrEqual(card.x)
    expect(r.x + r.w).toBeGreaterThanOrEqual(card.x + card.w)
    expect(r.y).toBeGreaterThanOrEqual(page.y - 1)
    expect(r.y + r.h).toBeLessThanOrEqual(page.y + page.h + 1)
    expect(cutBy(r, l.lines)).toEqual([])
  })

  it('goes wider until the neighbours are in', () => {
    const near = [...text(600, 200, 280, 20), ...text(1720, 200, 199, 20)]
    const v = frameFor(card, { page, lines: [...near, ...text(940, 340, 700, 10)], cards: [] }, screen)!
    expect(v.scale).toBeLessThan(1.9)
    expect(cutBy(rect({ ...v, zoom: v.scale }), near)).toEqual([])
  })

  it('makes no picture of what is as wide as the screen', () => {
    expect(frameFor({ x: 20, y: 100, w: 1880, h: 900 }, { page, lines: [], cards: [] }, screen)).toBeNull()
    // text everywhere: any part of it would cut through some
    const table = Array.from({ length: 28 }, (_, i) => ({ x: 5, y: 90 + i * 33, w: 1900, h: 30 }))
    expect(frameFor(card, { page, lines: table, cards: [] }, screen)).toBeNull()
  })
})

describe('planSections', () => {
  it('shows the card that is worked in, stands still, and leaves before the page moves', () => {
    // none for the first page, on which nothing has happened yet
    const [second] = plan([look(0, 8, 1), look(9, 22, 2), look(23, 26, 3)], [click(12, 1000, 400)])
    expect(second).toMatchObject({ still: true })
    expect(second!.zoom).toBeGreaterThanOrEqual(LEAST_SCALE)
    expect(second!.start).toBeGreaterThan(9)
    expect(second!.end).toBeLessThan(22)
    expect(cutBy(rect(second!), look(0, 1, 1).lines)).toEqual([])
  })

  it('goes to a dialog that opens over a page full of text, and has it in the middle', () => {
    const table = Array.from({ length: 28 }, (_, i) => ({ x: 5, y: 90 + i * 33, w: 1900, h: 24 }))
    const dialog: Rect = { x: 660, y: 340, w: 600, h: 380 }
    const zooms = plan([look(0, 8, 1, { lines: table, cards: [] }), look(8, 18, 1, { lines: table, cards: [dialog], changed: dialog })], [click(7.8, 300, 300)])
    const z = zooms.find((s) => s)!
    expect(z.start).toBeLessThan(9)
    expect(Math.abs(z.x - 960)).toBeLessThan(20)
    expect(z.zoom).toBe(MOST_SCALE)
  })

  it('a button that lights up under the pointer moves nothing', () => {
    const buttons = [0, 1, 2].map((i) => ({ x: 940 + i * 240, y: 640, w: 220, h: 100 }))
    const cards = [card, ...buttons]
    const zooms = plan([look(0, 3, 1), look(4, 12, 2, { cards }), look(12, 20, 2, { cards, changed: buttons[1]! })], [click(6, 1000, 400)]).filter((z) => z)
    expect(zooms).toHaveLength(1)
    expect(zooms[0]!.end).toBeGreaterThan(17)
  })

  it('begins and ends with sentences, and these never bring a zoom that was not there before', () => {
    const looks = [look(0, 3, 1), look(4, 40, 2), look(41, 48, 3)]
    const words = [word('So', 7, 7.2), word('here', 7.3, 7.6), word('it is.', 7.7, 21.5), word('And then.', 22.5, 24)]
    const at = [click(5, 1000, 400)]
    const silent = plan(looks, at)
    const spoken = plan(looks, at, words)
    expect(spoken[0]!.start).toBeCloseTo(6.8, 1)
    expect(spoken[0]!.end).toBeGreaterThanOrEqual(21.5)
    expect(spoken[0]!.end).toBeLessThan(22.5)
    expect(spoken).toHaveLength(silent.length)
    spoken.forEach((z, i) => { if (!silent[i]) expect(z).toBeNull() })
  })

  it('rests on the whole screen between two pages, and makes none while only the face is seen', () => {
    const looks = [look(0, 3, 1), look(4, 14, 2), look(14.5, 30, 3)]
    const at = [click(5, 1000, 400), click(16, 1000, 400)]
    const [a, b] = plan(looks, at)
    expect(b!.start - a!.end).toBeGreaterThanOrEqual(3.9)
    const [, hidden] = plan(looks, at, [], [{ start: 14, end: 30 }])
    expect(hidden).toBeNull()
  })
})

describe('sentencesOf', () => {
  it('ends at a full stop or a long silence', () => {
    const s = sentencesOf([word('One', 0, 0.3), word('two.', 0.4, 0.8), word('Three', 1, 1.2), word('four', 2.5, 2.8)])
    expect(s).toEqual([{ start: 0, end: 0.8 }, { start: 1, end: 1.2 }, { start: 2.5, end: 2.8 }])
  })
})
