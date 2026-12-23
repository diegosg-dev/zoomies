export type UiPhase = 'pick' | 'countdown' | 'recording' | 'stopping' | 'error'

export interface RecordUiState {
  phase: UiPhase
  countdown: number
  mic: boolean
  systemAudio: boolean
  webcam: boolean
  /** chosen devices; null = system default */
  micId: string | null
  webcamId: string | null
  sourceId: string | null
  activeDir: string | null
  lastSavedDir: string | null
  error: string | null
}

export const initialUiState = (): RecordUiState => ({
  phase: 'pick',
  countdown: 3,
  mic: true,
  systemAudio: true,
  webcam: false,
  micId: null,
  webcamId: null,
  sourceId: null,
  activeDir: null,
  lastSavedDir: null,
  error: null
})

export type UiAction =
  | { type: 'selectSource'; id: string }
  | { type: 'toggle'; field: 'mic' | 'systemAudio' | 'webcam' }
  | { type: 'device'; field: 'mic' | 'webcam'; id: string | null }
  | { type: 'begin'; from?: number }
  | { type: 'tick' }
  | { type: 'started'; dir: string }
  | { type: 'stopRequested' }
  | { type: 'stopped'; dir: string }
  | { type: 'fail'; message: string }
  | { type: 'reset' }

/** Pure UI state machine for the record screen; the DOM layer only dispatches and renders. */
export function reduceUi(state: RecordUiState, action: UiAction): RecordUiState {
  switch (action.type) {
    case 'selectSource':
      return state.phase === 'pick' ? { ...state, sourceId: action.id } : state
    case 'toggle':
      return state.phase === 'pick' ? { ...state, [action.field]: !state[action.field] } : state
    case 'device':
      return { ...state, [action.field === 'mic' ? 'micId' : 'webcamId']: action.id }
    case 'begin':
      if (state.phase !== 'pick' || !state.sourceId) return state
      return action.from === 0
        ? { ...state, phase: 'recording', countdown: 0, error: null }
        : { ...state, phase: 'countdown', countdown: action.from ?? 3, error: null }
    case 'tick':
      if (state.phase !== 'countdown') return state
      return state.countdown > 1
        ? { ...state, countdown: state.countdown - 1 }
        : { ...state, phase: 'recording', countdown: 0 }
    case 'started':
      return state.phase === 'recording' ? { ...state, activeDir: action.dir } : state
    case 'stopRequested':
      return state.phase === 'recording' ? { ...state, phase: 'stopping' } : state
    case 'stopped':
      if (state.phase !== 'stopping' && state.phase !== 'recording') return state
      return {
        ...initialUiState(),
        sourceId: state.sourceId,
        mic: state.mic,
        systemAudio: state.systemAudio,
        webcam: state.webcam,
        micId: state.micId,
        webcamId: state.webcamId,
        lastSavedDir: action.dir
      }
    case 'fail':
      return { ...state, phase: 'error', error: action.message }
    case 'reset':
      return {
        ...initialUiState(),
        sourceId: state.sourceId,
        mic: state.mic,
        systemAudio: state.systemAudio,
        webcam: state.webcam,
        micId: state.micId,
        webcamId: state.webcamId,
        lastSavedDir: state.lastSavedDir
      }
  }
}
