import { contextBridge, ipcRenderer } from 'electron'
import type { StreamMessage, StreamWindowApi } from '../shared/ipc'

const api: StreamWindowApi = {
  onMessage: (cb) => void ipcRenderer.on('stream:message', (_e, m: StreamMessage) => cb(m)),
  ready: () => ipcRenderer.send('stream:ready'),
  closed: () => ipcRenderer.send('stream:closed'),
  fps: (value) => ipcRenderer.send('stream:fps', value),
  noCamera: () => ipcRenderer.send('stream:no-camera'),
  failed: (message) => ipcRenderer.send('stream:failed', message)
}

contextBridge.exposeInMainWorld('stream', api)
