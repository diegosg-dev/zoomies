import { contextBridge, ipcRenderer } from 'electron'
import type { HudState, LiveState, LiveViewApi, OverlayApi } from '../shared/ipc'
import type { LiveInput } from '../shared/planner/liveCamera'

const api: OverlayApi = {
  onHud: (cb) => void ipcRenderer.on('hud:state', (_e, s: HudState) => cb(s)),
  onLevel: (cb) => void ipcRenderer.on('hud:level', (_e, v: number) => cb(v)),
  onCount: (cb) => void ipcRenderer.on('countdown:count', (_e, n: number) => cb(n)),
  act: (action) => ipcRenderer.send('hud:act', action),
  hover: (inside) => ipcRenderer.send('hud:hover', inside)
}

const liveView: LiveViewApi = {
  onState: (cb) => void ipcRenderer.on('live:state', (_e, s: LiveState) => cb(s)),
  onInput: (cb) => void ipcRenderer.on('live:input', (_e, i: LiveInput) => cb(i)),
  hold: (zoom) => ipcRenderer.send('live:hold', zoom),
  setAutoZoom: (on) => ipcRenderer.send('live:auto', on),
  hover: (inside) => ipcRenderer.send('live:hover', inside),
  close: () => ipcRenderer.send('live:close')
}

contextBridge.exposeInMainWorld('overlay', api)
contextBridge.exposeInMainWorld('liveView', liveView)
