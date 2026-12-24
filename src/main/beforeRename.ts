import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Zoomies used to be called PunchIn. Whoever recorded with it keeps the same
 * data folder, so no recording, setting or speech model has to move. Null when
 * there is nothing of that time.
 */
export function dataFolderBeforeRename(appData: string): string | null {
  const old = join(appData, 'punchin')
  return existsSync(join(old, 'recordings')) ? old : null
}

/** Videos went to `Videos\PunchIn`, and that was saved with the settings. A folder with videos in it stays in use. */
export function exportsFolderNow(saved: string, videos: string): string {
  return saved === join(videos, 'PunchIn') && !existsSync(saved) ? join(videos, 'Zoomies') : saved
}
