import { NORMAL_STAY_SEC, type CaptionWord, type RecordedEvent, type Rect, type ScreenSize, type TimeRange } from '../recording/types'
import type { ScreenLayout, ScreenLook } from '../screen/layout'
import type { PlannerOptions, ZoomSegment } from './zoomPlanner'

/**
 * Zooms that show whole things: the card, menu or section that is worked in or talked about, as close as its size
 * allows, standing still until the page moves on. A click says when something matters, seldom where, so it only helps
 * to choose. FIRST-PASS.md has the edit these rules come from.
 */

/** further out it is not worth a zoom, closer than this text is only large */
export const LEAST_SCALE = 1.25
export const MOST_SCALE = 1.9
/** of the picture; the thing itself decides how close */
const FILLS = 0.94
/** a thing is looked at for this long before the picture goes back, unless something is still going on in it */
const HOLD_SEC = 14
/** and never much longer than this in one piece */
const LONGEST_SEC = 24
/** what is seen for less is not worth going there */
const SHORTEST_ZOOM_SEC = 5
/** a new page is seen as a whole for a moment before the camera goes closer */
const ARRIVE_SEC = 2
/** what has opened on the page is gone to at once */
const OPENED_SEC = 0.3
/** between two zooms the whole screen is seen for this long, unless one leads straight to the next */
const REST_SEC = 4
/** a sentence that begins this soon is waited for */
const WAIT_SEC = 3
/** the way out is on its way when the page moves */
const LEAVE_SEC = 0.25
/** the pointer has to be in a card for this share of the time to say that it is about it */
const DWELLS = 0.6
/** things with less than this between them are one section, in shares of the page's height; the wider ones are tried first */
const SECTION_GAPS = [0.075, 0.05, 0.035]
/** a card is narrower than this share of the page; the rest are its bands and backgrounds */
const WIDEST_CARD = 0.9
/** a dialog is not pushed further out of the middle than this only to spare what lies behind it */
const ASIDE = 0.25
/** a silence that ends a sentence where there is no full stop */
const SENTENCE_PAUSE_SEC = 0.7

const right = (r: Rect): number => r.x + r.w
const bottom = (r: Rect): number => r.y + r.h
const area = (r: Rect): number => r.w * r.h
export const unionOf = (all: Rect[]): Rect | null => {
  if (all.length === 0) return null
  const x = Math.min(...all.map((r) => r.x))
  const y = Math.min(...all.map((r) => r.y))
  return { x, y, w: Math.max(...all.map(right)) - x, h: Math.max(...all.map(bottom)) - y }
}
const inside = (r: Rect, o: Rect, room = 6): boolean => r.x >= o.x - room && r.y >= o.y - room && right(r) <= right(o) + room && bottom(r) <= bottom(o) + room
const touches = (a: Rect, b: Rect): boolean => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a)
const holds = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= right(r) && y >= r.y && y <= bottom(r)

/** Bars that belong to the page but not to what it is about: a menu on top, a list on the side. */
interface Frame {
  main: Rect
  lines: Rect[]
  cards: Rect[]
}

/** lines at the top of the page that are still there after it was scrolled */
function menuLines(looks: ScreenLook[]): Set<string> {
  const scenes = new Map<string, Set<number>>()
  for (const l of looks) {
    for (const r of l.lines) {
      if (r.y > l.page.y + 0.1 * l.page.h) continue
      const key = `${r.x},${r.y}`
      scenes.set(key, (scenes.get(key) ?? new Set()).add(l.scene))
    }
  }
  return new Set([...scenes].filter(([, s]) => s.size >= 3).map(([k]) => k))
}

