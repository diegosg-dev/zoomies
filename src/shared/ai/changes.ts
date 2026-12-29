import { mergeRanges, subtractRange } from '../edit/cuts'
import { zoomBlocks } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import type { ProjectFile, TimeRange, VolumeRange } from '../recording/types'
import { settingsOf } from './settings'

/** What an AI program left behind, to tell later what the user changed by hand. Kept in the recording's folder. */
export interface LeftBehind {
  /** project.json after its last edit */
  project: ProjectFile
  /** what the user had changed by hand before that edit, oldest first */
  earlier: string[]
}
export const MOST_CHANGES = 60

/** shorter than this it is only rounding */
const SHORTEST_SEC = 0.05

const sec = (v: number): number => Math.round(v * 100) / 100
const span = (r: TimeRange): string => `${sec(r.start)} to ${sec(r.end)} s`
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
export const minus = (a: TimeRange[] = [], b: TimeRange[] = []): TimeRange[] =>
  b.reduce(subtractRange, mergeRanges(a)).filter((r) => r.end - r.start >= SHORTEST_SEC)

/** Things with an id or another key: new, gone, and different. */
function compare<T>(a: readonly T[] = [], b: readonly T[] = [], key: (x: T) => string, say: { added(x: T): string; gone(x: T): string; changed(from: T, to: T): string }): string[] {
  const [before, after] = [a, b].map((all) => new Map(all.map((x) => [key(x), x]))) as [Map<string, T>, Map<string, T>]
  return [
    ...[...after].flatMap(([k, x]) => (!before.has(k) ? [say.added(x)] : same(before.get(k), x) ? [] : [say.changed(before.get(k)!, x)])),
    ...[...before].flatMap(([k, x]) => (after.has(k) ? [] : [say.gone(x)]))
  ]
}
/** `scale 1.8 to 1.4`, for the parts that differ */
const differences = (from: object, to: object): string => {
  const [a, b] = [from as Record<string, unknown>, to as Record<string, unknown>]
  const show = (v: unknown): string => (v === undefined ? 'nothing' : typeof v === 'number' ? String(sec(v)) : typeof v === 'string' ? v : JSON.stringify(v))
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k])).map((k) => `${k} from ${show(a[k])} to ${show(b[k])}`).join(', ')
}

const loud = (v: VolumeRange): string => `voice ${sec(v.mic ?? 1)}, computer_sound ${sec(v.system ?? 1)}`

