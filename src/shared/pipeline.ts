import { buildCameraPath, defaultPlannerOptions } from './planner/zoomPlanner'
import type { CameraPath } from './planner/zoomPlanner'
import type { RecordingMeta } from './recording/io'

/** Events in, camera path out — the single source of truth for preview and export. */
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
