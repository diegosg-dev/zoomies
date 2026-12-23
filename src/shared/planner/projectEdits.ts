import type { RecordingMeta } from '../recording/io'
import type { ProjectFile, ZoomEdit } from '../recording/types'
import {
  buildPathFromSegments,
  collectClickActions,
  defaultPlannerOptions,
  planZoomSegments,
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

const plannerOpts = (meta: RecordingMeta) =>
  defaultPlannerOptions(
    { width: meta.manifest.screen.width, height: meta.manifest.screen.height },
    meta.manifest.durationSec
  )

/**
 * The automatic zoom segments of a recording, with stable ids (`auto-0`,
 * `auto-1`, ...). The plan is deterministic from events.json, which never
 * changes, so ids stay valid across sessions.
 */
export function autoZoomSegments(meta: RecordingMeta): AutoZoom[] {
  const opts = plannerOpts(meta)
  const actions = collectClickActions(meta.events.events, opts)
  const segments = planZoomSegments(actions, opts, meta.events.events)
  return segments.map((s, i) => ({
    id: `auto-${i}`,
    startSec: s.start,
    endSec: s.end,
    center: { x: s.x, y: s.y },
    scale: s.zoom,
    clicks: s.clicks
  }))
}

const clampZoom = (z: number): number => Math.min(8, Math.max(1, z))

/** Shortest zoom that can be made by hand, and the pause the camera needs between two. */
export const MIN_ZOOM_SEC = 0.5
export const zoomGapSec = (meta: RecordingMeta): number => plannerOpts(meta).rampSec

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
    let segment: ZoomSegment = { ...s, x: center.x, y: center.y, zoom: scale, ...(edit?.still ? { still: true } : {}) }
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
        added: edit?.added === true, disabled: edit?.disabled === true, still: edit?.still === true
      }
    })
  }
  const actions = collectClickActions(meta.events.events, opts)
  planZoomSegments(actions, opts, meta.events.events).forEach((s, i) => add(`auto-${i}`, s, edits.get(`auto-${i}`)))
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
      // the camera has to get back first; the later zoom keeps its place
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
    ...(project.zooms.find((z) => z.id === block.id)?.moved ? { moved: true } : {})
  }
  return { ...project, zooms: [...project.zooms.filter((z) => z.id !== block.id), { ...now, ...change }] }
}

/** Remove a zoom: one made by hand disappears, a planned one is switched off. */
export const removeZoom = (project: ProjectFile, block: ZoomBlock): ProjectFile =>
  block.added ? { ...project, zooms: project.zooms.filter((z) => z.id !== block.id) } : editZoom(project, block, { disabled: true })

/** The free stretch around `t` in which a zoom could be placed or grow; null inside an existing one. */
export function freeSpan(meta: RecordingMeta, t: number, except?: string): { start: number; end: number } | null {
  const gap = zoomGapSec(meta)
  let start = 0
  let end = Math.max(0, meta.manifest.durationSec - gap)
  for (const b of zoomBlocks(meta)) {
    if (b.disabled || b.id === except) continue
    if (t >= b.startSec - gap && t <= b.endSec + gap) return null
    if (b.endSec < t) start = Math.max(start, b.endSec + gap)
    else end = Math.min(end, b.startSec - gap)
  }
  return end - start >= MIN_ZOOM_SEC ? { start, end } : null
}

/**
 * Apply project.json edits to the automatic plan and build the effective
 * camera path. Rules:
 * - a zoom edit with `disabled` removes that zoom (camera stays full screen);
 * - an edit with an explicit `scale`/`center` overrides that zoom;
 * - `added` zooms are the user's own, `moved` ones have their own times;
 * - `zoomStrength` multiplies the zoom of every segment WITHOUT an explicit
 *   scale override (per-zoom overrides always win);
 * - the result never shows outside the screen (clamping happens in
 *   buildPathFromSegments via clampCenter) and still ends at full screen.
 *
 * Preview and export both call this, so what you see is what you export.
 */
export function effectiveCameraPath(meta: RecordingMeta): CameraPath {
  const opts = plannerOpts(meta)
  return buildPathFromSegments(effectiveZoomSegments(meta), meta.events.events, opts)
}
