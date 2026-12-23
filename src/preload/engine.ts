import { contextBridge, ipcRenderer } from 'electron'
import type { EngineBridge, EngineMethods } from '../shared/engineApi'

const bridge: EngineBridge = {
  onCall(handler) {
    ipcRenderer.on('engine:call', (_e, id: number, method: keyof EngineMethods, arg: unknown) => {
      handler(method, arg).then(
        (value) => ipcRenderer.send('engine:result', id, { value }),
        (err: unknown) => ipcRenderer.send('engine:result', id, { error: err instanceof Error ? err.message : String(err) })
      )
    })
    ipcRenderer.send('engine:ready')
  },
  write: (sink, data) => ipcRenderer.invoke('engine:write', sink, data) as Promise<void>,
  progress: (done, total) => ipcRenderer.send('engine:progress', done, total)
}

contextBridge.exposeInMainWorld('engine', bridge)
