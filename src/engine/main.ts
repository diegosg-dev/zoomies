import type { EngineBridge, EngineMethods, RenderRequest, TrackRequest } from '../shared/engineApi'
import { cancelRender, render } from './render'
import { startTracks, stopTracks } from './tracks'

declare global {
  interface Window {
    engine: EngineBridge
  }
}

const methods: EngineMethods = {
  startTracks: (req) => startTracks(window.engine, req),
  stopTracks,
  render: (req) => render(window.engine, req),
  cancelRender
}

window.engine.onCall((method, arg) => methods[method](arg as TrackRequest & RenderRequest))
