import type { RecordingMeta } from '../recording/io'
import type { ProjectFile, RecordedEvent, ZoomEdit } from '../recording/types'
import { lengthOf, type TimelineMap } from '../audio/silence'
import { planSections } from './sections'
import {
  buildPathFromSegments,
  collectClickActions,
  defaultPlannerOptions,
  planZoomSegments,
  stayZoomed,
  withMotion,
  type CameraPath,
  type ZoomSegment
} from './zoomPlanner'

/** One automatic zoom, listed in the review screen with a stable id. */
export interface AutoZoom {
  id: string
  startSec: number
  endSec: number
  center: { x: number; y: number }
  scale: number
  clicks: number
}

/**
 * The zooms Zoomies plans by itself. When the screen was read they show whole things (sections.ts). Otherwise, and in
 * narrow videos, where a whole section would be tiny, they go to the clicks. The two have ids of their own, so that an
 * edit never lands on a zoom of the other kind.
 */
function planned(meta: RecordingMeta): Array<{ id: string; s: ZoomSegment }> {
  const opts = plannerOpts(meta)
  const { events: { events }, layout, project } = meta
  if (layout && (project.aspect ?? '16:9') === '16:9') {
    const words = (project.captions?.segments ?? []).flatMap((c) => c.words ?? [])
    return planSections(layout, events, words, opts, (project.views ?? []).filter((v) => v.view === 'face')).flatMap((s, i) => (s ? [{ id: `part-${i}`, s }] : []))
  }
  return rawAutoSegments(meta, opts).map((s, i) => ({ id: `auto-${i}`, s }))
}

const plannerOpts = (meta: RecordingMeta) =>
  withMotion(
    defaultPlannerOptions({ width: meta.manifest.screen.width, height: meta.manifest.screen.height }, meta.manifest.durationSec),
    meta.project.motion
  )

const rawAutoCache = new WeakMap<RecordedEvent[], { key: string; segments: ZoomSegment[] }>()

/** Cached raw automatic zoom segments: depends only on immutable events, screen, duration and motion settings. */
function rawAutoSegments(meta: RecordingMeta, opts: ReturnType<typeof plannerOpts>): ZoomSegment[] {
  const events = meta.events.events
  const m = meta.project.motion
  const key = `${opts.screen.width}x${opts.screen.height}|${opts.durationSec}|${m?.speed ?? ''}:${m?.leadSec ?? ''}:${m?.staySec ?? ''}`
  const hit = rawAutoCache.get(events)
  if (hit && hit.key === key) return hit.segments
  const actions = collectClickActions(events, opts)
  const segments = planZoomSegments(actions, opts, events)
  rawAutoCache.set(events, { key, segments })
  return segments
}

/**
 * The automatic zoom segments of a recording, with stable ids (`auto-0`,
 * `auto-1`, ...). The plan is deterministic from events.json, which never
 * changes, so ids stay valid across sessions.
 */
export function autoZoomSegments(meta: RecordingMeta): AutoZoom[] {
  return planned(meta).map(({ id, s }) => ({
    id,
    startSec: s.start,
    endSec: s.end,
    center: { x: s.x, y: s.y },
    scale: s.zoom,
    clicks: s.clicks
  }))
}

/** Clamped start/end of user-added, non-disabled zooms without running the automatic zoom planner. */
export function addedZoomRanges(meta: RecordingMeta): Array<{ start: number; end: number }> {
  const zooms = meta.project.zooms
  if (!zooms || zooms.length === 0) return []
  const opts = plannerOpts(meta)
  const lastEnd = Math.max(0, opts.durationSec - opts.rampSec)
  const out: Array<{ start: number; end: number }> = []
  for (let i = 0; i < zooms.length; i++) {
    const e = zooms[i]!
    if (!e.added || e.disabled) continue
    const start = Math.min(Math.max(0, e.startSec), Math.max(0, lastEnd - MIN_ZOOM_SEC))
    const end = Math.min(Math.max(start + MIN_ZOOM_SEC, e.endSec), Math.max(start + 0.05, lastEnd))
    out.push({ start, end })
  }
  return out
}

const clampZoom = (z: number): number => Math.min(8, Math.max(1, z))

/** Shortest zoom that can be made by hand, and the pause the camera needs between two. */
export const MIN_ZOOM_SEC = 0.5
export const zoomGapSec = (meta: RecordingMeta): number => plannerOpts(meta).mergeSec

/** A zoom as the editor shows it: planned or made by hand, with all edits applied. */
export interface ZoomBlock {
  id: string
  startSec: number
  endSec: number
  center: { x: number; y: number }
  scale: number
  clicks: number
  added: boolean
  disabled: boolean
  still: boolean
  instant: boolean
  glass: boolean
}

interface Planned {
  block: ZoomBlock
  segment: ZoomSegment
}

