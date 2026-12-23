import { buildCameraPath, defaultPlannerOptions } from './planner/zoomPlanner'
import type { CameraPath } from './planner/zoomPlanner'
import type { RecordingMeta } from './recording/io'

/** Events in, camera path out — the automatic plan, before project edits. */
export function planRecording(meta: RecordingMeta): CameraPath {
  const { manifest, events } = meta
  return buildCameraPath(
    events.events,
    defaultPlannerOptions(
      { width: manifest.screen.width, height: manifest.screen.height },
      manifest.durationSec
    )
  )
}

/**
 * The camera path preview and export BOTH use: the automatic plan with
 * project.json edits applied (disabled zooms, per-zoom scale/center,
 * zoom strength). Single source of truth so what you see is what you export.
 */
export { effectiveCameraPath } from './planner/projectEdits'
