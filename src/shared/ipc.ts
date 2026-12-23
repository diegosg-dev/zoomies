import type { CaptureSettings, CaptureSource } from './capture/capture'
import type { RecordingMeta } from './recording/io'
import type { ProjectFile, RecordingManifest } from './recording/types'

export interface RecordingInfo {
  dir: string
  manifest: RecordingManifest
}

export interface ExportProgress {
  dir: string
  done: number
  total: number
}

/** Playable media URLs (punchin-media:// scheme) for a recording's files. */
export interface RecordingMedia {
  video: string
  micAudio: string | null
  systemAudio: string | null
  webcam: string | null
}

/** Everything the review screen needs: metadata plus playable media URLs. */
export interface RecordingLoad {
  meta: RecordingMeta
  media: RecordingMedia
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
  loadRecording(dir: string): Promise<RecordingLoad>
  saveProject(dir: string, project: ProjectFile): Promise<ProjectFile>
  /** transcribe the recording's audio into captions (local engine only) */
  transcribeCaptions(dir: string): Promise<ProjectFile>
  exportVideo(dir: string): Promise<{ outPath: string; srtPath: string | null }>
  revealInFolder(path: string): Promise<void>
  onStopShortcut(cb: () => void): void
  onExportProgress(cb: (p: ExportProgress) => void): void
}
