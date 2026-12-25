import type { EncoderFormat, EngineBridge, EngineMethods, RenderRequest, StillsRequest, TrackRequest } from '../shared/engineApi'
import { prepareEncoders } from './encoders'
import { cancelRender, render } from './render'
import { stills } from './stills'
import { startTracks, stopTracks } from './tracks'

declare global {
  interface Window {
    engine: EngineBridge
  }
}

const methods: EngineMethods = {
  startTracks: (req) => startTracks(window.engine, req),
  stopTracks,
  prepare: prepareEncoders,
  render: (req) => render(window.engine, req),
  cancelRender,
  stills
}

window.engine.onCall((method, arg) => methods[method](arg as TrackRequest & RenderRequest & EncoderFormat & StillsRequest))
