import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { ZoomiesApi } from '../shared/ipc'
import { pictures } from './pictures'

ipcRenderer.on('memory:trim', () => {
  webFrame.clearCache()
})

declare const __APP_VERSION__: string

const call = <T>(channel: string) => (...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>
const on = <T>(channel: string) => (cb: (value: T) => void): void => {
  ipcRenderer.on(channel, (_e, value: T) => cb(value))
}

const api: ZoomiesApi = {
  version: __APP_VERSION__,
  platform: process.platform,
  listSources: call('sources:list'),
  pictures,
  sourcePicture: call('sources:picture'),
  micMeter: {
    start: () => ipcRenderer.invoke('mic:start') as Promise<boolean>,
    stop: () => ipcRenderer.send('mic:stop'),
    onLevel: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, level: number): void => cb(level)
      ipcRenderer.on('mic:level', listener)
      return () => ipcRenderer.off('mic:level', listener)
    }
  },
  recordSoon: () => ipcRenderer.send('record:soon'),
  startRecording: call('record:start'),
  stopRecording: call('record:stop'),
  onRecorder: on('record:event'),

  startStream: call('stream:start'),
  stopStream: call('stream:stop'),
  streamView: call('stream:view'),
  streamStatus: call('stream:status'),
  onStream: on('stream:status'),

  listRecordings: call('recordings:list'),
  listRecoverable: call('recordings:recoverable'),
  recover: call('recordings:recover'),
  rename: call('recordings:rename'),
  trash: call('recordings:trash'),
  openRecordingFolder: call('recordings:folder'),
  savePoster: call('recordings:poster'),
  importVideo: call('recordings:import'),
  onImportProgress: on('recordings:import-progress'),
  stopImport: call('recordings:import-stop'),

  loadRecording: call('recording:load'),
  voice: call('recording:voice'),
  closeRecording: call('recording:close'),
  previewPlaying: (on) => ipcRenderer.send('preview:playing', on),
  onProjectChanged: on('project:changed'),
  askAi: call('project:ask-ai'),
  editorFocus: (focus) => ipcRenderer.send('editor:focus', focus),
  onShowRecording: on('agent:show'),
  onAgentNote: on('agent:note'),
  onSettings: on('settings:changed'),
  hasAssistant: call('assistant:there'),
  assistants: call('assistant:list'),
  askAssistant: call('assistant:ask'),
  stopAssistant: call('assistant:stop'),
  onAssistant: on('assistant:doing'),
  connectClaude: call('agent:connect-claude'),
  connectAgy: call('agent:connect-agy'),
  copyAgentSetup: call('agent:copy-setup'),
  saveProject: call('project:save'),
  findWaits: call('project:waits'),
  makeShort: call('project:short'),
  makeVersion: call('project:version'),
  savePicture: call('project:picture'),
  pickBackground: call('project:background'),
  pickOverlay: call('project:overlay'),
  saveStyle: call('styles:save'),
  styleFor: call('styles:for'),
  removeStyle: call('styles:remove'),
  setUsualStyle: call('styles:usual'),
  transcribeCaptions: call('captions:transcribe'),
  onCaptionProgress: on('captions:progress'),

  exportVideo: call('export:start'),
  prepareExport: call('export:prepare'),
  cancelExport: call('export:cancel'),
  revealInFolder: call('export:reveal'),
  playFile: call('export:play'),
  copyText: call('text:copy'),
  openLink: call('link:open'),
  saveNarration: call('recording:narration'),
  planTake: call('plans:take'),
  setPlanTake: call('plans:setTake'),
  plans: call('plans:get'),
  changePlans: call('plans:change'),
  onPlans: on('plans:changed'),
  topics: call('topics:get'),
  saveTopics: call('topics:save'),
  onTopics: on('topics:changed'),
  dragFile: (path) => ipcRenderer.send('export:drag', path),
  onExportProgress: on('export:progress'),

  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  pickExportsFolder: call('settings:exports-folder'),

  getUpdateStatus: call('update:status'),
  checkForUpdates: call('update:check'),
  installUpdate: call('update:install'),
  onUpdateStatus: on('update:status')
}

contextBridge.exposeInMainWorld('zoomies', api)
