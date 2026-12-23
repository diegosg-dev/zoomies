import type { CaptureBackend, CaptureSource, Recorder } from '../shared/capture/capture'
import { createFakeRecorder } from '../shared/capture/capture'

/**
 * Windows backend status: REAL screen capture is NOT implemented yet
 * (see TRY-ON-WINDOWS.md). Until it lands, Windows builds run in clearly
 * labeled DEMO mode: sources marked "DEMO — generated, not your actual screen"
 * produce generated recordings so the full record -> export flow can be tried.
 * Demo sources use demo:* ids so the UI shows a demo-mode banner.
 *
 * When real capture is implemented (desktopCapturer + getDisplayMedia + input
 * hooks), replace listSources/createRecorder here and remove the demo sources.
 */
export function createWindowsBackend(): CaptureBackend {
  const demoSources: CaptureSource[] = [
    { id: 'demo:screen', kind: 'screen', name: 'DEMO — generated screen (not your actual screen)' },
    {
      id: 'demo:window',
      kind: 'window',
      name: 'DEMO — generated window (not your actual screen)',
      rect: { x: 0, y: 0, w: 1280, h: 720 }
    }
  ]
  return {
    async listSources(): Promise<CaptureSource[]> {
      return demoSources
    },
    createRecorder(): Recorder {
      return createFakeRecorder()
    }
  }
}
