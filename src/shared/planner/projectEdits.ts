import type { RecordingMeta } from '../recording/io'
import type { ProjectFile } from '../recording/types'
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

/**
 * The automatic zoom segments after project.json edits (disabled removed,
 * scale/center overrides applied, zoomStrength on non-overridden zooms,
 * clamped). Shared by the camera path builder and the webcam bubble planner,
 * so the bubble reacts to the zooms the viewer actually sees.
 */
export function effectiveZoomSegments(meta: RecordingMeta): ZoomSegment[] {
  const opts = plannerOpts(meta)
  const project: ProjectFile = meta.project
  const actions = collectClickActions(meta.events.events, opts)
  const planned = planZoomSegments(actions, opts, meta.events.events)
  const edits = new Map((project.zooms ?? []).map((z) => [z.id, z]))
  const strength = typeof project.zoomStrength === 'number' ? project.zoomStrength : 1

  const segments: ZoomSegment[] = []
  planned.forEach((s, i) => {
    const edit = edits.get(`auto-${i}`)
    if (edit?.disabled) return
    let zoom = s.zoom
    let x = s.x
    let y = s.y
    if (edit) {
      if (typeof edit.scale === 'number' && Number.isFinite(edit.scale)) zoom = edit.scale
      if (edit.center && Number.isFinite(edit.center.x) && Number.isFinite(edit.center.y)) {
        x = edit.center.x
        y = edit.center.y
      }
    } else {
      zoom = s.zoom * strength
    }
    segments.push({ ...s, x, y, zoom: clampZoom(zoom) })
  })
  return segments
}

/**
 * Apply project.json edits to the automatic plan and build the effective
 * camera path. Rules:
 * - a zoom edit with `disabled` removes that zoom (camera stays full screen);
 * - an edit with an explicit `scale`/`center` overrides that zoom;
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
