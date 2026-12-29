import type { CutRange } from '../audio/silence'
import { effectiveCuts, effectiveTimeline } from '../edit/cuts'
import { zoomBlocks } from '../planner/projectEdits'
import { recordedViews } from '../planner/viewPlanner'
import type { RecordingMeta } from '../recording/io'
import type { CameraMove, Chapter, HiddenArea, Mark, Overlay, Rect, SpeedRange, TextOnTop, TimeRange, VideoComment, ViewRange, VolumeRange, ZoomEdit } from '../recording/types'

/**
 * What the finished video looks like right now, for a program that can read
 * but not watch. project.json only holds what differs from what Zoomies does by
 * itself; this holds the result, all in seconds of the recording.
 */
export interface Overview {
  about: string
  title: string | null
  screen: { width: number; height: number }
  recordingSec: number
  finishedSec: number
  /** what is said; null = nobody has listened to it yet */
  speech: { sentences: Array<TimeRange & { text: string }>; words: Array<[start: number, end: number, word: string]> } | null
  cuts: Array<TimeRange & { by: 'silence' | 'repeat' | 'project.json' }>
  /** what goes by faster, without sound */
  speeds: SpeedRange[]
  /** places of the screen that nobody can read */
  hidden: HiddenArea[]
  /** each one as it would stand in project.json */
  zooms: Array<ZoomEdit & { by: 'Zoomies' | 'project.json' }>
  /** null without a camera */
  views: Array<ViewRange & { by: 'Zoomies' | 'project.json' }> | null
  /** where the camera is somewhere else, or closer, than in the rest of the video; as it stands in project.json */
  cameraMoves: CameraMove[]
  /** pictures and videos on top, each as it stands in project.json */
  overlays: Overlay[]
  /** words on top */
  texts: TextOnTop[]
  /** what points at places of the screen */
  marks: Mark[]
  /** where the sound is quieter or louder than in the rest */
  volumes: VolumeRange[]
  chapters: Chapter[]
  /** what the user wants changed, and what was done about it */
  comments: VideoComment[]
  /** when the user pressed the mistake key while recording: the attempt right before should be cut, and is said again after */
  mistakes: number[]
  clicks: Array<[at: number, x: number, y: number]>
  /** the window, dialog or menu the user works in from that moment on; without titles, which can be private */
  windows: Array<Rect & { at: number; id: string; control?: Rect }>
  typing: TimeRange[]
  scrolling: TimeRange[]
}

/** closer together than this they are one stretch */
const TOGETHER_SEC = 1.5

const sec = (v: number): number => Math.round(v * 100) / 100
const span = (r: TimeRange): TimeRange => ({ start: sec(r.start), end: sec(r.end) })

function stretches(times: number[]): TimeRange[] {
  const out: TimeRange[] = []
  for (const t of times) {
    const last = out.at(-1)
    if (last && t - last.end < TOGETHER_SEC) last.end = t
    else out.push({ start: t, end: t })
  }
  return out.map(span)
}

export function overviewOf(meta: RecordingMeta, silences: CutRange[]): Overview {
  const { manifest, project, events: { events } } = meta
  const { durationSec } = manifest
  const timeline = effectiveTimeline(silences, project, durationSec)
  const own = new Set(project.zooms.map((z) => z.id))
  const without = { ...project, cutSilences: false, cutRepeats: false }
  const repeats = effectiveCuts([], { ...project, cuts: [], cutSilences: false }, durationSec)
  const byHand = effectiveCuts(silences, without, durationSec)
  const segments = project.captions?.segments
  const camera = manifest.files.webcam !== null && project.webcamBubble?.enabled !== false
  return {
    about: 'Written by Zoomies, never edit it. All times are seconds of the recording, not of the finished video. See FOR-AI.md.',
    title: project.title ?? null,
    screen: { width: manifest.screen.width, height: manifest.screen.height },
    recordingSec: sec(durationSec),
    finishedSec: sec(timeline?.durationNew ?? durationSec),
    speech: segments
      ? {
          sentences: segments.map((s) => ({ start: sec(s.startSec), end: sec(s.endSec), text: s.text })),
          words: segments.flatMap((s) => (s.words ?? []).map((w): [number, number, string] => [sec(w.startSec), sec(w.endSec), w.text]))
        }
      : null,
    cuts: effectiveCuts(silences, project, durationSec).map((c) => {
      const middle = (c.start + c.end) / 2
      const within = (all: TimeRange[]): boolean => all.some((h) => h.start <= middle && middle <= h.end)
      return { ...span(c), by: within(byHand) ? 'project.json' : within(repeats) ? 'repeat' : 'silence' }
    }),
    speeds: (project.speeds ?? []).map((s) => ({ ...span(s), rate: s.rate })),
    hidden: (project.hidden ?? []).map(({ id, ...h }) => ({ id, ...span(h), x: Math.round(h.x), y: Math.round(h.y), w: Math.round(h.w), h: Math.round(h.h) })),
    zooms: zoomBlocks(meta).map((z) => ({
      id: z.id, startSec: sec(z.startSec), endSec: sec(z.endSec), center: { x: Math.round(z.center.x), y: Math.round(z.center.y) }, scale: sec(z.scale),
      ...(z.added ? { added: true } : {}), ...(z.disabled ? { disabled: true } : {}), ...(z.still ? { still: true } : {}),
      ...(z.instant ? { instant: true } : {}), ...(z.glass ? { glass: true } : {}),
      by: own.has(z.id) ? 'project.json' : 'Zoomies'
    })),
    views: camera
      ? recordedViews(meta, timeline).map((v) => ({ ...span(v), view: v.view, by: v.own ? 'project.json' : 'Zoomies' }))
      : null,
    cameraMoves: camera ? (project.cameraMoves ?? []).map((m) => ({ ...m, ...span(m) })) : [],
    overlays: (project.overlays ?? []).map((o) => ({ ...o, ...span(o) })),
    texts: (project.texts ?? []).map((o) => ({ ...o, ...span(o) })),
    marks: (project.marks ?? []).map((m) => ({ ...m, ...span(m) })),
    volumes: (project.volumes ?? []).map((v) => ({ ...v, ...span(v) })),
    chapters: (project.chapters ?? []).map((c) => ({ at: sec(c.at), title: c.title })),
    comments: (project.comments ?? []).map(({ end, ...c }) => ({ ...c, start: sec(c.start), ...(end === undefined ? {} : { end: sec(end) }) })),
    mistakes: (project.mistakes ?? []).map(sec),
    clicks: events.flatMap((e): Array<[number, number, number]> => (e.type === 'click' ? [[sec(e.t), Math.round(e.x), Math.round(e.y)]] : [])),
    windows: events.flatMap((e) => (e.type === 'window' ? [{ at: sec(e.t), id: e.id, ...e.bounds, ...(e.control ? { control: e.control } : {}) }] : [])),
    typing: stretches(events.flatMap((e) => (e.type === 'typing' ? [e.t] : []))),
    scrolling: stretches(events.flatMap((e) => (e.type === 'scroll' ? [e.t] : [])))
  }
}
