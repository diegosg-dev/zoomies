import { contextBridge, ipcRenderer } from 'electron'
import type { HudState, OverlayApi } from '../shared/ipc'

const api: OverlayApi = {
  onHud: (cb) => void ipcRenderer.on('hud:state', (_e, s: HudState) => cb(s)),
  onLevel: (cb) => void ipcRenderer.on('hud:level', (_e, v: number) => cb(v)),
  onCount: (cb) => void ipcRenderer.on('countdown:count', (_e, n: number) => cb(n)),
  act: (action) => ipcRenderer.send('hud:act', action),
  hover: (inside) => ipcRenderer.send('hud:hover', inside)
}

contextBridge.exposeInMainWorld('overlay', api)
