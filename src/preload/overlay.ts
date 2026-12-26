import { contextBridge, ipcRenderer } from 'electron'
import type { AimApi, HudState, LiveState, LiveViewApi, OverlayApi } from '../shared/ipc'
import { pictures } from './pictures'
import type { CameraState } from '../shared/planner/zoomPlanner'
import type { LiveInput } from '../shared/planner/liveCamera'

const api: OverlayApi = {
  onHud: (cb) => void ipcRenderer.on('hud:state', (_e, s: HudState) => cb(s)),
  onLevel: (cb) => void ipcRenderer.on('hud:level', (_e, v: number) => cb(v)),
  onCount: (cb) => void ipcRenderer.on('countdown:count', (_e, n: number) => cb(n)),
  act: (action) => ipcRenderer.send('hud:act', action),
  hover: (inside) => ipcRenderer.send('hud:hover', inside),
  room: (height) => ipcRenderer.send('hud:room', height),
  link: (url) => ipcRenderer.send('hud:link', url)
}

const liveView: LiveViewApi = {
  pictures,
  onState: (cb) => void ipcRenderer.on('live:state', (_e, s: LiveState) => cb(s)),
  onInput: (cb) => void ipcRenderer.on('live:input', (_e, i: LiveInput) => cb(i)),
  hold: (zoom) => ipcRenderer.send('live:hold', zoom),
  zoomBy: (steps, x, y) => ipcRenderer.send('live:by', { steps, x, y }),
  level: (zoom) => ipcRenderer.send('live:level', zoom),
  follow: (on) => ipcRenderer.send('live:follow', on),
  setSpeed: (speed) => ipcRenderer.send('live:speed', speed),
  setAutoZoom: (on) => ipcRenderer.send('live:auto', on),
  hover: (inside) => ipcRenderer.send('live:hover', inside),
  close: () => ipcRenderer.send('live:close')
}

const aim: AimApi = {
  onState: liveView.onState,
  onInput: liveView.onInput,
  onShown: (cb) => void ipcRenderer.on('aim:shown', (_e, at: CameraState | null) => cb(at)),
  act: (action) => ipcRenderer.send('aim:act', action)
}

contextBridge.exposeInMainWorld('aim', aim)
contextBridge.exposeInMainWorld('overlay', api)
contextBridge.exposeInMainWorld('liveView', liveView)
