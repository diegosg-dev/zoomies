import './styles.css'
import type { CaptureSource } from '../shared/capture/capture'
import type { PunchinApi, RecordingInfo } from '../shared/ipc'
import { initialUiState, reduceUi, type RecordUiState, type UiAction } from '../shared/recorder/uiState'
import { icon } from './icons'

declare global {
  interface Window {
    punchin?: PunchinApi
  }
}

interface ExportState {
  status: 'working' | 'done' | 'error'
  done: number
  total: number
  outPath?: string
  error?: string
}

const api = window.punchin
const root = document.querySelector<HTMLElement>('#app')!

let state: RecordUiState = initialUiState()
let sources: CaptureSource[] = []
let recordings: RecordingInfo[] = []
let recoverable: RecordingInfo[] = []
const exportStates = new Map<string, ExportState>()
let captureStarted = false
let stopInFlight = false
let startedAt = 0
let countdownTimer: number | null = null
let elapsedTimer: number | null = null

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const base = (dir: string): string => dir.split(/[\\/]/).pop() ?? dir

const fmtDate = (iso: string): string => {
  const d = new Date(iso)
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(d)
}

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

const startExport = async (dir: string): Promise<void> => {
  if (!api) return
  exportStates.set(dir, { status: 'working', done: 0, total: 0 })
  render()
  try {
    const { outPath } = await api.exportVideo(dir)
    exportStates.set(dir, { status: 'done', done: 1, total: 1, outPath })
  } catch (err) {
    exportStates.set(dir, {
      status: 'error',
      done: 0,
      total: 0,
      error: err instanceof Error ? err.message : String(err)
    })
  }
  render()
}

