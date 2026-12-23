import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('punchin', {
  version: '0.1.0'
})
