import type { RecordedEvent, Rect, ScreenSize, TimeRange } from '../recording/types'
import { cardsIn, CELL, clusters, gridOf, linesIn, type Gray, type Grid } from './picture'

/** What stands on the screen from one change to the next. All places in pixels of the recorded screen. */
export interface ScreenLook extends TimeRange {
  /** looks with the same number show the same page at the same place; it was scrolled or replaced in between */
  scene: number
  /** the part of the screen without the bars of the browser and the taskbar */
  page: Rect
  /** what has just appeared or changed on the page */
  changed?: Rect
  lines: Rect[]
  cards: Rect[]
}

export interface ScreenLayout {
  version: 1
  looks: ScreenLook[]
  /** when a part of the page changed while the page itself stood still */
  alive: Array<TimeRange & { box: Rect }>
  /** when the page was scrolled or replaced */
  moved: TimeRange[]
}
export const LAYOUT_VERSION = 1

/** of a recording in which the screen has to stand still for zooms to follow what is on it; a game never does */
const READABLE = 0.2
export const isReadable = ({ looks }: ScreenLayout, durationSec: number): boolean =>
  looks.reduce((n, l) => n + l.end - l.start, 0) >= READABLE * durationSec

/** pictures looked at in every second */
export const LOOKS_PER_SEC = 5
/** width of the pictures that are looked at */
export const LOOK_WIDTH = 960

/** a square whose brightness changes by more is not the same any more */
const CHANGED_BY = 9
/** this much of what stood on the page is somewhere else: it was scrolled, or is another page */
const PAGE_MOVED = 0.3
/** of the page; a scroll reaches further */
const ONE_PART = 0.25
/** smaller changes are a caret or a spinner */
const FEWEST_CHANGED = 12
/** quiet for this long, it has settled */
const SETTLED_SEC = 0.5
/** a page that stands still for less is only passing by */
const SHORTEST_SEC = 1
/** of the page; what opens or appears and is smaller changes nothing about where to look */
const WORTH_A_LOOK = 0.01

type WindowEvent = Extract<RecordedEvent, { type: 'window' }>
const area = (r: Rect): number => r.w * r.h
const union = (a: Rect, b: Rect): Rect => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)]
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/**
 * The page at a moment: browsers call all of it one control, so that leaves their bars out; otherwise the window. A
 * small window or menu lies on the page and is not one itself. The first one known also counts for the time before it.
 */
export function pageFinder(events: RecordedEvent[], screen: ScreenSize): (t: number) => Rect {
  const all = { x: 0, y: 0, w: screen.width, h: screen.height }
  const pages: Array<{ t: number; page: Rect; ofWindow: string; exact: boolean }> = []
  for (const e of events.filter((x): x is WindowEvent => x.type === 'window').sort((a, b) => a.t - b.t)) {
    const exact = e.control !== undefined && area(e.control) > 0.5 * area(all)
    const page = exact ? e.control! : e.bounds
    if (area(page) < 0.4 * area(all)) continue
    // a click on the bars of the browser names no page, but it is still the one from before
    const last = pages.filter((p) => p.ofWindow === JSON.stringify(e.bounds) && p.exact).at(-1)
    pages.push({ t: e.t, page: exact ? page : last?.page ?? page, ofWindow: JSON.stringify(e.bounds), exact })
  }
  // and what became known later was true before
  for (const p of pages) if (!p.exact) p.page = pages.find((o) => o.exact && o.ofWindow === p.ofWindow)?.page ?? p.page
  return (t) => (pages.filter((p) => p.t <= t).at(-1) ?? pages[0])?.page ?? all
}

const meansOf = ({ width, height, data }: Gray, out: Float32Array): void => {
  const n = CELL
  const cols = Math.floor(width / n)
  const rows = Math.floor(height / n)
  out.fill(0)
  for (let y = 0; y < rows * n; y += 2) { // every other line is enough
    const row = Math.floor(y / n) * cols
    const from = y * width
    for (let c = 0; c < cols; c++) {
      let sum = 0
      for (let i = from + c * n, end = i + n; i < end; i++) sum += data[i]!
      out[row + c]! += sum / ((n * n) / 2)
    }
  }
}

/** Takes the pictures of a recording one after the other, `perSec` of them, and says what was on it. */
export class LayoutReader {
  private readonly looks: ScreenLook[] = []
  private readonly alive: ScreenLayout['alive'] = []
  private readonly moved: TimeRange[] = []
  private before: Float32Array | null = null
  private now: Float32Array | null = null
  private ink: Uint8Array | null = null
  private scene = 0
  /** something has moved at this moment last */
  private restless = 0
  /** the changed part since the last look */
  private pending: Rect | null = null
  private pageMoved = true
  private last: Gray | null = null
  private count = 0

  constructor(private readonly screen: ScreenSize, private readonly pageAt: (t: number) => Rect, private readonly perSec = LOOKS_PER_SEC) {}

