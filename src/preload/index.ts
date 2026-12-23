import { contextBridge, ipcRenderer } from 'electron'
import type { CaptureSettings, CaptureSource } from '../shared/capture/capture'
import type { CaptionProgress, ExportProgress, PunchinApi, RecordingInfo, RecordingLoad } from '../shared/ipc'
import type { ProjectFile } from '../shared/recording/types'

declare const __APP_VERSION__: string

const api: PunchinApi = {
  version: __APP_VERSION__,
  listSources: () => ipcRenderer.invoke('sources:list') as Promise<CaptureSource[]>,
  startRecording: (settings: Omit<CaptureSettings, 'outDir'>) =>
    ipcRenderer.invoke('record:start', settings) as Promise<string>,
  stopRecording: (viaButton: boolean) => ipcRenderer.invoke('record:stop', viaButton) as Promise<RecordingInfo>,
  listRecordings: () => ipcRenderer.invoke('recordings:list') as Promise<RecordingInfo[]>,
  listRecoverable: () => ipcRenderer.invoke('recordings:recoverable') as Promise<RecordingInfo[]>,
  recover: (dir: string) => ipcRenderer.invoke('recordings:recover', dir) as Promise<void>,
  loadRecording: (dir: string) => ipcRenderer.invoke('recording:load', dir) as Promise<RecordingLoad>,
  saveProject: (dir: string, project: ProjectFile) =>
    ipcRenderer.invoke('project:save', dir, project) as Promise<ProjectFile>,
  transcribeCaptions: (dir: string) => ipcRenderer.invoke('captions:transcribe', dir) as Promise<ProjectFile>,
  exportVideo: (dir: string) =>
    ipcRenderer.invoke('export:start', dir) as Promise<{ outPath: string; srtPath: string | null }>,
  cancelExport: () => ipcRenderer.invoke('export:cancel') as Promise<void>,
  revealInFolder: (path: string) => ipcRenderer.invoke('export:reveal', path) as Promise<void>,
  onStopRequested: (cb: () => void) => {
    ipcRenderer.on('record:stop-requested', () => cb())
  },
  onCaptionProgress: (cb: (p: CaptionProgress) => void) => {
    ipcRenderer.on('captions:progress', (_e, p: CaptionProgress) => cb(p))
  },
  onExportProgress: (cb: (p: ExportProgress) => void) => {
    ipcRenderer.on('export:progress', (_e, p: ExportProgress) => cb(p))
  }
}

contextBridge.exposeInMainWorld('punchin', api)
