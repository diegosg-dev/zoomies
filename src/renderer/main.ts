import type { CaptureSource } from '../shared/capture/capture'
import type { PunchinApi, RecordingInfo } from '../shared/ipc'
import { initialUiState, reduceUi, type RecordUiState, type UiAction } from '../shared/recorder/uiState'

declare global {
  interface Window {
    punchin?: PunchinApi
  }
}

const api = window.punchin
const root = document.querySelector<HTMLElement>('#app')!

let state: RecordUiState = initialUiState()
let sources: CaptureSource[] = []
let recordings: RecordingInfo[] = []
let recoverable: RecordingInfo[] = []
let captureStarted = false
let stopInFlight = false
let startedAt = 0
let countdownTimer: number | null = null
let elapsedTimer: number | null = null

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const dispatch = (action: UiAction): void => {
  state = reduceUi(state, action)
  render()
}

const refreshLists = async (): Promise<void> => {
  if (!api) return
  recordings = await api.listRecordings()
  recoverable = await api.listRecoverable()
  render()
}

const selectedSource = (): CaptureSource | undefined => sources.find((s) => s.id === state.sourceId)

const startCapture = async (): Promise<void> => {
  if (!api || captureStarted) return
  const source = selectedSource()
  if (!source) return
  captureStarted = true
  startedAt = Date.now()
  try {
    const dir = await api.startRecording({
      source,
      mic: state.mic,
      systemAudio: state.systemAudio,
      webcam: state.webcam
    })
    dispatch({ type: 'started', dir })
  } catch (err) {
    captureStarted = false
    dispatch({ type: 'fail', message: err instanceof Error ? err.message : String(err) })
  }
}

const stopCapture = async (): Promise<void> => {
  if (!api || stopInFlight) return
  stopInFlight = true
  dispatch({ type: 'stopRequested' })
  try {
    const info = await api.stopRecording()
    dispatch({ type: 'stopped', dir: info.dir })
    await refreshLists()
  } catch (err) {
    dispatch({ type: 'fail', message: err instanceof Error ? err.message : String(err) })
  } finally {
    stopInFlight = false
    captureStarted = false
  }
}

const syncTimers = (): void => {
  if (state.phase === 'countdown' && countdownTimer === null) {
    countdownTimer = window.setInterval(() => dispatch({ type: 'tick' }), 1000)
  } else if (state.phase !== 'countdown' && countdownTimer !== null) {
    window.clearInterval(countdownTimer)
    countdownTimer = null
  }
  if ((state.phase === 'recording' || state.phase === 'stopping') && elapsedTimer === null) {
    elapsedTimer = window.setInterval(() => {
      const el = document.querySelector('#elapsed')
      if (el) el.textContent = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
    }, 200)
  } else if (state.phase !== 'recording' && state.phase !== 'stopping' && elapsedTimer !== null) {
    window.clearInterval(elapsedTimer)
    elapsedTimer = null
  }
  if (state.phase === 'recording' && !captureStarted) void startCapture()
}

const recordingList = (items: RecordingInfo[], empty: string): string =>
  items.length === 0
    ? `<p class="muted">${empty}</p>`
    : `<ul>${items
        .map(
          (r) => `<li><div><div>${esc(r.dir.split(/[\\/]/).pop() ?? r.dir)}</div>
            <div class="mono">${esc(r.dir)}</div>
            <div class="muted">${esc(r.manifest.createdAt)} · ${r.manifest.durationSec}s · ${r.manifest.screen.width}x${r.manifest.screen.height}</div></div></li>`
        )
        .join('')}</ul>`

