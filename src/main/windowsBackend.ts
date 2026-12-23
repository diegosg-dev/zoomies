import type { CaptureBackend, CaptureSource, Recorder } from '../shared/capture/capture'
import type { RecordingMeta } from '../shared/recording/io'

/**
 * Real Windows capture (screen/window picker via desktopCapturer, mic, system
 * loopback audio, webcam, and global mouse/keyboard events for events.json)
 * is NOT implemented yet. This stub fails loudly instead of silently producing
 * fake recordings. See TRY-ON-WINDOWS.md for what to implement and try.
 */
export function createWindowsBackend(): CaptureBackend {
  const notImplemented = (): never => {
    throw new Error('Windows capture backend is not implemented yet. See TRY-ON-WINDOWS.md.')
  }
  return {
    async listSources(): Promise<CaptureSource[]> {
      return []
    },
    createRecorder(): Recorder {
      return {
        async start(): Promise<void> {
          notImplemented()
        },
        async stop(): Promise<RecordingMeta> {
          return notImplemented()
        }
      }
    }
  }
}
