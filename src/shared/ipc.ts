import type { CaptureSettings, CaptureSource } from './capture/capture'
import type { CutRange } from './audio/silence'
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
  /** silences an export would cut, whether or not cutting is switched on */
  cuts: CutRange[]
  /** size of the speech model that captions would download first; 0 = nothing to download */
  captionsDownloadBytes: number
}

export interface CaptionProgress {
  step: 'download' | 'listen'
  fraction: number
}

/** Typed API exposed by the preload bridge and consumed by the renderer. */
export interface PunchinApi {
  version: string
  listSources(): Promise<CaptureSource[]>
  startRecording(settings: Omit<CaptureSettings, 'outDir'>): Promise<string>
  /** `viaButton`: the user came back to the app to stop, which is cut off the end */
  stopRecording(viaButton: boolean): Promise<RecordingInfo>
  listRecordings(): Promise<RecordingInfo[]>
  listRecoverable(): Promise<RecordingInfo[]>
  /** rebuild a recording that was interrupted by a crash */
  recover(dir: string): Promise<void>
  loadRecording(dir: string): Promise<RecordingLoad>
  saveProject(dir: string, project: ProjectFile): Promise<ProjectFile>
  /** transcribe the recording's audio into captions (local engine only) */
  transcribeCaptions(dir: string): Promise<ProjectFile>
  exportVideo(dir: string): Promise<{ outPath: string; srtPath: string | null }>
  cancelExport(): Promise<void>
  revealInFolder(path: string): Promise<void>
  /** the stop shortcut was pressed, or the recorded window was closed */
  onStopRequested(cb: () => void): void
  onCaptionProgress(cb: (p: CaptionProgress) => void): void
  onExportProgress(cb: (p: ExportProgress) => void): void
}