  /** `same`: nothing at all is different from the picture before */
  push(picture: Gray, same = false): void {
    const t = this.count++ / this.perSec
    if (same && this.before) return this.settle(t, picture)
    const cols = Math.floor(picture.width / CELL)
    const rows = Math.floor(picture.height / CELL)
    const now = this.now ?? new Float32Array(cols * rows)
    meansOf(picture, now)
    if (this.before && this.ink) this.compare(t, now, this.before, this.ink, cols, rows, picture)
    this.now = this.before
    this.before = now
    this.last = picture
    this.settle(t, picture)
  }

  private settle(t: number, picture: Gray): void {
    // what has been still for a while is looked at once
    if ((this.pageMoved || this.pending) && t - this.restless >= SETTLED_SEC) this.look(t, picture)
    else this.ink ??= gridOf(picture).ink
  }

  private compare(t: number, now: Float32Array, before: Float32Array, ink: Uint8Array, cols: number, rows: number, picture: Gray): void {
    const f = this.screen.width / picture.width
    const page = this.pageAt(t)
    const [x0, x1] = [Math.ceil(page.x / f / CELL), Math.min(cols, Math.floor((page.x + page.w) / f / CELL))]
    const [y0, y1] = [Math.ceil(page.y / f / CELL), Math.min(rows, Math.floor((page.y + page.h) / f / CELL))]
    const changed = new Uint8Array(cols * rows)
    let [stood, gone, all] = [0, 0, 0]
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * cols + x
        const other = Math.abs(now[i]! - before[i]!) > CHANGED_BY
        if (ink[i]) stood++
        if (!other) continue
        changed[i] = 1
        all++
        if (ink[i]) gone++
      }
    }
    if (all < FEWEST_CHANGED) return
    const was = t - 1 / this.perSec
    const bigChange = all > 0.35 * (x1 - x0) * (y1 - y0)
    const boxes = clusters(changed, cols, rows, 4, 4).filter((b) => b.count >= FEWEST_CHANGED / 2)
    const at = boxes.length > 0 ? boxes.reduce<Rect>(union, boxes[0]!) : null
    // a dialog hides much of a page too, but all of it in one small part
    const inOnePart = at !== null && (at.w / CELL) * (at.h / CELL) < ONE_PART * (x1 - x0) * (y1 - y0)
    if (bigChange || (!inOnePart && stood > 0 && gone / stood >= PAGE_MOVED)) {
      if (!this.pageMoved) this.close(was)
      this.pageMoved = true
      this.pending = null
      const last = this.moved.at(-1)
      if (last && was - last.end <= SETTLED_SEC) last.end = t
      else this.moved.push({ start: was, end: t })
      this.restless = t
      this.ink = gridOf(picture).ink // the next picture is compared with this one
      return
    }
    if (!at) return
    const box = this.onScreen({ x: at.x, y: at.y, w: at.w, h: at.h }, f)
    const last = this.alive.at(-1)
    if (last && was - last.end <= SETTLED_SEC) Object.assign(last, { end: t, box: union(last.box, box) })
    else this.alive.push({ start: was, end: t, box })
    this.restless = t
    this.pending = this.pending ? union(this.pending, box) : box
  }

  private onScreen(r: Rect, f: number): Rect {
    return { x: Math.round(r.x * f), y: Math.round(r.y * f), w: Math.round(r.w * f), h: Math.round(r.h * f) }
  }

  private look(t: number, picture: Gray): void {
    const page = this.pageAt(t)
    const grid: Grid = gridOf(picture)
    this.ink = grid.ink
    const changed = this.pageMoved ? null : this.pending
    this.pending = null
    if (changed && area(changed) < WORTH_A_LOOK * area(page)) return
    const from = this.restless
    if (this.pageMoved) this.scene++
    else this.close(from)
    this.pageMoved = false
    const f = this.screen.width / picture.width
    const within = (r: Rect): boolean => r.x >= page.x - 4 && r.y >= page.y - 4 && r.x + r.w <= page.x + page.w + 4 && r.y + r.h <= page.y + page.h + 4
    const places = (all: Rect[]): Rect[] => all.map((r) => this.onScreen(r, f)).filter(within)
    this.looks.push({ start: from, end: Infinity, scene: this.scene, page, ...(changed ? { changed } : {}), lines: places(linesIn(grid)), cards: places(cardsIn(grid)) })
  }

  private close(t: number): void {
    const last = this.looks.at(-1)
    if (last && last.end === Infinity) last.end = t
  }

  done(durationSec: number): ScreenLayout {
    if (this.pageMoved && this.last) this.look(durationSec, this.last)
    this.close(durationSec)
    return { version: LAYOUT_VERSION, looks: this.looks.filter((l) => l.end - l.start >= SHORTEST_SEC / 2), alive: this.alive, moved: this.moved }
  }
}