const template = (): string => {
  const phase = state.phase
  let body = ''
  if (phase === 'error') {
    body = `<div class="banner error">${esc(state.error ?? 'unknown error')}</div>
      <button class="secondary" data-action="reset">Back</button>`
  } else if (phase === 'pick') {
    body = `<div class="card">
      <label class="row">Source
        <select id="source">
          <option value="">Choose a screen or window…</option>
          ${sources.map((s) => `<option value="${esc(s.id)}" ${s.id === state.sourceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
      </label>
      <label class="row"><input type="checkbox" data-toggle="mic" ${state.mic ? 'checked' : ''}/> Microphone</label>
      <label class="row"><input type="checkbox" data-toggle="systemAudio" ${state.systemAudio ? 'checked' : ''}/> System audio</label>
      <label class="row"><input type="checkbox" data-toggle="webcam" ${state.webcam ? 'checked' : ''}/> Webcam</label>
      <p><button data-action="begin" ${state.sourceId ? '' : 'disabled'}>Record</button>
      <span class="muted"> Stop shortcut: Ctrl+Shift+X (Cmd+Shift+X on macOS)</span></p>
    </div>`
  } else if (phase === 'countdown') {
    body = `<div class="card"><div class="countdown">${state.countdown}</div><p class="muted" style="text-align:center">Get ready…</p></div>`
  } else {
    body = `<div class="card"><div class="rec"><span class="dot"></span>
      <strong>${phase === 'stopping' ? 'Stopping…' : 'Recording'}</strong>
      <span id="elapsed" class="mono">0.0s</span>
      <button class="danger" data-action="stop" ${phase === 'stopping' ? 'disabled' : ''}>Stop</button>
    </div>
    <p class="mono">${esc(state.activeDir ?? '')}</p></div>`
  }

  const saved =
    state.lastSavedDir !== null
      ? `<div class="banner ok">Saved recording: <span class="mono">${esc(state.lastSavedDir)}</span></div>`
      : ''

  const recoverableSection =
    recoverable.length > 0
      ? `<h2>Recover after a crash</h2><div class="card"><ul>${recoverable
          .map(
            (r) => `<li><div><div class="mono">${esc(r.dir)}</div>
              <div class="muted">started ${esc(r.manifest.createdAt)} — capture was interrupted</div></div>
              <button class="secondary" data-mark="${esc(r.dir)}">Mark recovered</button></li>`
          )
          .join('')}</ul></div>`
      : ''

  return `<h1>PunchIn</h1>
    <p class="sub">Record your screen. Stop. Get a finished video. (v${esc(api?.version ?? 'dev')})</p>
    ${saved}
    ${body}
    ${recoverableSection}
    <h2>Recordings</h2>
    <div class="card">${recordingList(recordings, 'No recordings yet.')}</div>`
}

const bind = (): void => {
  root.querySelector('#source')?.addEventListener('change', (e) => {
    dispatch({ type: 'selectSource', id: (e.target as HTMLSelectElement).value })
  })
  root.querySelectorAll('[data-toggle]').forEach((el) => {
    el.addEventListener('change', () => {
      dispatch({ type: 'toggle', field: (el as HTMLElement).dataset.toggle as 'mic' | 'systemAudio' | 'webcam' })
    })
  })
  root.querySelector('[data-action="begin"]')?.addEventListener('click', () => dispatch({ type: 'begin' }))
  root.querySelector('[data-action="stop"]')?.addEventListener('click', () => void stopCapture())
  root.querySelector('[data-action="reset"]')?.addEventListener('click', () => dispatch({ type: 'reset' }))
  root.querySelectorAll('[data-mark]').forEach((el) => {
    el.addEventListener('click', () => {
      const dir = (el as HTMLElement).dataset.mark!
      void api?.markComplete(dir).then(refreshLists)
    })
  })
}

const render = (): void => {
  root.innerHTML = template()
  bind()
  syncTimers()
}

const boot = async (): Promise<void> => {
  if (!api) {
    root.innerHTML = '<div class="banner error">Preload bridge missing — run the app through Electron.</div>'
    return
  }
  api.onStopShortcut(() => {
    if (state.phase === 'recording') void stopCapture()
  })
  sources = await api.listSources()
  await refreshLists()
}

void boot()