function plannedZooms(meta: RecordingMeta): Planned[] {
  const opts = plannerOpts(meta)
  const { project } = meta
  const edits = new Map((project.zooms ?? []).map((z) => [z.id, z]))
  const strength = typeof project.zoomStrength === 'number' ? project.zoomStrength : 1
  const lastEnd = Math.max(0, opts.durationSec - opts.rampSec) // room for zooming out
  const out: Planned[] = []
  const add = (id: string, s: ZoomSegment, edit: ZoomEdit | undefined): void => {
    const center = edit?.center && Number.isFinite(edit.center.x) && Number.isFinite(edit.center.y) ? edit.center : { x: s.x, y: s.y }
    const scale = clampZoom(edit && Number.isFinite(edit.scale) ? edit.scale : s.zoom * strength)
    let segment: ZoomSegment = {
      ...s, x: center.x, y: center.y, zoom: scale,
      still: edit ? edit.still === true : s.still === true, ...(edit?.instant ? { instant: true } : {}), ...(edit?.glass ? { glass: true } : {}),
      loose: edit === undefined && s.loose === true
    }
    if (edit?.moved || edit?.added) {
      const start = Math.min(Math.max(0, edit.startSec), Math.max(0, lastEnd - MIN_ZOOM_SEC))
      const end = Math.min(Math.max(start + MIN_ZOOM_SEC, edit.endSec), Math.max(start + 0.05, lastEnd))
      // arrive in time for the first click, or take the normal time to zoom in
      const click = s.actionT0 > start && s.actionT0 < end ? s.actionT0 : start + opts.rampSec / 0.9
      segment = { ...segment, start, end, actionT0: Math.min(click, end), actionT1: end }
    }
    out.push({
      segment,
      block: {
        id, startSec: segment.start, endSec: segment.end, center, scale, clicks: s.clicks,
        added: edit?.added === true, disabled: edit?.disabled === true, still: segment.still === true,
        instant: edit?.instant === true, glass: edit?.glass === true
      }
    })
  }
  if (project.autoZoom !== false) {
    for (const { id, s } of planned(meta)) add(id, s, edits.get(id))
  }
  for (const e of project.zooms ?? []) {
    if (!e.added) continue
    add(e.id, { start: e.startSec, end: e.endSec, x: e.center.x, y: e.center.y, zoom: e.scale, actionT0: e.startSec, actionT1: e.endSec, clicks: 0 }, e)
  }
  return out.sort((a, b) => a.segment.start - b.segment.start)
}

/** Every zoom of a recording for the editor, switched off ones included, in order of time. */
export const zoomBlocks = (meta: RecordingMeta): ZoomBlock[] => plannedZooms(meta).map((p) => p.block)

/**
 * The zoom segments the viewer sees: switched off ones are gone, edits and
 * zoomStrength applied (the latter only without an own scale), and never two at
 * the same time. Shared by the camera path builder and the webcam bubble
 * planner, so the bubble reacts to the same zooms.
 */
export function effectiveZoomSegments(meta: RecordingMeta): ZoomSegment[] {
  const gap = zoomGapSec(meta)
  const out: ZoomSegment[] = []
  for (const { block, segment } of plannedZooms(meta)) {
    if (block.disabled) continue
    const prev = out[out.length - 1]
    if (prev && segment.start < prev.end + gap) {
      // the camera needs time to get there; the later zoom keeps its place
      prev.end = segment.start - gap
      if (prev.end - prev.start < 0.3) out.pop()
    }
    out.push({ ...segment })
  }
  return out
}

/** Change one zoom, planned or made by hand. */
export function editZoom(project: ProjectFile, block: ZoomBlock, change: Partial<Omit<ZoomEdit, 'id'>>): ProjectFile {
  const now: ZoomEdit = {
    id: block.id, startSec: block.startSec, endSec: block.endSec, center: block.center, scale: block.scale,
    ...(block.added ? { added: true } : {}), ...(block.still ? { still: true } : {}), ...(block.disabled ? { disabled: true } : {}),
    ...(block.instant ? { instant: true } : {}), ...(block.glass ? { glass: true } : {}),
    ...(project.zooms.find((z) => z.id === block.id)?.moved ? { moved: true } : {})
  }
  return { ...project, zooms: [...project.zooms.filter((z) => z.id !== block.id), { ...now, ...change }] }
}

/** Remove a zoom: one made by hand disappears, a planned one is switched off. */
export const removeZoom = (project: ProjectFile, block: ZoomBlock): ProjectFile =>
  block.added ? { ...project, zooms: project.zooms.filter((z) => z.id !== block.id) } : editZoom(project, block, { disabled: true })

/**
 * Zooms made while recording come before the planned ones: a planned zoom that
 * begins during one of them waits until it is over, or is switched off when
 * hardly anything would be left of it. Both are ordinary edits.
 *
 * `until`: from then on the user was in charge of the camera, so planned zooms
 * end there and later ones are switched off. The editor can bring them back.
 */
