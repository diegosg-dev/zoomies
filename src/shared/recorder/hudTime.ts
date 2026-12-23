import type { HudState } from '../ipc'

/** Length of the video so far, in seconds; it stands still during a pause. */
export const recordedSec = (s: HudState, nowMs: number): number =>
  Math.max(0, ((s.pausedSinceMs ?? nowMs) - s.startedAtMs - s.pausedMs) / 1000)