function contentOf(look: ScreenLook, menu: Set<string>): Frame {
  const { page } = look
  let [x0, x1, y0] = [page.x, right(page), page.y]
  for (const r of look.lines) if (menu.has(`${r.x},${r.y}`)) y0 = Math.max(y0, bottom(r) + 8)
  for (const c of look.cards) {
    if (c.h < 0.7 * page.h || c.w > 0.3 * page.w) continue
    if (c.x <= page.x + 24) x0 = Math.max(x0, right(c) + 2)
    else if (right(c) >= right(page) - 24) x1 = Math.min(x1, c.x - 2)
  }
  const main = { x: x0, y: y0, w: x1 - x0, h: bottom(page) - y0 }
  // what goes over the edge of the page is only half there, and the scroll bar is no content
  const whole = (r: Rect): boolean => inside(r, main, 0) && !(r.w < 20 && right(r) > x1 - 30)
  return { main, lines: look.lines.filter(whole), cards: look.cards.filter((c) => inside(c, main, 2) && c.w < WIDEST_CARD * page.w) }
}

/** Things one below the other with less than this between them are one section. */
function sections({ lines, cards }: Frame, gap: number): Rect[] {
  const all = [...lines, ...cards].sort((a, b) => a.y - b.y)
  const out: Rect[][] = []
  let end = -Infinity
  for (const r of all) {
    if (r.y - end > gap || out.length === 0) out.push([])
    out.at(-1)!.push(r)
    end = Math.max(end, bottom(r))
  }
  return out.map((s) => unionOf(s)!)
}

export interface View {
  x: number
  y: number
  scale: number
}

const rectOf = (v: View, screen: ScreenSize): Rect => ({ x: v.x - screen.width / v.scale / 2, y: v.y - screen.height / v.scale / 2, w: screen.width / v.scale, h: screen.height / v.scale })
/** of a line of text that may be outside before it counts as cut, in pixels */
const HAIR = 5

/** What goes through the edge of this part of the screen: seen, but not all of it. */
export function cutBy(view: Rect, all: Rect[]): Rect[] {
  return all.filter((r) => touches(r, view) && !inside(r, view, HAIR) &&
    Math.min(right(r), right(view)) - Math.max(r.x, view.x) > HAIR && Math.min(bottom(r), bottom(view)) - Math.max(r.y, view.y) > HAIR)
}

/**
 * The closest picture that shows all of `thing` and cuts through no text next to it, as near to its middle as that
 * goes; null when there is none. It stays on the page, which leaves out the bars of the browser and the taskbar.
 */
export function frameFor(thing: Rect, look: Pick<ScreenLook, 'page' | 'lines' | 'cards'>, screen: ScreenSize, most = MOST_SCALE): View | null {
  const { page } = look
  const best = Math.min(most, (screen.width * FILLS) / thing.w, (screen.height * FILLS) / thing.h)
  // the page has to be higher and wider than the picture, or a bar would be in it
  const least = Math.max(LEAST_SCALE, Math.min(MOST_SCALE, screen.height / page.h, screen.width / page.w))
  const middle = { x: thing.x + thing.w / 2, y: thing.y + thing.h / 2 }
  // a box that holds the whole thing is around it, not next to it
  const boxes = look.cards.filter((c) => !inside(thing, c, 0))
  const all = [...look.lines, ...boxes]
  let found: (View & { price: number }) | null = null
  for (let scale = best; scale >= least - 1e-6; scale -= 0.05) {
    const [w, h] = [screen.width / scale, screen.height / scale]
    const span = (from: number, size: number, picture: number, lo: number, hi: number): [number, number] =>
      [Math.max(from + size - picture / 2, lo + picture / 2), Math.min(from + picture / 2, hi - picture / 2)]
    const [ax, bx] = span(thing.x, thing.w, w, page.x, right(page))
    const [ay, by] = span(thing.y, thing.h, h, page.y, bottom(page))
    if (bx < ax - 1 || by < ay - 1) continue
    const steps = (a: number, b: number, mid: number): number[] => {
      const near = Math.min(Math.max(mid, a), Math.max(a, b))
      return [near, ...Array.from({ length: Math.max(1, Math.ceil((b - a) / 16)) + 1 }, (_, i) => Math.min(b, a + i * 16))]
    }
    for (const y of steps(ay, by, middle.y)) {
      for (const x of steps(ax, bx, middle.x)) {
        // as it will be stored: rounding must not let anything in
        const stored = { x: Math.round(x), y: Math.round(y), scale: Math.floor(scale * 100) / 100 }
        const view = rectOf(stored, screen)
        const seen = unionOf([thing, ...all.filter((r) => inside(r, view, HAIR))])!
        // the middle of the thing, and of all that is seen with it: what stands next to it is not pushed to the edge
        const off = (mx: number, my: number): number => Math.abs(x - mx) / w + Math.abs(y - my) / h
        const away = (off(middle.x, middle.y) + off(seen.x + seen.w / 2, seen.y + seen.h / 2)) / 2
        // a tenth closer is worth as much as a tenth of the picture nearer to the middle
        const price = (best - scale) / best + away
        if (found && price >= found.price) continue
        if (cutBy(view, look.lines).length > 0 || cutBy(view, boxes).length > 0) continue
        found = { ...stored, price }
      }
    }
  }
  return found && { x: found.x, y: found.y, scale: found.scale }
}

