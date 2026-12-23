import { contextBridge, ipcRenderer } from 'electron'
import type { CaptureSettings, CaptureSource } from '../shared/capture/capture'
import type { ExportProgress, PunchinApi, RecordingInfo } from '../shared/ipc'

const api: PunchinApi = {
  version: '0.1.0',
  listSources: () => ipcRenderer.invoke('sources:list') as Promise<CaptureSource[]>,
  startRecording: (settings: Omit<CaptureSettings, 'outDir'>) =>
    ipcRenderer.invoke('record:start', settings) as Promise<string>,
  stopRecording: () => ipcRenderer.invoke('record:stop') as Promise<RecordingInfo>,
  listRecordings: () => ipcRenderer.invoke('recordings:list') as Promise<RecordingInfo[]>,
  listRecoverable: () => ipcRenderer.invoke('recordings:recoverable') as Promise<RecordingInfo[]>,
  markComplete: (dir: string) => ipcRenderer.invoke('recordings:markComplete', dir) as Promise<void>,
  exportVideo: (dir: string) => ipcRenderer.invoke('export:start', dir) as Promise<{ outPath: string }>,
  revealInFolder: (path: string) => ipcRenderer.invoke('export:reveal', path) as Promise<void>,
  onStopShortcut: (cb: () => void) => {
    ipcRenderer.on('record:stop-shortcut', () => cb())
  },
  onExportProgress: (cb: (p: ExportProgress) => void) => {
    ipcRenderer.on('export:progress', (_e, p: ExportProgress) => cb(p))
  }
}

contextBridge.exposeInMainWorld('punchin', api)
