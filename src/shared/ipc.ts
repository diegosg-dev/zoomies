import type { CaptureSettings, CaptureSource } from './capture/capture'
import type { RecordingManifest } from './recording/types'

export interface RecordingInfo {
  dir: string
  manifest: RecordingManifest
}

/** Typed API exposed by the preload bridge and consumed by the renderer. */
export interface PunchinApi {
  version: string
  listSources(): Promise<CaptureSource[]>
  startRecording(settings: Omit<CaptureSettings, 'outDir'>): Promise<string>
  stopRecording(): Promise<RecordingInfo>
  listRecordings(): Promise<RecordingInfo[]>
  listRecoverable(): Promise<RecordingInfo[]>
  markComplete(dir: string): Promise<void>
  onStopShortcut(cb: () => void): void
}