const updateProgressDom = (dir: string): void => {
  const st = exportStates.get(dir)
  if (!st || st.status !== 'working') return
  const sel = CSS.escape(dir)
  const fill = root.querySelector<HTMLElement>(`[data-progress-dir="${sel}"] .fill`)
  if (fill && st.total > 0) fill.style.transform = `scaleX(${st.done / st.total})`
  const txt = root.querySelector<HTMLElement>(`[data-progress-text="${sel}"]`)
  if (txt) txt.textContent = `${Math.round((100 * st.done) / Math.max(1, st.total))}%`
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

const keycaps = (): string => '<kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>X</kbd>'

const toggleRow = (field: 'mic' | 'systemAudio' | 'webcam', label: string, iconName: string): string => `
  <label class="toggle">
    <input type="checkbox" data-toggle="${field}" ${state[field] ? 'checked' : ''}/>
    ${icon(iconName)}
    <span class="label">${label}</span>
    <span class="switch"></span>
  </label>`

const sourceCard = (s: CaptureSource): string => `
  <label class="source" role="radio" aria-checked="${s.id === state.sourceId}">
    <input type="radio" name="source" value="${esc(s.id)}" ${s.id === state.sourceId ? 'checked' : ''}/>
    ${icon(s.kind === 'screen' ? 'monitor' : 'window')}
    <span class="name">${esc(s.name)}</span>
    <span class="kind">${s.kind === 'screen' ? 'Screen' : 'Window'}</span>
  </label>`

const RING_C = 2 * Math.PI * 56

const recordCard = (): string => {
  const phase = state.phase
  if (phase === 'countdown') {
    const offset = RING_C * (1 - state.countdown / 3)
    return `<div class="countdown">
      <div class="ring">
        <svg width="128" height="128" viewBox="0 0 128 128">
          <circle class="track" cx="64" cy="64" r="56" fill="none" stroke-width="4"/>
          <circle class="bar" cx="64" cy="64" r="56" fill="none" stroke-width="4" stroke-linecap="round"
            stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
        </svg>
        <div class="num">${state.countdown}</div>
      </div>
      <div class="caption">Get ready</div>
    </div>`
  }
  if (phase === 'recording' || phase === 'stopping') {
    const stopping = phase === 'stopping'
    return `<div class="rec-bar">
        <span class="tally"></span>
        <span class="state">${stopping ? 'Finishing' : 'Recording'}</span>
        ${selectedSource()?.id.startsWith('demo:') ? '<span class="meta" style="color:var(--accent);font-weight:500">DEMO</span>' : ''}
        <span class="elapsed" id="elapsed">0.0s</span>
      </div>
      <div class="record-row">
        <button class="record-button" data-mode="stop" data-action="stop" ${stopping ? 'disabled' : ''} aria-label="Stop recording">
          <span class="core"></span>
        </button>
        <div class="record-meta">
          <span class="title">${stopping ? 'Finishing…' : 'Stop'}</span>
          <span class="hint">or press ${keycaps()}</span>
        </div>
      </div>
      <p class="dir-path">${esc(state.activeDir ?? '')}</p>`
  }
  if (phase === 'error') {
    return `<div class="empty">${icon('alert', 20)}<span class="title">Something went wrong</span>
      <button class="btn secondary" data-action="reset">Back</button></div>`
  }
  const noSources = sources.length === 0
  return `<p class="section-label">Source</p>
    ${
      noSources
        ? '<p class="muted" style="font-size:13px">No capture sources on this machine. See TRY-ON-WINDOWS.md.</p>'
        : `<div class="sources" role="radiogroup">${sources.map(sourceCard).join('')}</div>`
    }
    ${selectedSource()?.id.startsWith('demo:') ? `<div class="banner warn" style="margin:12px 0 0">${icon('alert')}<div class="grow">Demo mode — this recording is generated, not your screen. Real Windows capture is not implemented yet (see TRY-ON-WINDOWS.md).</div></div>` : ''}
    <p class="section-label" style="margin-top:20px">Capture</p>
    <div class="toggles">
      ${toggleRow('mic', 'Microphone', 'mic')}
      ${toggleRow('systemAudio', 'System audio', 'speaker')}
      ${toggleRow('webcam', 'Webcam', 'webcam')}
    </div>
    <div class="record-row">
      <button class="record-button" data-action="begin" ${state.sourceId && !noSources ? '' : 'disabled'} aria-label="Start recording">
        <span class="core"></span>
      </button>
      <div class="record-meta">
        <span class="title">Record</span>
        <span class="hint">Stop anytime with ${keycaps()}</span>
      </div>
    </div>`
}

const exportAction = (dir: string): string => {
  const st = exportStates.get(dir)
  if (!st) {
    return `<button class="btn secondary" data-export="${esc(dir)}">${icon('download', 14)}Export MP4</button>`
  }
  if (st.status === 'working') {
    return `<span class="meta tabular" data-progress-text="${esc(dir)}">0%</span>`
  }
  if (st.status === 'done') {
    return `<span class="meta" style="color:var(--green);display:inline-flex;align-items:center;gap:6px">${icon('check', 14)}Exported</span>
      <button class="btn ghost" data-reveal="${esc(st.outPath ?? '')}" title="Reveal in folder" aria-label="Reveal in folder">${icon('folder')}</button>`
  }
  return `<span class="meta" style="color:var(--red);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(st.error ?? '')}">Export failed</span>
    <button class="btn ghost" data-export="${esc(dir)}">Retry</button>`
}

const recordingRow = (r: RecordingInfo): string => {
  const st = exportStates.get(r.dir)
  const m = r.manifest
  const progress =
    st?.status === 'working'
      ? `<div class="progress" data-progress-dir="${esc(r.dir)}"><div class="fill" style="transform:scaleX(${st.total > 0 ? st.done / st.total : 0})"></div></div>`
      : ''
  return `<div class="row">
    ${icon('film')}
    <div class="main">
      <span class="name">${esc(base(r.dir))}</span>
      <span class="meta">${esc(fmtDate(m.createdAt))} · ${m.durationSec.toFixed(1)}s · ${m.screen.width}×${m.screen.height}</span>
    </div>
    <div class="actions">${exportAction(r.dir)}</div>
    ${progress}
  </div>`
}

const recoverableRow = (r: RecordingInfo): string => `
  <div class="row warn">
    ${icon('alert')}
    <div class="main">
      <span class="name">${esc(base(r.dir))}</span>
      <span class="meta">Interrupted at ${esc(fmtDate(r.manifest.createdAt))} — capture did not finish</span>
    </div>
    <div class="actions"><button class="btn secondary" data-mark="${esc(r.dir)}">Mark recovered</button></div>
  </div>`

const template = (): string => {
  const banners: string[] = []
  if (state.phase === 'error' && state.error) {
    banners.push(`<div class="banner error">${icon('alert')}<div class="grow">${esc(state.error)}</div></div>`)
  }
  if (state.lastSavedDir) {
    banners.push(`<div class="banner ok">${icon('check')}<div class="grow">Saved<span class="mono" style="display:block">${esc(state.lastSavedDir)}</span></div></div>`)
  }

  const recoverableSection =
    recoverable.length > 0
      ? `<section class="section">
          <p class="section-label">Recover after a crash</p>
          <div class="card" style="padding:4px 20px">${recoverable.map(recoverableRow).join('')}</div>
        </section>`
      : ''

  const recordingsBody =
    recordings.length === 0
      ? `<div class="empty">${icon('film', 20)}<span class="title">No recordings yet</span><span class="sub">Press record to make your first one</span></div>`
      : `<div class="rows">${recordings.map(recordingRow).join('')}</div>`

  return `<header class="header">
      <div class="wordmark"><span class="mark"></span>PunchIn</div>
      <span class="version">v${esc(api?.version ?? 'dev')}</span>
    </header>
    <p class="tagline">Record, stop, upload — no editing needed</p>
    ${banners.join('')}
    <section class="card">${recordCard()}</section>
    ${recoverableSection}
    <section class="section">
      <p class="section-label">Recordings</p>
      <div class="card" style="padding:4px 20px">${recordingsBody}</div>
    </section>`
}

const bind = (): void => {
  root.querySelectorAll<HTMLInputElement>('input[name="source"]').forEach((el) => {
    el.addEventListener('change', () => dispatch({ type: 'selectSource', id: el.value }))
  })
  root.querySelectorAll<HTMLInputElement>('[data-toggle]').forEach((el) => {
    el.addEventListener('change', () => {
      dispatch({ type: 'toggle', field: el.dataset.toggle as 'mic' | 'systemAudio' | 'webcam' })
    })
  })
  root.querySelector('[data-action="begin"]')?.addEventListener('click', () => dispatch({ type: 'begin' }))
  root.querySelector('[data-action="stop"]')?.addEventListener('click', () => void stopCapture())
  root.querySelector('[data-action="reset"]')?.addEventListener('click', () => dispatch({ type: 'reset' }))
  root.querySelectorAll<HTMLElement>('[data-export]').forEach((el) => {
    el.addEventListener('click', () => void startExport(el.dataset.export!))
  })
  root.querySelectorAll<HTMLElement>('[data-reveal]').forEach((el) => {
    el.addEventListener('click', () => void api?.revealInFolder(el.dataset.reveal!))
  })
  root.querySelectorAll<HTMLElement>('[data-mark]').forEach((el) => {
    el.addEventListener('click', () => void api?.markComplete(el.dataset.mark!).then(refreshLists))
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
  api.onExportProgress((p) => {
    const st = exportStates.get(p.dir)
    if (!st || st.status !== 'working') return
    st.done = p.done
    st.total = p.total
    updateProgressDom(p.dir)
  })
  sources = await api.listSources()
  await refreshLists()
}

void boot()