/** What is different in the edits of a recording, in words, with times in seconds of the recording and the ids of get_recording. */
export function changesBetween(meta: RecordingMeta, before: ProjectFile, after: ProjectFile): string[] {
  const camera = meta.manifest.files.webcam !== null
  const cutsNow = minus(after.cuts, before.cuts)
  const back = mergeRanges([...minus(before.cuts, after.cuts), ...minus(after.keep, before.keep)])
  // those Zoomies planned itself also move when a setting changes; only what stands in project.json was touched by hand
  const touched = (p: ProjectFile, id: string): string => JSON.stringify(p.zooms.find((z) => z.id === id))
  const blocks = (p: ProjectFile) => zoomBlocks({ ...meta, project: p })
    .filter((z) => touched(before, z.id) !== touched(after, z.id))
    .map((z) => ({ id: z.id, on: !z.disabled, start: sec(z.startSec), end: sec(z.endSec), x: Math.round(z.center.x), y: Math.round(z.center.y), scale: sec(z.scale), still: !!z.still, glass: !!z.glass, instant: !!z.instant }))
  type Block = ReturnType<typeof blocks>[number]
  const zoom = (z: Block): string => `zoom ${z.id} (${span(z)}, at ${z.x}, ${z.y}, scale ${z.scale})`
  const settings = (p: ProjectFile): Record<string, object> => {
    const { look, behavior, captions } = settingsOf(p, camera)
    return { look, behavior, captions: captions ?? {} }
  }
  const [from, to] = [settings(before), settings(after)]
  return [
    ...cutsNow.map((r) => `cut out ${span(r)}`),
    ...back.map((r) => `brought back ${span(r)}`),
    ...(same(before.trim, after.trim) ? [] : [after.trim ? `the video now goes from ${span(after.trim)}` : 'the video has its whole length again']),
    ...compare(blocks(before), blocks(after), (z) => z.id, {
      added: (z) => `added ${zoom(z)}`, gone: (z) => `removed ${zoom(z)}`,
      changed: (a, b) => (a.on && !b.on ? `removed ${zoom(a)}` : `changed zoom ${b.id}: ${differences(a, b)}`)
    }),
    ...compare(before.speeds, after.speeds, (s) => `${sec(s.start)}`, {
      added: (s) => `${span(s)} goes by ${s.rate} times faster`, gone: (s) => `${span(s)} has its normal speed again`, changed: (_a, s) => `${span(s)} goes by ${s.rate} times faster`
    }),
    ...compare(before.hidden, after.hidden, (h) => h.id, {
      added: (h) => `hid a place, ${h.id} (${span(h)}, at ${Math.round(h.x)}, ${Math.round(h.y)}, ${Math.round(h.w)} x ${Math.round(h.h)})`, gone: (h) => `no longer hides ${h.id} (${span(h)})`,
      changed: (a, b) => `changed hidden place ${b.id}: ${differences(a, b)}`
    }),
    ...compare(before.views, after.views, (v) => `${sec(v.start)}`, {
      added: (v) => `chose view ${v.view} for ${span(v)}`, gone: (v) => `no longer view ${v.view} for ${span(v)}`, changed: (_a, v) => `chose view ${v.view} for ${span(v)}`
    }),
    ...compare(before.cameraMoves, after.cameraMoves, (m) => `${sec(m.start)}`, {
      added: ({ start, end, ...m }) => `camera for ${span({ start, end })}: ${JSON.stringify(m)}`, gone: (m) => `camera for ${span(m)} is as in the rest of the video again`,
      changed: (_a, { start, end, ...m }) => `camera for ${span({ start, end })}: ${JSON.stringify(m)}`
    }),
    ...compare(before.overlays, after.overlays, (o) => o.id, {
      added: (o) => `added ${o.kind} ${o.id} on top (${span(o)})`, gone: (o) => `removed ${o.kind} ${o.id} from the top (${span(o)})`, changed: (a, b) => `changed ${b.kind} ${b.id} on top: ${differences(a, b)}`
    }),
    ...compare(before.texts, after.texts, (o) => o.id, {
      added: (o) => `added text ${o.id} “${o.text}” (${span(o)})`, gone: (o) => `removed text ${o.id} “${o.text}”`, changed: (a, b) => `changed text ${b.id}: ${differences(a, b)}`
    }),
    ...compare(before.marks, after.marks, (m) => m.id, {
      added: (m) => `added ${m.kind} ${m.id} (${span(m)}, at ${Math.round(m.x)}, ${Math.round(m.y)}, ${Math.round(m.w)} x ${Math.round(m.h)})`, gone: (m) => `removed ${m.kind} ${m.id}`,
      changed: (a, b) => `changed ${b.kind} ${b.id}: ${differences(a, b)}`
    }),
    ...compare(before.volumes, after.volumes, (v) => `${sec(v.start)}`, {
      added: (v) => `loudness for ${span(v)}: ${loud(v)}`, gone: (v) => `${span(v)} is as loud as the rest again`, changed: (_a, v) => `loudness for ${span(v)}: ${loud(v)}`
    }),
    ...compare(before.chapters, after.chapters, (c) => `${sec(c.at)}`, {
      added: (c) => `chapter “${c.title}” at ${sec(c.at)} s`, gone: (c) => `no chapter “${c.title}” at ${sec(c.at)} s any more`, changed: (a, b) => `renamed chapter “${a.title}” to “${b.title}”`
    }),
    ...(!before.captions && after.captions ? ['made captions'] : before.captions && !after.captions ? ['removed the captions']
      : (after.captions?.segments ?? []).flatMap((s) => {
        const was = before.captions!.segments.find((x) => x.id === s.id)
        return was && was.text !== s.text ? [`corrected caption ${s.id} from “${was.text}” to “${s.text}”`] : []
      })),
    ...Object.keys(from).filter((k) => !(k === 'captions' && !(before.captions && after.captions)) && !same(from[k], to[k])).map((k) => `${k}: ${differences(from[k]!, to[k]!)}`)
  ]
}

/** What was kept in the folder, if it can still be used. */
export function readLeft(v: unknown, clean: (project: unknown) => ProjectFile): LeftBehind | null {
  const l = v as Partial<LeftBehind> | null
  if (typeof l !== 'object' || l === null || typeof l.project !== 'object' || l.project === null) return null
  return { project: clean(l.project), earlier: (Array.isArray(l.earlier) ? l.earlier : []).filter((x): x is string => typeof x === 'string').slice(-MOST_CHANGES) }
}
