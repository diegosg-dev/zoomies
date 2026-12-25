/**
 * A recording with a voice, and everything that can be changed about its video.
 * Pure: edits in, picture plan out. As in the app, the recording itself never
 * changes, and all times are seconds of the recording, also after cuts.
 */
import { DESK } from './desktop'
import { findRepeats } from './engine/captions/repeats'
import {
  buildPathFromSegments, collectClickActions, defaultPlannerOptions, planZoomSegments, type CameraPath, type ZoomSegment
} from './engine/planner/zoomPlanner'
import { followVertically } from './engine/planner/verticalPlanner'
import type { RecordedEvent, TimeRange } from './engine/recording/types'
import { UPRIGHT_ASPECT, type Caption, type Take } from './film'

export interface Word {
  start: number
  end: number
  text: string
}

const say = (start: number, line: string, each = 0.27): Word[] =>
  line.split(' ').map((text, i) => ({ start: start + i * each, end: start + (i + 1) * each - 0.04, text }))

/** The first line goes wrong and is said again. Later somebody comes in with coffee. */
export const SENTENCES: Word[][] = [
  say(0.6, 'This button throws the…'),
  say(2, 'No, wait.'),
  say(4.5, 'This button throws the ball.'),
  say(6.8, 'Good dog.'),
  say(8.5, 'Yes please, two sugars.'),
  say(11.4, 'And this one makes him longer.'),
  say(14.3, 'Much longer.')
]
const WORDS = SENTENCES.flat()

function follow(stops: Array<{ t: number; x: number; y: number; click?: boolean }>): RecordedEvent[] {
  const events: RecordedEvent[] = [{ t: 0, type: 'move', x: stops[0]!.x, y: stops[0]!.y }]
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1]!, stops[i]!]
    const n = a.x === b.x && a.y === b.y ? 0 : Math.round((b.t - a.t) * 30)
    for (let k = 1; k <= n; k++) {
      const u = (k / n) ** 2 * (3 - (2 * k) / n)
      events.push({ t: a.t + ((b.t - a.t) * k) / n, type: 'move', x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u })
    }
    if (b.click) events.push({ t: b.t, type: 'click', x: b.x, y: b.y, button: 'left' })
  }
  return events
}

export const TAKE: Take = {
  durationSec: 18,
  events: follow([
    { t: 0, x: 830, y: 640 }, { t: 4.7, x: 830, y: 640 }, { t: 5.7, x: 330, y: 410, click: true }, { t: 6.3, x: 352, y: 418 },
    { t: 11.6, x: 352, y: 418 }, { t: 12.9, x: 1040, y: 250, click: true }, { t: 14.4, x: 1044, y: 312, click: true },
    { t: 15.2, x: 1050, y: 326 }, { t: 18, x: 1050, y: 326 }
  ])
}

export interface Edits {
  /** parts left out by hand */
  cuts: TimeRange[]
  /** what Zoomies cut by itself and was brought back, by its place in AUTO */
  kept: number[]
  /** automatic zooms that are switched off */
  off: number[]
  /** other strengths of automatic zooms */
  scale: Record<number, number>
  upright: boolean
}
export const UNTOUCHED: Edits = { cuts: [], kept: [], off: [], scale: {}, upright: false }

/* ---------- cuts ---------- */

/** Pauses in the talking, a little air left around the words; not where the mouse shows something. */
export const SILENCES: TimeRange[] = (() => {
  const out: TimeRange[] = []
  for (let i = 1; i < WORDS.length; i++) {
    const [start, end] = [WORDS[i - 1]!.end + 0.12, WORDS[i]!.start - 0.2]
    if (end - start < 0.4) continue
    if (TAKE.events.some((e) => e.t > start - 0.35 && e.t < end + 0.35)) {
      // keep what is being shown, cut the rest of the pause
      const busy = TAKE.events.filter((e) => e.t > start && e.t < end).map((e) => e.t)
      if (busy.length === 0) continue
      const after = Math.max(...busy) + 0.35
      if (end - after > 0.4) out.push({ start: after, end })
    } else out.push({ start, end })
  }
  return out
})()

/** Sentences that were begun, dropped and said again, found by the app's own code. */
export const REPEATS: TimeRange[] = findRepeats(WORDS.map((w) => ({ text: w.text, startSec: w.start, endSec: w.end })))

export interface Cut extends TimeRange {
  why: 'pause' | 'said twice' | 'your wish'
}
/** what Zoomies leaves out by itself */
export const AUTO: Cut[] = [...SILENCES.map((r): Cut => ({ ...r, why: 'pause' })), ...REPEATS.map((r): Cut => ({ ...r, why: 'said twice' }))]
const WEIGHT: Record<Cut['why'], number> = { pause: 0, 'said twice': 1, 'your wish': 2 }

/** All cuts; those that touch are one, named after the weightiest reason. */
export function cutsOf(e: Edits): Cut[] {
  const own = e.cuts.map((r): Cut => ({ ...r, why: 'your wish' }))
  const all = [...AUTO.filter((_, i) => !e.kept.includes(i)), ...own].sort((a, b) => a.start - b.start)
  const out: Cut[] = []
  for (const r of all) {
    const last = out.at(-1)
    if (last && r.start <= last.end + 0.25) {
      last.end = Math.max(last.end, r.end)
      if (WEIGHT[r.why] > WEIGHT[last.why]) last.why = r.why
    } else out.push({ ...r })
  }
  return out
}

export const lengthOf = (e: Edits): number => cutsOf(e).reduce((s, c) => s - (c.end - c.start), TAKE.durationSec)

