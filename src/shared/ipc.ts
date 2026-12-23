import type { CaptureSettings, CaptureSource } from './capture/capture'
import type { RecordingManifest } from './recording/types'

export interface RecordingInfo {
  dir: string
  manifest: RecordingManifest
}

export interface ExportProgress {
  dir: string
  done: number
  total: number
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
  exportVideo(dir: string): Promise<{ outPath: string }>
  revealInFolder(path: string): Promise<void>
  onStopShortcut(cb: () => void): void
  onExportProgress(cb: (p: ExportProgress) => void): void
}
