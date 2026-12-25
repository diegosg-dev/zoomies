/** Only the parts of the app's `ipc.ts` that the copied files ask for. */
import type { HeldZoom } from './planner/liveCamera'

export type ZoomKey = 'toggle' | 'closer' | 'wider' | 'stay'

/** What the user does while Ctrl and Alt are held; places as parts (0..1) of the filmed area. */
export type AimAction =
  | { kind: 'click'; x: number; y: number }
  | { kind: 'wheel'; steps: number; x: number; y: number }
  /** drawn with the mouse; null = the whole picture */
  | { kind: 'area'; zoom: HeldZoom | null }