type Placed = Extract<RecordedEvent, { x: number; y: number }>

/** Buttons that were there already and only look different under the pointer. */
const lightsUp = (changed: Rect, before: Rect[]): boolean =>
  before.filter((c) => inside(c, changed, 16)).reduce((n, c) => n + area(c), 0) > 0.7 * area(changed)

/** how far from the middle, in shares of the picture */
const aside = (r: Rect, v: View, screen: ScreenSize): number =>
  (Math.abs(r.x + r.w / 2 - v.x) * v.scale) / screen.width + (Math.abs(r.y + r.h / 2 - v.y) * v.scale) / screen.height

/** A dialog or menu that has just opened: an area of its own colour where there was none. */
function openedBox({ changed, page }: ScreenLook, frame: Frame, before: Rect[]): Rect | undefined {
  if (!changed) return undefined
  const isNew = (c: Rect): boolean => !before.some((b) => inside(b, c, 24) && inside(c, b, 24))
  return frame.cards.filter((c) => inside(c, changed, 24) && isNew(c) && c.h > 0.15 * page.h && area(c) > 0.04 * area(page) && area(c) < 0.4 * area(page))
    .sort((a, b) => area(b) - area(a))[0]
}

/** What a look is about: what has just opened, the card the user works in, or the section that is there. */
function things(look: ScreenLook, frame: Frame, events: Placed[], until: number, before: Rect[]): Rect[] {
  const { page } = look
  const here = events.filter((e) => e.t >= look.start - 0.5 && e.t < until && holds(frame.main, e.x, e.y))
  const clicks = here.filter((e) => e.type === 'click')
  const inCard = (c: Rect): number => {
    let sec = 0
    here.forEach((e, i) => { if (holds(c, e.x, e.y)) sec += Math.min(3, (here[i + 1]?.t ?? until) - e.t) })
    return sec
  }
  const out: Rect[] = []
  const { changed } = look
  if (changed && !lightsUp(changed, before) && inside(changed, frame.main, 8) && area(changed) < 0.4 * area(page)) {
    // a menu that opened is a card or lies on one
    out.push(unionOf([changed, ...frame.cards.filter((c) => touches(c, changed) && area(c) < 4 * area(changed) && area(c) < 0.45 * area(page))])!)
  }
  const cards = frame.cards.filter((c) => area(c) > 0.05 * area(page)).sort((a, b) => area(a) - area(b))
  const worked = cards.find((c) => clicks.some((e) => holds(c, e.x, e.y))) ?? cards.find((c) => inCard(c) > DWELLS * (until - look.start))
  if (worked) out.push(worked)
  const whole = unionOf([...frame.lines, ...frame.cards])
  if (whole) out.push(whole)
  const pointer = clicks.at(-1) ?? here.at(-1)
  const distance = (s: Rect): number => (pointer ? Math.max(0, s.y - pointer.y, pointer.y - bottom(s)) : 0)
  for (const gap of SECTION_GAPS) {
    const parts = sections(frame, gap * page.h).filter((s) => s.h > 0.12 * page.h && s.w > 0.2 * page.w)
    out.push(...parts.sort((a, b) => distance(a) - distance(b) || area(b) - area(a)).slice(0, 2))
  }
  return out
}

