import { ipcRenderer } from 'electron'
import type { LivePicture, PicturesApi } from '../shared/ipc'

let take: ((p: LivePicture) => void) | null = null
ipcRenderer.on('pictures:next', (_e, p: LivePicture) => {
  ipcRenderer.send('pictures:seen')
  take?.(p)
})

export const pictures: PicturesApi = {
  watch: (id, cb) => {
    take = cb
    ipcRenderer.send('pictures:watch', id)
  },
  stop: () => {
    take = null
    ipcRenderer.send('pictures:stop')
  }
}
