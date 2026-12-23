import { contextBridge, ipcRenderer } from 'electron'
import type { CaptureSettings, CaptureSource } from '../shared/capture/capture'
import type { ExportProgress, PunchinApi, RecordingInfo, RecordingLoad } from '../shared/ipc'
import type { ProjectFile } from '../shared/recording/types'

const api: PunchinApi = {
  version: '0.1.0',
  listSources: () => ipcRenderer.invoke('sources:list') as Promise<CaptureSource[]>,
  startRecording: (settings: Omit<CaptureSettings, 'outDir'>) =>
    ipcRenderer.invoke('record:start', settings) as Promise<string>,
  stopRecording: () => ipcRenderer.invoke('record:stop') as Promise<RecordingInfo>,
  listRecordings: () => ipcRenderer.invoke('recordings:list') as Promise<RecordingInfo[]>,
  listRecoverable: () => ipcRenderer.invoke('recordings:recoverable') as Promise<RecordingInfo[]>,
  markComplete: (dir: string) => ipcRenderer.invoke('recordings:markComplete', dir) as Promise<void>,
  loadRecording: (dir: string) => ipcRenderer.invoke('recording:load', dir) as Promise<RecordingLoad>,
  saveProject: (dir: string, project: ProjectFile) =>
    ipcRenderer.invoke('project:save', dir, project) as Promise<ProjectFile>,
  transcribeCaptions: (dir: string) => ipcRenderer.invoke('captions:transcribe', dir) as Promise<ProjectFile>,
  exportVideo: (dir: string) =>
    ipcRenderer.invoke('export:start', dir) as Promise<{ outPath: string; srtPath: string | null }>,
  revealInFolder: (path: string) => ipcRenderer.invoke('export:reveal', path) as Promise<void>,
  onStopShortcut: (cb: () => void) => {
    ipcRenderer.on('record:stop-shortcut', () => cb())
  },
  onExportProgress: (cb: (p: ExportProgress) => void) => {
    ipcRenderer.on('export:progress', (_e, p: ExportProgress) => cb(p))
  }
}

contextBridge.exposeInMainWorld('punchin', api)
