import type { CutRange } from '../audio/silence'
import { effectiveTimeline } from '../edit/cuts'
import { zoomBlocks } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import type { CaptionWord, ProjectFile, TimeRange } from '../recording/types'
import { minus } from './changes'
import { settingsOf } from './settings'

/**
 * What a wish has done, for the person who made it: a few numbers, and one line for each change that leads to its place.
 * `changesBetween` tells an AI program the same with ids and exact values.
 */
export interface WishSummary {
  /** "3 cuts", "1 zoom" */
  counts: string[]
  /** seconds of the finished video; null = as long as before */
  length: { from: number; to: number } | null
  changes: SummaryLine[]
}
export interface SummaryLine {
  /** seconds of the recording; null = it is about all of the video */
  at: number | null
  text: string
}
/** The project before and after something an AI program did, without what the user did in between. */
export type Step = readonly [before: ProjectFile, after: ProjectFile]

const MOST_WORDS = 7
/** two places closer than this are the same one */
const SAME_SEC = 0.05

const VIEWS = { screen: 'Screen', face: 'Camera alone', side: 'Screen and camera side by side' } as const
const MARKS = { box: 'Frame', arrow: 'Arrow', spotlight: 'Spotlight' } as const
const NAMES: Record<string, string> = {
  title: 'Title', aspect: 'Shape', backdrop: 'Background', wallpaper: 'Wallpaper', color: 'Background colour', padding: 'Margin', corners: 'Round corners',
  pointer: 'Pointer', pointer_size: 'Pointer size', highlight_clicks: 'Clicks highlighted', camera: 'Camera', camera_size: 'Camera size', camera_corner: 'Camera corner',
  camera_shape: 'Camera shape', camera_mirror: 'Camera mirrored', cut_silences: 'Pauses cut out', cut_repeats: 'Repeated sentences cut out', auto_zoom: 'Automatic zooms',
  auto_views: 'Automatic views', zoom_strength: 'Zoom strength', zoom_early: 'Zooms earlier by', zoom_stay: 'Zooms stay for', speed: 'Camera speed', motion_blur: 'Motion blur',
  clean_voice: 'Noise removed', even_voice: 'Voice evenly loud', voice: 'Voice volume', computer_sound: 'Computer sound volume', show: 'Captions', size: 'Caption size'
}
const CORNERS: Record<string, string> = { tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' }
const SECONDS = new Set(['zoom_early', 'zoom_stay'])

const round = (v: number, to = 10): number => Math.round(v * to) / to
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const long = (r: TimeRange): string => `${Math.max(0.1, round(r.end - r.start))} s`
const count = (n: number, one: string, many = `${one}s`): string[] => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`])

const line = (text: string): string => { const one = text.replace(/\s+/g, ' '); return one.length > 40 ? `${one.slice(0, 39)}…` : one }

/** The words that are said in a part, as many as fit in a line. */
function saidIn(words: CaptionWord[], r: TimeRange): string {
  const said = words.filter((w) => (w.startSec + w.endSec) / 2 > r.start && (w.startSec + w.endSec) / 2 < r.end).map((w) => w.text)
  return said.length === 0 ? '' : `: “${said.slice(0, MOST_WORDS).join(' ')}${said.length > MOST_WORDS ? ' …' : ''}”`
}

const shown = (key: string, v: unknown): string =>
  typeof v === 'boolean' ? (v ? 'on' : 'off') : typeof v === 'number' ? `${round(v, 100)}${SECONDS.has(key) ? ' s' : ''}` : typeof v === 'string' ? (key === 'camera_corner' ? CORNERS[v] ?? v : v) : 'none'

/** The parts of two lists that are new, gone or different. */
function changed<T>(a: readonly T[] = [], b: readonly T[] = [], key: (x: T) => string | number): { added: T[]; gone: T[]; different: Array<[from: T, to: T]> } {
  const [before, after] = [new Map(a.map((x) => [key(x), x])), new Map(b.map((x) => [key(x), x]))]
  return {
    added: b.filter((x) => !before.has(key(x))), gone: a.filter((x) => !after.has(key(x))),
    different: b.flatMap((x) => (before.has(key(x)) && !same(before.get(key(x)), x) ? [[before.get(key(x))!, x] as [T, T]] : []))
  }
}

export function summaryOf(meta: RecordingMeta, silences: CutRange[], steps: readonly Step[]): WishSummary {
  const lines: SummaryLine[] = []
  const n = { cuts: 0, back: 0, fast: 0, hidden: 0, zooms: 0, views: 0, top: 0, texts: 0, marks: 0, loud: 0, chapters: 0, captions: 0, settings: 0, answers: 0 }
  const say = (at: number | null, text: string): void => void lines.push({ at, text })
  for (const [before, after] of steps) {
    const words = (after.captions ?? before.captions)?.segments.flatMap((s) => s.words ?? []) ?? []

    // ---------- what is in the video ----------
    for (const r of minus(after.cuts, before.cuts)) { n.cuts++; say(r.start, `Cut ${long(r)}${saidIn(words, r)}`) }
    // `keep` holds on to a part that Zoomies would cut by itself; without it, it goes again
    for (const r of [...minus(before.cuts, after.cuts), ...minus(after.keep, before.keep)]) { n.back++; say(r.start, `Brought back ${long(r)}${saidIn(words, r)}`) }
    const end = meta.manifest.durationSec
    const [t0, t1] = [before.trim ?? { start: 0, end }, after.trim ?? { start: 0, end }]
    if (Math.abs(t0.start - t1.start) > SAME_SEC) say(t1.start, 'The video begins here')
    if (Math.abs(t0.end - t1.end) > SAME_SEC) say(t1.end, 'The video ends here')

    const speeds = changed(before.speeds, after.speeds, (s) => round(s.start, 20))
    n.fast += speeds.added.length + speeds.gone.length + speeds.different.length
    for (const s of [...speeds.added, ...speeds.different.map(([, b]) => b)]) say(s.start, `${long(s)} go by ${s.rate}× faster`)
    for (const s of speeds.gone) say(s.start, 'Normal speed again')

    // ---------- the picture ----------
    const places = changed(before.hidden, after.hidden, (h) => h.id)
    n.hidden += places.added.length + places.gone.length + places.different.length
    for (const h of places.added) say(h.start, `Place hidden for ${long(h)}`)
    for (const h of places.gone) say(h.start, 'Hidden place shown again')
    for (const [, h] of places.different) say(h.start, 'Hidden place changed')

    // zooms made by Zoomies also move when a setting changes; only those in the project were touched
    const touched = (p: ProjectFile, id: string): unknown => p.zooms.find((z) => z.id === id)
    const zooms = (p: ProjectFile) => zoomBlocks({ ...meta, project: p }).filter((z) => !same(touched(before, z.id), touched(after, z.id)))
    const [was, is] = [zooms(before).filter((z) => !z.disabled), zooms(after).filter((z) => !z.disabled)]
    const z = changed(was, is, (x) => x.id)
    n.zooms += z.added.length + z.gone.length + z.different.length
    for (const x of z.added) say(x.startSec, x.glass ? 'New magnifying glass' : `New zoom, ${round(x.scale)}×`)
    for (const x of z.gone) say(x.startSec, 'Zoom removed')
    for (const [a, b] of z.different) say(b.startSec, Math.abs(a.scale - b.scale) >= 0.05 ? `Zoom changed, ${round(a.scale)}× to ${round(b.scale)}×` : Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y) > 1 ? 'Zoom shows another place' : 'Zoom changed')

    const v = changed(before.views, after.views, (x) => round(x.start, 20))
    const moves = changed(before.cameraMoves, after.cameraMoves, (x) => round(x.start, 20))
    n.views += v.added.length + v.gone.length + v.different.length + moves.added.length + moves.gone.length + moves.different.length
    for (const x of [...v.added, ...v.different.map(([, b]) => b)]) say(x.start, `${VIEWS[x.view]} for ${long(x)}`)
    for (const x of v.gone) say(x.start, 'View chosen by Zoomies again')
    for (const m of [...moves.added, ...moves.different.map(([, b]) => b)]) {
      const how = [m.hidden ? 'hidden' : '', m.corner ? CORNERS[m.corner]! : '', m.closer && m.closer !== 1 ? `${round(m.closer)}× closer` : '', m.size && m.size !== 1 ? `size ${round(m.size)}` : ''].filter(Boolean)
      say(m.start, `Camera ${how.join(', ') || 'as usual'} for ${long(m)}`)
    }
    for (const m of moves.gone) say(m.start, 'Camera as in the rest of the video again')

    const top = changed(before.overlays, after.overlays, (o) => o.id)
    n.top += top.added.length + top.gone.length + top.different.length
    for (const o of top.added) say(o.start, `${o.kind === 'image' ? 'Picture' : 'Video'} on top for ${long(o)}`)
    for (const o of top.gone) say(o.start, `${o.kind === 'image' ? 'Picture' : 'Video'} on top removed`)
    for (const [, o] of top.different) say(o.start, `${o.kind === 'image' ? 'Picture' : 'Video'} on top changed`)

    const texts = changed(before.texts, after.texts, (o) => o.id)
    n.texts += texts.added.length + texts.gone.length + texts.different.length
    for (const o of texts.added) say(o.start, `Text “${line(o.text)}” for ${long(o)}`)
    for (const o of texts.gone) say(o.start, `Text “${line(o.text)}” removed`)
    for (const [, o] of texts.different) say(o.start, `Text changed, “${line(o.text)}”`)
    const marks = changed(before.marks, after.marks, (m) => m.id)
    n.marks += marks.added.length + marks.gone.length + marks.different.length
    for (const m of marks.added) say(m.start, `${MARKS[m.kind]} for ${long(m)}`)
    for (const m of marks.gone) say(m.start, `${MARKS[m.kind]} removed`)
    for (const [, m] of marks.different) say(m.start, `${MARKS[m.kind]} changed`)

    const volumes = changed(before.volumes, after.volumes, (v) => round(v.start, 20))
    n.loud += volumes.added.length + volumes.gone.length + volumes.different.length
    for (const v of [...volumes.added, ...volumes.different.map(([, b]) => b)]) {
      const how = ([['Microphone', v.mic], ['Computer', v.system]] as const).flatMap(([name, g]) => (g === undefined ? [] : [`${name} ${g === 0 ? 'silent' : `at ${Math.round(g * 100)}%`}`]))
      say(v.start, `${how.join(', ')} for ${long(v)}`)
    }
    for (const v of volumes.gone) say(v.start, 'As loud as the rest again')

    // ---------- words ----------
    const chapters = changed(before.chapters, after.chapters, (c) => round(c.at, 20))
    n.chapters += chapters.added.length + chapters.gone.length + chapters.different.length
    for (const c of [...chapters.added, ...chapters.different.map(([, b]) => b)]) say(c.at, `Chapter “${c.title}”`)
    for (const c of chapters.gone) say(c.at, `Chapter “${c.title}” removed`)
    if (!before.captions && after.captions) say(null, 'Captions made')
    else if (before.captions && !after.captions) say(null, 'Captions removed')
    else {
      const old = new Map((before.captions?.segments ?? []).map((s) => [s.id, s.text]))
      for (const s of after.captions?.segments ?? []) {
        if (!old.has(s.id) || old.get(s.id) === s.text) continue
        n.captions++
        say(s.startSec, `Caption now “${s.text}”`)
      }
    }
    const open = new Map((before.comments ?? []).map((c) => [c.id, c.answer]))
    n.answers += (after.comments ?? []).filter((c) => c.answer && open.has(c.id) && open.get(c.id) !== c.answer).length

    // ---------- all of the video ----------
    const camera = meta.manifest.files.webcam !== null
    const [from, to] = [settingsOf(before, camera), settingsOf(after, camera)]
    for (const part of ['look', 'behavior', 'captions'] as const) {
      const [a, b] = [from[part] as Record<string, unknown> | undefined, to[part] as Record<string, unknown> | undefined]
      if (part === 'captions' && !(a && b)) continue
      for (const k of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
        if (same(a?.[k], b?.[k])) continue
        n.settings++
        // what a background has depends on its kind, so there may be nothing it was before
        say(null, `${NAMES[k] ?? k}: ${a?.[k] === undefined || typeof b?.[k] === 'boolean' ? '' : `${shown(k, a[k])} → `}${shown(k, b?.[k])}`)
      }
    }
  }

  const seconds = (p: ProjectFile): number => effectiveTimeline(silences, p, meta.manifest.durationSec)?.durationNew ?? meta.manifest.durationSec
  // with an edit by hand in between, the difference would not be the wish's alone
  const [from, to] = steps.length === 1 ? [seconds(steps[0]![0]), seconds(steps[0]![1])] : [0, 0]
  return {
    counts: [
      ...count(n.cuts, 'cut'), ...count(n.back, 'part brought back', 'parts brought back'), ...count(n.fast, 'change of speed', 'changes of speed'), ...count(n.hidden, 'hidden place'), ...count(n.zooms, 'zoom'), ...count(n.views, 'view'), ...count(n.top, 'picture on top', 'pictures on top'), ...count(n.texts, 'text'), ...count(n.marks, 'mark'), ...count(n.loud, 'change of loudness', 'changes of loudness'),
      ...count(n.chapters, 'chapter'), ...count(n.captions, 'caption'), ...count(n.settings, 'setting'), ...count(n.answers, 'comment answered', 'comments answered')
    ],
    length: Math.abs(from - to) >= 0.5 ? { from, to } : null,
    changes: lines.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || 0)
  }
}

/** One more edit of an AI program: goes on with the last step, unless the user changed something in between. */
export function withStep(steps: readonly Step[], before: ProjectFile, after: ProjectFile): Step[] {
  const last = steps.at(-1)
  return last && last[1] === before ? [...steps.slice(0, -1), [last[0], after]] : [...steps, [before, after]]
}