export function yieldToOwnZooms(meta: RecordingMeta, until = Infinity): ProjectFile {
  const gap = zoomGapSec(meta)
  const blocks = zoomBlocks(meta)
  const own = blocks.filter((b) => b.added)
  let { project } = meta
  for (const b of blocks) {
    if (b.added || b.disabled) continue
    if (b.startSec >= until) {
      project = editZoom(project, b, { disabled: true })
      continue
    }
    if (b.endSec > until) {
      project = editZoom(project, b, until - b.startSec < 2 * MIN_ZOOM_SEC ? { disabled: true } : { endSec: until, moved: true })
      continue
    }
    let start = b.startSec
    for (const o of own) if (start > o.startSec - gap && start < o.endSec + gap) start = o.endSec + gap
    if (start === b.startSec) continue
    project = editZoom(project, b, b.endSec - start < 2 * MIN_ZOOM_SEC ? { disabled: true } : { startSec: start, moved: true })
  }
  return project
}

/** The free stretch around `t` in which a zoom could be placed or grow; null inside an existing one. */
export function freeSpan(meta: RecordingMeta, t: number, except?: string): { start: number; end: number } | null {
  const gap = zoomGapSec(meta)
  let start = 0
  let end = Math.max(0, meta.manifest.durationSec - plannerOpts(meta).rampSec) // room for zooming out
  for (const b of zoomBlocks(meta)) {
    if (b.disabled || b.id === except) continue
    if (t >= b.startSec - gap && t <= b.endSec + gap) return null
    if (b.endSec < t) start = Math.max(start, b.endSec + gap)
    else end = Math.min(end, b.startSec - gap)
  }
  return end - start >= MIN_ZOOM_SEC ? { start, end } : null
}

/**
 * The zooms in seconds of the finished video. A pause that was cut out next to
 * an action would leave the camera no time to get there, so a zoom keeps its
 * full run-up and ends early enough to zoom out.
 */
export function finishedZooms(meta: RecordingMeta, timeline: TimelineMap | null): ZoomSegment[] {
  const zooms = effectiveZoomSegments(meta)
  if (!timeline) return zooms
  const opts = plannerOpts(meta)
  const { rampSec } = opts
  const lastEnd = Math.max(0, timeline.durationNew - rampSec)
  const out: ZoomSegment[] = []
  for (const z of zooms) {
    const actionT0 = timeline.toNew(z.actionT0)
    const actionT1 = timeline.toNew(z.actionT1)
    // a zoom may stay long after its action; that part alone is no reason for it
    if (timeline.toNew(Math.min(z.end, z.actionT1 + opts.holdSec)) - timeline.toNew(z.start) < 0.2) continue // its action was cut out
    const start = Math.min(Math.max(0, actionT0 - (z.actionT0 - z.start)), lastEnd)
    const seen = actionT1 + Math.min(MIN_ZOOM_SEC, z.end - z.actionT1)
    out.push({ ...z, start, actionT0, actionT1, end: Math.max(start + 0.05, Math.min(lastEnd, Math.max(seen, timeline.toNew(z.end)))) })
  }
  // zooms that were far apart can be close now
  return stayZoomed(out, opts)
}

/** The way of the pointer, and the windows it works in, in seconds of the finished video. */
export function finishedPointer(events: RecordedEvent[], { kept, durationNew }: TimelineMap): RecordedEvent[] {
  const out: RecordedEvent[] = []
  let i = 0
  let before = 0 // length of the finished video before kept[i]
  for (const e of events) {
    if (!('x' in e) && e.type !== 'window') continue
    while (i < kept.length && e.t > kept[i]!.end) {
      before += lengthOf(kept[i]!)
      i++
    }
    const k = kept[i]
    out.push({ ...e, t: k ? before + Math.max(0, e.t - k.start) / (k.rate ?? 1) : durationNew })
  }
  return out
}

/**
 * Apply project.json edits to the automatic plan and build the effective
 * camera path. Rules:
 * - a zoom edit with `disabled` removes that zoom (camera stays full screen);
 * - an edit with an explicit `scale`/`center` overrides that zoom;
 * - `added` zooms are the user's own, `moved` ones have their own times;
 * - `autoZoom: false` leaves only the `added` ones;
 * - `zoomStrength` multiplies the zoom of every segment WITHOUT an explicit
 *   scale override (per-zoom overrides always win);
 * - the result never shows outside the screen (clamping happens in
 *   buildPathFromSegments via clampCenter) and still ends at full screen.
 *
 * With a timeline the path is in seconds of the finished video: planned on the
 * recording, the camera would jump wherever a pause was cut out.
 *
 * Preview and export both call this, so what you see is what you export.
 */
/** Build the effective camera path reusing already-mapped finished zooms and pointer events. */
export function cameraPathFromFinished(
  meta: RecordingMeta,
  timeline: TimelineMap | null,
  zooms: ZoomSegment[],
  pointer: RecordedEvent[]
): CameraPath {
  const opts = plannerOpts(meta)
  const cameraZooms = zooms.filter((z) => !z.glass)
  if (!timeline) return buildPathFromSegments(cameraZooms, pointer, opts)
  return buildPathFromSegments(cameraZooms, pointer, { ...opts, durationSec: timeline.durationNew })
}

export function effectiveCameraPath(meta: RecordingMeta, timeline: TimelineMap | null = null): CameraPath {
  const zooms = finishedZooms(meta, timeline)
  const pointer = timeline ? finishedPointer(meta.events.events, timeline) : meta.events.events
  return cameraPathFromFinished(meta, timeline, zooms, pointer)
}