/** Sentences as they are said; captions are cut into pieces that fit on the screen, which says nothing. */
export function sentencesOf(words: CaptionWord[]): TimeRange[] {
  const out: TimeRange[] = []
  let open: TimeRange | null = null
  words.forEach((w, i) => {
    if (open) open.end = w.endSec
    else out.push((open = { start: w.startSec, end: w.endSec }))
    const next = words[i + 1]
    if (/[.?!]["'”»)]*$/.test(w.text.trim()) || !next || next.startSec - w.endSec > SENTENCE_PAUSE_SEC) open = null
  })
  return out
}

/** One place that is worth a zoom, before anybody knows what is said. The order and number never change afterwards. */
interface Place extends TimeRange {
  view: View
  /** the page stays as it is until then */
  until: number
  /** something happens in it until then */
  busy: number
  /** it opened on a page that was there already */
  opened: boolean
  /** what it was looked for, and everything that is on the page while it is shown */
  thing: Rect
  lines: Rect[]
  cards: Rect[]
}

function placesIn(layout: ScreenLayout, events: RecordedEvent[], screen: ScreenSize): Place[] {
  const menu = menuLines(layout.looks)
  const placed = events.filter((e): e is Placed => 'x' in e && 'y' in e).sort((a, b) => a.t - b.t)
  const acts = [...placed.filter((e) => e.type === 'click').map((e) => e.t), ...events.filter((e) => e.type === 'typing').map((e) => e.t)].sort((a, b) => a - b)
  const out: Place[] = []
  layout.looks.forEach((look, i) => {
    const next = layout.looks[i + 1]
    const until = next?.scene === look.scene ? next.start : look.end
    const frame = contentOf(look, menu)
    const began = look.scene > 1 || look.changed !== undefined ? look.start : acts.find((t) => t >= look.start && t < until)
    if (began === undefined) return // nothing has happened yet: the desktop, or a first page nobody touches
    const earlier = layout.looks[i - 1]?.scene === look.scene ? layout.looks[i - 1] : undefined
    let view: View | null = null
    const thing = things(look, frame, placed, until, earlier?.cards ?? []).find((t) => (view = frameFor(t, { ...look, cards: frame.cards }, screen)))
    const last = out.at(-1)
    const goesOn = last && earlier && last.until >= look.start - 0.1
    if (goesOn && look.changed && lightsUp(look.changed, earlier.cards) && !placed.some((e) => e.type === 'click' && e.t >= look.start && e.t < until) &&
      cutBy(rectOf(last.view, screen), look.lines).length === 0) {
      // only a button under the pointer looks different
      Object.assign(last, { until, end: until, lines: [...last.lines, ...look.lines], cards: [...last.cards, ...frame.cards] })
      return
    }
    // around a dialog there is always something half covered; that is behind it, not next to it
    const box = openedBox(look, frame, earlier?.cards ?? [])
    const over = box && (!view || aside(box, view, screen) > ASIDE) ? frameFor(box, { page: look.page, lines: [], cards: [] }, screen) : null
    view = over ?? view
    const shows = over ? box : thing
    if (!shows || !view) return
    const busy = Math.max(began, ...acts.filter((t) => t >= began && t < until), ...layout.alive.filter((a) => a.start < until && a.end > began).map((a) => Math.min(a.end, until)))
    if (goesOn && similar(last.view, view, screen)) {
      // the same thing, a little different: the picture stays where it is, from the beginning in a place that shows both
      const lines = [...last.lines, ...look.lines]
      const cards = [...last.cards, ...frame.cards]
      const both = unionOf([last.thing, shows])!
      const old = rectOf(last.view, screen)
      const stays = inside(shows, old, HAIR) && cutBy(old, look.lines).length === 0
      const shared = stays ? last.view : frameFor(both, { page: look.page, lines, cards }, screen)
      if (shared) {
        Object.assign(last, { until, end: until, busy: Math.max(last.busy, busy), view: shared, thing: both, lines, cards })
        return
      }
    }
    out.push({ start: began, end: until, until, busy, view, opened: look.changed !== undefined, thing: shows, lines: look.lines, cards: frame.cards })
  })
  return out
}

/** Going from one to the other would only be a jerk. */
function similar(a: View, b: View, screen: ScreenSize): boolean {
  const [p, q] = [rectOf(a, screen), rectOf(b, screen)]
  const common = Math.max(0, Math.min(right(p), right(q)) - Math.max(p.x, q.x)) * Math.max(0, Math.min(bottom(p), bottom(q)) - Math.max(p.y, q.y))
  return common / (area(p) + area(q) - common) > 0.6
}

/**
 * The zooms of a recording whose screen was read. `words`: what is said, once somebody has listened; they move the
 * beginning and the end to those of sentences. `unseen`: when only the camera is in the picture. Each zoom keeps its number, also when it is too short to be shown:
 * edits belong to the first, second, ... zoom.
 */
export function planSections(layout: ScreenLayout, events: RecordedEvent[], words: CaptionWord[], opts: PlannerOptions, unseen: TimeRange[] = []): Array<ZoomSegment | null> {
  const { screen, durationSec, rampSec } = opts
  const hold = (HOLD_SEC * (opts.holdSec + opts.lingerSec)) / NORMAL_STAY_SEC
  const sentences = sentencesOf(words)
  const latest = Math.max(0, durationSec - rampSec)
  let free = -REST_SEC
  // sentences move a zoom or make it too short, but never bring a new one: the user may have zoomed there by then
  const silent = words.length > 0 ? planSections(layout, events, [], opts, unseen) : null
  return placesIn(layout, events, screen).map((p, i): ZoomSegment | null => {
    if (silent && !silent[i]) return null
    const last = Math.min(p.until - LEAVE_SEC, latest)
    let start = Math.max(0, p.start + (p.opened ? OPENED_SEC : ARRIVE_SEC) - opts.leadSec)
    // straight on to what has just opened, otherwise the whole screen in between
    if (start < free + REST_SEC) start = p.opened && p.start <= free + 1 ? Math.max(start, free) : free + REST_SEC
    const next = sentences.find((s) => s.start >= start - 0.3)
    const talking = sentences.find((s) => s.start < start - 0.3 && s.end > start + 1.5)
    if (next && next.start - start <= WAIT_SEC && !talking) start = Math.max(start, next.start - 0.2)
    // held while something goes on in it, and to the end of the sentence
    const wanted = Math.min(start + LONGEST_SEC, Math.max(start + hold, p.busy + 1.5))
    let end = Math.min(last, wanted)
    if (end < last) {
      const sentence = sentences.find((s) => s.start < end && s.end >= end)
      if (sentence) end = Math.min(last, sentence.end - start <= LONGEST_SEC ? sentence.end + 0.2 : end)
    }
    if (last - end < SHORTEST_ZOOM_SEC) end = last // out for a moment and then a new page is one movement too many
    if (end - start < SHORTEST_ZOOM_SEC || unseen.reduce((n, u) => n + Math.max(0, Math.min(u.end, end) - Math.max(u.start, start)), 0) > (end - start) / 2) return null
    free = end + opts.mergeSec
    return { start, end, x: p.view.x, y: p.view.y, zoom: p.view.scale, actionT0: Math.min(end, start + rampSec / 0.9), actionT1: end, clicks: 0, still: true }
  })
}