/** The next moment that is in the video, from t on. */
export function shownFrom(e: Edits, t: number): number {
  const cut = cutsOf(e).find((c) => t >= c.start && t < c.end)
  return cut ? cut.end : t
}

/** Everything in this part comes back, whoever cut it. */
export function bringBack(e: Edits, r: TimeRange): Edits {
  const touches = (c: TimeRange): boolean => c.start < r.end && c.end > r.start
  return { ...e, cuts: e.cuts.filter((c) => !touches(c)), kept: [...new Set([...e.kept, ...AUTO.flatMap((s, i) => (touches(s) ? [i] : []))])] }
}

/* ---------- zooms ---------- */

const options = defaultPlannerOptions(DESK, TAKE.durationSec)
/** what Zoomies plans by itself; the number is the one in `auto-0`, `auto-1` ... */
export const ZOOMS: ZoomSegment[] = planZoomSegments(collectClickActions(TAKE.events, options), options, TAKE.events)

export const toggleZoom = (e: Edits, i: number): Edits => ({ ...e, off: e.off.includes(i) ? e.off.filter((n) => n !== i) : [...e.off, i] })
export const scaleOf = (e: Edits, i: number): number => e.scale[i] ?? ZOOMS[i]!.zoom

export function pathOf(e: Edits): CameraPath {
  const segments = ZOOMS.map((s, i) => ({ ...s, zoom: scaleOf(e, i) })).filter((_, i) => !e.off.includes(i))
  const path = buildPathFromSegments(segments, TAKE.events, options)
  return e.upright ? followVertically(path, TAKE.events, UPRIGHT_ASPECT) : path
}

/* ---------- words ---------- */

export function captionAt(t: number): Caption | null {
  const line = SENTENCES.find((s) => t >= s[0]!.start - 0.1 && t < s.at(-1)!.end + 0.5)
  if (!line) return null
  return { words: line.map((w) => w.text), lit: line.findIndex((w) => t >= w.start - 0.02 && t < w.end + 0.04) }
}

/** How loud it is, 0..1; made up, but exactly where the words are. */
export function loudnessAt(t: number): number {
  const w = WORDS.find((x) => t >= x.start && t < x.end)
  return w ? 0.35 + 0.65 * Math.abs(Math.sin(t * 23) * Math.cos(t * 9.1 + 1)) : 0.05
}

/* ---------- what an AI program does with it ---------- */

export interface Step {
  /** the tool of Zoomies, by its real name */
  tool: 'get_recording' | 'look' | 'edit'
  text: string
  /** the arguments of an edit, exactly as Zoomies takes them */
  args?: object
  /** moments of the finished video it looks at */
  pictures?: number[]
}

export interface Request {
  id: string
  ask: string
  before: Step[]
  /** the edit itself, then the look back */
  after: Step[]
  apply(e: Edits): Edits
  reply(e: Edits): string
  /** where the change is to be seen */
  from: number
}

const sec = (v: number): string => `${v.toFixed(1)} s`
const LAST = ZOOMS.length - 1
const COFFEE = SENTENCES[4]!
const ASIDE: TimeRange = { start: Number((COFFEE[0]!.start - 0.2).toFixed(1)), end: Number((COFFEE.at(-1)!.end + 0.2).toFixed(1)) }
const CLOSER = 2.8

export const REQUESTS: Request[] = [
  {
    id: 'coffee',
    ask: 'Somebody offered me a coffee in the middle. Take that out.',
    before: [{ tool: 'get_recording', text: `Reads what was said, and finds “${COFFEE.map((w) => w.text).join(' ')}” at ${sec(COFFEE[0]!.start)}.` }],
    after: [
      { tool: 'edit', text: 'Cuts it.', args: { cut: [ASIDE] } },
      { tool: 'look', text: 'Looks at the picture right after the cut.', pictures: [SENTENCES[5]![0]!.start] }
    ],
    apply: (e) => ({ ...e, cuts: [...e.cuts, ASIDE] }),
    reply: (e) => `Done. The coffee is gone, and the video is ${sec(lengthOf(e))} long now.`,
    from: SENTENCES[3]![0]!.start - 0.5
  },
  {
    id: 'closer',
    ask: 'Get closer when I flip the switches.',
    before: [{ tool: 'look', text: 'Looks at that moment of the video.', pictures: [ZOOMS[LAST]!.actionT0 + 0.4] }],
    after: [
      { tool: 'edit', text: 'Makes that one zoom stronger.', args: { change_zooms: [{ id: `auto-${LAST}`, scale: CLOSER }] } },
      { tool: 'look', text: 'Checks: all three switches are in the picture.', pictures: [ZOOMS[LAST]!.actionT0 + 0.4] }
    ],
    apply: (e) => ({ ...e, off: e.off.filter((n) => n !== LAST), scale: { ...e.scale, [LAST]: CLOSER } }),
    reply: () => `Done. That zoom went from ${ZOOMS[LAST]!.zoom.toFixed(1)}× to ${CLOSER.toFixed(1)}×. The others are as they were.`,
    from: ZOOMS[LAST]!.start - 0.8
  },
  {
    id: 'upright',
    ask: 'Now make it upright, for Shorts.',
    before: [],
    after: [
      { tool: 'edit', text: 'Changes the shape.', args: { look: { aspect: '9:16' } } },
      { tool: 'look', text: 'Checks what the picture shows now.', pictures: [5.9, ZOOMS[LAST]!.actionT0 + 0.6] }
    ],
    apply: (e) => ({ ...e, upright: true }),
    reply: () => 'Done. It’s 9:16 now, and the picture follows your pointer from side to side.',
    from: SENTENCES[2]![0]!.start - 0.1
  }
]
