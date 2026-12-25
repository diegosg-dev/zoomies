/** Only the part of the app's `viewPlanner.ts` that the copied files ask for. */
import type { ViewRange } from '../recording/types'

export interface ViewStretch extends ViewRange {
  /** chosen by the user */
  own: boolean
}
