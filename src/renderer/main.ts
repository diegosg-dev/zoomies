import './styles.css'
import type { CaptureSource } from '../shared/capture/capture'
import type { PunchinApi, RecordingInfo, RecordingLoad } from '../shared/ipc'
import { autoZoomSegments, type AutoZoom } from '../shared/planner/projectEdits'
import { sanitizeProject } from '../shared/recording/project'
import { defaultProjectFile } from '../shared/recording/types'
import type { Backdrop, ProjectFile, ZoomEdit } from '../shared/recording/types'
import { initialUiState, reduceUi, type RecordUiState, type UiAction } from '../shared/recorder/uiState'
import { icon } from './icons'
import { createPreviewPlayer, type PreviewPlayer } from './player'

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
let mics: MediaDeviceInfo[] = []
let webcams: MediaDeviceInfo[] = []
let captureStarted = false
let stopInFlight = false
let startedAt = 0
let countdownTimer: number | null = null
let elapsedTimer: number | null = null

interface ReviewState {
  dir: string
  load: RecordingLoad
  project: ProjectFile
  zooms: AutoZoom[]
  player: PreviewPlayer | null
  playerMounting: boolean
  playing: boolean
  error: string | null
  saveTimer: number | null
  saveInFlight: boolean
  dirty: boolean
  transcribing: boolean
}
let review: ReviewState | null = null
let seekDragging = false

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Electron wraps errors from the main process in its own text; show only ours. */
const msg = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '')

/** "Wed 23 Dec, 16:11" says more than a folder name */
const titleOf = (createdAt: string): string =>
  new Date(createdAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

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
  recordings = (await api.listRecordings()).reverse() // newest first
  recoverable = await api.listRecoverable()
  render()
}

const refreshSources = async (): Promise<void> => {
  if (!api) return
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  // "default" and "communications" are aliases of devices that are listed anyway
  const real = devices.filter((d) => d.deviceId && !['default', 'communications'].includes(d.deviceId))
  mics = real.filter((d) => d.kind === 'audioinput')
  webcams = real.filter((d) => d.kind === 'videoinput')
  try {
    sources = await api.listSources()
  } catch (err) {
    dispatch({ type: 'fail', message: `Could not list screens: ${msg(err)}` })
    return
  }
  // one press on record should be enough, so something is always chosen
  if (!selectedSource() && sources[0]) dispatch({ type: 'selectSource', id: sources[0].id })
  else render()
}

const selectedSource = (): CaptureSource | undefined => sources.find((s) => s.id === state.sourceId)

const startCapture = async (): Promise<void> => {
  if (!api || captureStarted) return
  const source = selectedSource()
  if (!source) return
  captureStarted = true
  try {
    const dir = await api.startRecording({
      source,
      mic: state.mic,
      systemAudio: state.systemAudio,
      webcam: state.webcam,
      ...(state.micId ? { micId: state.micId } : {}),
      ...(state.webcamId ? { webcamId: state.webcamId } : {})
    })
    startedAt = Date.now()
    dispatch({ type: 'started', dir })
  } catch (err) {
    captureStarted = false
    dispatch({ type: 'fail', message: msg(err) })
  }
}

const stopCapture = async (viaButton: boolean): Promise<void> => {
  // nothing to stop until the recorder has confirmed that it runs
  if (!api || stopInFlight || !state.activeDir) return
  stopInFlight = true
  dispatch({ type: 'stopRequested' })
  try {
    const info = await api.stopRecording(viaButton)
    dispatch({ type: 'stopped', dir: info.dir })
    await refreshLists()
    // straight to the finished result: that is the point of the app
    await openReview(info.dir)
  } catch (err) {
    dispatch({ type: 'fail', message: msg(err) })
  } finally {
    stopInFlight = false
    captureStarted = false
  }
}


const startExport = async (dir: string): Promise<void> => {
  if (!api) return
  review?.player?.pause() // leave the computer's power to the export
  // make sure pending review edits are on disk before exporting
  if (review && review.dir === dir) await flushSave()
  exportStates.set(dir, { status: 'working', done: 0, total: 0 })
  refreshExportDom(dir)
  try {
    const { outPath } = await api.exportVideo(dir)
    exportStates.set(dir, { status: 'done', done: 1, total: 1, outPath })
  } catch (err) {
    if (/cancel/i.test(msg(err))) exportStates.delete(dir)
    else exportStates.set(dir, { status: 'error', done: 0, total: 0, error: msg(err) })
  }
  refreshExportDom(dir)
}

/** Re-render just the export action slot(s) for a recording — never a full render. */
const refreshExportDom = (dir: string): void => {
  const sel = CSS.escape(dir)
  root.querySelectorAll<HTMLElement>(`[data-export-slot="${sel}"]`).forEach((slot) => {
    slot.innerHTML = exportAction(dir)
    bindExportSlot(slot)
  })
  updateProgressDom(dir)
}

const bindExportSlot = (scope: ParentNode): void => {
  scope.querySelectorAll<HTMLElement>('[data-export]').forEach((el) => {
    el.addEventListener('click', () => void startExport(el.dataset.export!))
  })
  scope.querySelectorAll<HTMLElement>('[data-cancel-export]').forEach((el) => {
    el.addEventListener('click', () => void api?.cancelExport())
  })
  scope.querySelectorAll<HTMLElement>('[data-reveal]').forEach((el) => {
    el.addEventListener('click', () => void api?.revealInFolder(el.dataset.reveal!))
  })
}

const updateProgressDom = (dir: string): void => {
  const st = exportStates.get(dir)
  const sel = CSS.escape(dir)
  const working = st?.status === 'working'
  root.querySelectorAll<HTMLElement>(`[data-progress-dir="${sel}"]`).forEach((bar) => {
    bar.hidden = !working
    const fill = bar.querySelector<HTMLElement>('.fill')
    if (fill && working && st && st.total > 0) fill.style.transform = `scaleX(${st.done / st.total})`
  })
  if (!working || !st) return
  root.querySelectorAll<HTMLElement>(`[data-progress-text="${sel}"]`).forEach((txt) => {
    txt.textContent = `${Math.round((100 * st.done) / Math.max(1, st.total))}%`
  })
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

const deviceRow = (field: 'mic' | 'webcam', devices: MediaDeviceInfo[]): string => {
  const chosen = field === 'mic' ? state.micId : state.webcamId
  if (!state[field] || devices.length < 2) return ''
  const options = devices
    .map((d, i) => {
      const label = d.label || `${field === 'mic' ? 'Microphone' : 'Webcam'} ${i + 1}`
      return `<option value="${esc(d.deviceId)}" ${d.deviceId === chosen ? 'selected' : ''}>${esc(label)}</option>`
    })
    .join('')
  return `<select class="device" data-device="${field}" aria-label="${field === 'mic' ? 'Microphone' : 'Webcam'} to use">
      <option value="">System default</option>${options}</select>`
}

const sourceCard = (s: CaptureSource): string => `
  <label class="source" role="radio" aria-checked="${s.id === state.sourceId}" title="${esc(s.name)}">
    <input type="radio" name="source" value="${esc(s.id)}" ${s.id === state.sourceId ? 'checked' : ''}/>
    <span class="thumb">${s.thumbnail ? `<img src="${esc(s.thumbnail)}" alt="">` : icon(s.kind === 'screen' ? 'monitor' : 'window', 24)}</span>
    <span class="name">${esc(s.name)}</span>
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
    const starting = phase === 'recording' && !state.activeDir
    return `<div class="rec-bar">
        <span class="tally"></span>
        <span class="state">${stopping ? 'Finishing' : starting ? 'Starting' : 'Recording'}</span>
        <span class="elapsed" id="elapsed">0.0s</span>
      </div>
      <div class="record-row">
        <button class="record-button" data-mode="stop" data-action="stop" ${stopping || starting ? 'disabled' : ''} aria-label="Stop recording">
          <span class="core"></span>
        </button>
        <div class="record-meta">
          <span class="title">${stopping ? 'Preparing your video…' : 'Stop'}</span>
          <span class="hint">or press ${keycaps()}</span>
        </div>
      </div>`
  }
  if (phase === 'error') {
    return `<div class="empty">${icon('alert', 20)}<span class="title">Something went wrong</span>
      <button class="btn secondary" data-action="reset">Back</button></div>`
  }
  const noSources = sources.length === 0
  return `<div class="label-row"><p class="section-label">What to record</p>
      <button class="btn ghost" data-action="refresh-sources">${icon('rotateCcw', 14)}Refresh</button></div>
    ${
      noSources
        ? '<p class="muted" style="font-size:13px">No screen found to record.</p>'
        : `<div class="sources" role="radiogroup">${sources.map(sourceCard).join('')}</div>`
    }
    <p class="section-label" style="margin-top:20px">Capture</p>
    <div class="toggles">
      ${toggleRow('mic', 'Microphone', 'mic')}
      ${deviceRow('mic', mics)}
      ${toggleRow('systemAudio', 'System audio', 'speaker')}
      ${toggleRow('webcam', 'Webcam', 'webcam')}
      ${deviceRow('webcam', webcams)}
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
    return `<span class="meta tabular" data-progress-text="${esc(dir)}">0%</span>
      <button class="btn ghost" data-cancel-export>Cancel</button>`
  }
  if (st.status === 'done') {
    return `<span class="meta" style="color:var(--green);display:inline-flex;align-items:center;gap:6px">${icon('check', 14)}Exported</span>
      <button class="btn secondary" data-reveal="${esc(st.outPath ?? '')}">${icon('folder', 14)}Show file</button>
      <button class="btn ghost" data-export="${esc(dir)}">Export again</button>`
  }
  return `<span class="meta export-error">Export failed: ${esc(st.error ?? '')}</span>
    <button class="btn ghost" data-export="${esc(dir)}">Retry</button>`
}

const recordingRow = (r: RecordingInfo): string => {
  const st = exportStates.get(r.dir)
  const m = r.manifest
  const progress = `<div class="progress" data-progress-dir="${esc(r.dir)}" ${st?.status === 'working' ? '' : 'hidden'}><div class="fill" style="transform:scaleX(${st && st.total > 0 ? st.done / st.total : 0})"></div></div>`
  return `<div class="row">
    ${icon('film')}
    <div class="main">
      <span class="name">${esc(titleOf(r.manifest.createdAt))}</span>
      <span class="meta">${fmtTime(m.durationSec)} · ${m.screen.width}×${m.screen.height}</span>
    </div>
    <div class="actions">
      <button class="btn secondary" data-review="${esc(r.dir)}">${icon('play', 14)}Review</button>
      <span class="actions" data-export-slot="${esc(r.dir)}">${exportAction(r.dir)}</span>
    </div>
    ${progress}
  </div>`
}

const recoverableRow = (r: RecordingInfo): string => `
  <div class="row warn">
    ${icon('alert')}
    <div class="main">
      <span class="name">${esc(titleOf(r.manifest.createdAt))}</span>
      <span class="meta">Interrupted before it was finished</span>
    </div>
    <div class="actions"><button class="btn secondary" data-recover="${esc(r.dir)}">Recover</button></div>
  </div>`

const fmtTime = (t: number): string => {
  const s = Math.max(0, Math.round(t))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ---------- review screen ----------

const flushSave = async (): Promise<void> => {
  const r = review
  if (!r || !api || !r.dirty || r.saveInFlight) return
  r.saveInFlight = true
  const sent = r.project
  try {
    const saved = await api.saveProject(r.dir, sent)
    if (review === r && r.project === sent) {
      r.project = saved
      r.dirty = false
    }
  } catch (err) {
    if (review === r) setReviewError(`Could not save edits: ${msg(err)}`)
  } finally {
    if (review === r) {
      r.saveInFlight = false
      if (r.dirty) scheduleSave()
    }
  }
}

const scheduleSave = (): void => {
  const r = review
  if (!r) return
  if (r.saveTimer !== null) window.clearTimeout(r.saveTimer)
  r.saveTimer = window.setTimeout(() => {
    if (review === r) r.saveTimer = null
    void flushSave()
  }, 400)
}

const mutateProject = (fn: (p: ProjectFile) => void): void => {
  const r = review
  if (!r) return
  fn(r.project)
  r.project = sanitizeProject(r.project)
  r.dirty = true
  r.player?.setProject(r.project)
  scheduleSave()
}

const zoomEdit = (p: ProjectFile, id: string): ZoomEdit | undefined => p.zooms.find((e) => e.id === id)

const setZoomEnabled = (id: string, enabled: boolean): void => {
  const r = review
  if (!r) return
  const z = r.zooms.find((x) => x.id === id)
  if (!z) return
  mutateProject((p) => {
    const existing = zoomEdit(p, id)
    if (enabled) {
      if (!existing) return
      const isAuto =
        Math.abs(existing.scale - z.scale) < 1e-6 &&
        Math.abs(existing.center.x - z.center.x) < 1e-6 &&
        Math.abs(existing.center.y - z.center.y) < 1e-6
      if (isAuto) p.zooms = p.zooms.filter((e) => e.id !== id)
      else existing.disabled = false
    } else if (existing) {
      existing.disabled = true
    } else {
      p.zooms.push({
        id,
        startSec: z.startSec,
        endSec: z.endSec,
        center: { ...z.center },
        scale: z.scale,
        disabled: true
      })
    }
  })
  syncZoomRowDom(id)
}

const setZoomScale = (id: string, scale: number): void => {
  const r = review
  if (!r) return
  const z = r.zooms.find((x) => x.id === id)
  if (!z) return
  mutateProject((p) => {
    const existing = zoomEdit(p, id)
    if (existing) {
      existing.scale = scale
      existing.disabled = false
    } else {
      p.zooms.push({ id, startSec: z.startSec, endSec: z.endSec, center: { ...z.center }, scale })
    }
  })
  syncZoomRowDom(id)
}

const syncZoomRowDom = (id: string): void => {
  const r = review
  if (!r) return
  const z = r.zooms.find((x) => x.id === id)
  if (!z) return
  const sel = CSS.escape(id)
  const edit = zoomEdit(r.project, id)
  const disabled = edit?.disabled === true
  const scale = edit && !disabled ? edit.scale : z.scale * (r.project.zoomStrength ?? 1)
  const row = root.querySelector<HTMLElement>(`[data-zoom-row="${sel}"]`)
  if (row) row.classList.toggle('off', disabled)
  const toggle = root.querySelector<HTMLInputElement>(`[data-zoom-toggle="${sel}"]`)
  if (toggle) toggle.checked = !disabled
  const slider = root.querySelector<HTMLInputElement>(`[data-zoom-scale="${sel}"]`)
  if (slider) {
    slider.value = String(scale)
    slider.disabled = disabled
  }
  const label = root.querySelector<HTMLElement>(`[data-zoom-scale-label="${sel}"]`)
  if (label) label.textContent = `${scale.toFixed(1)}×`
}

const syncAllControls = (): void => {
  const r = review
  if (!r) return
  for (const z of r.zooms) syncZoomRowDom(z.id)
  const strength = r.project.zoomStrength ?? 1
  const ss = root.querySelector<HTMLInputElement>('#zoom-strength')
  if (ss) ss.value = String(strength)
  const sl = root.querySelector<HTMLElement>('#zoom-strength-label')
  if (sl) sl.textContent = `${strength.toFixed(2)}×`
  const bg = r.project.background
  root.querySelectorAll<HTMLButtonElement>('[data-swatch]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.swatch === bg.color))
  })
  const color = root.querySelector<HTMLInputElement>('#bg-color')
  if (color) color.value = bg.color
  const pad = root.querySelector<HTMLInputElement>('#bg-padding')
  if (pad) pad.value = String(bg.paddingPx)
  const padLabel = root.querySelector<HTMLElement>('#bg-padding-label')
  if (padLabel) padLabel.textContent = `${bg.paddingPx}px`
  const rad = root.querySelector<HTMLInputElement>('#bg-radius')
  if (rad) rad.value = String(bg.cornerRadiusPx)
  const radLabel = root.querySelector<HTMLElement>('#bg-radius-label')
  if (radLabel) radLabel.textContent = `${bg.cornerRadiusPx}px`
  root.querySelectorAll<HTMLButtonElement>('[data-backdrop]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.backdrop === (bg.backdrop ?? 'gradient')))
  })
}

const updateTransportDom = (t: number, d: number): void => {
  if (!review) return
  const seek = root.querySelector<HTMLInputElement>('#seek')
  if (seek && !seekDragging) seek.value = String(t)
  const label = root.querySelector<HTMLElement>('#time-label')
  if (label) label.textContent = `${fmtTime(t)} / ${fmtTime(d)}`
}

const updatePlayButtonDom = (playing: boolean): void => {
  if (!review) return
  review.playing = playing
  const btn = root.querySelector<HTMLElement>('[data-action="playpause"]')
  if (btn) {
    btn.innerHTML = icon(playing ? 'pause' : 'play', 16)
    btn.setAttribute('aria-label', playing ? 'Pause' : 'Play')
  }
}

const updateMetaDom = (info: { duration: number; timeSavedSec: number }): void => {
  const seek = root.querySelector<HTMLInputElement>('#seek')
  if (seek) seek.max = String(info.duration)
  const note = root.querySelector<HTMLElement>('#cut-note')
  if (note) {
    note.hidden = info.timeSavedSec <= 0
    const txt = note.querySelector<HTMLElement>('span')
    if (txt) txt.textContent = `Silences cut automatically — ${info.timeSavedSec.toFixed(1)}s saved`
  }
}

const setReviewError = (m: string): void => {
  if (!review) return
  review.error = m
  const el = root.querySelector<HTMLElement>('#review-error')
  if (el) {
    el.hidden = false
    const grow = el.querySelector<HTMLElement>('.grow')
    if (grow) grow.textContent = m
  }
}

const openReview = async (dir: string): Promise<void> => {
  if (!api) return
  closeReview()
  try {
    const load = await api.loadRecording(dir)
    review = {
      dir,
      load,
      project: load.meta.project,
      zooms: autoZoomSegments(load.meta),
      player: null,
      playerMounting: false,
      playing: false,
      error: null,
      saveTimer: null,
      saveInFlight: false,
      dirty: false,
      transcribing: false
    }
    render()
  } catch (err) {
    dispatch({ type: 'fail', message: `Could not open recording: ${msg(err)}` })
  }
}

const closeReview = (): void => {
  const r = review
  if (!r) return
  review = null
  if (r.saveTimer !== null) window.clearTimeout(r.saveTimer)
  r.player?.destroy()
  if (r.dirty && api) void api.saveProject(r.dir, r.project).catch(() => undefined)
  render()
  void refreshLists()
}

const mountReviewPlayer = async (): Promise<void> => {
  const r = review
  if (!r || r.player || r.playerMounting) return
  const canvas = root.querySelector<HTMLCanvasElement>('#preview-canvas')
  if (!canvas) return
  r.playerMounting = true
  try {
    const player = await createPreviewPlayer({
      canvas,
      load: r.load,
      project: r.project,
      onTime: (t, d) => updateTransportDom(t, d),
      onPlayingChange: (p) => updatePlayButtonDom(p),
      onMeta: (info) => updateMetaDom(info),
      onError: (m) => setReviewError(m)
    })
    if (review === r && canvas.isConnected) {
      r.player = player
      r.playerMounting = false
    } else {
      player.destroy()
    }
  } catch (err) {
    if (review === r) {
      r.playerMounting = false
      setReviewError(msg(err))
    }
  }
}

const BG_SWATCHES = ['#5b5fd9', '#2f80c9', '#2a9d7c', '#d9684a', '#c2528b', '#3a4150', '#d8d3c8']

// ---------- captions ----------

const captionsBody = (): string => {
  const r = review!
  const caps = r.project.captions
  if (r.transcribing) {
    return `<div class="caption-empty"><span class="muted" id="caption-progress">Listening to your recording…</span></div>`
  }
  if (!caps || caps.segments.length === 0) {
    const mb = Math.round(r.load.captionsDownloadBytes / 1e6)
    const note = mb > 0
      ? `Made on this computer; your sound is never uploaded. The first time, a speech model is downloaded (${mb} MB).`
      : 'Made on this computer; your sound is never uploaded.'
    return `<div class="caption-empty">
      <span class="muted">${note}</span>
      <button class="btn secondary" data-action="transcribe">${icon('captions', 14)}${mb > 0 ? 'Download and add captions' : 'Add captions'}</button>
    </div>`
  }
  const rows = caps.segments
    .map(
      (s) => `<div class="caption-row">
        <span class="meta">${fmtTime(s.startSec)}–${fmtTime(s.endSec)}</span>
        <input class="caption-edit" data-caption-text="${esc(s.id)}" value="${esc(s.text)}" aria-label="Caption text ${fmtTime(s.startSec)}">
      </div>`
    )
    .join('')
  return `<div class="control-row" style="border-bottom:1px solid var(--border)">
      <span class="label">Show captions</span>
      <label class="toggle" title="${caps.enabled ? 'Disable captions' : 'Enable captions'}">
        <input type="checkbox" data-captions-enabled ${caps.enabled ? 'checked' : ''} aria-label="Captions enabled">
        <span class="switch"></span>
      </label>
    </div>
    <div>${rows}</div>
    <p class="caption-note">The export also gets a subtitle file (.srt). A line you edit is shown without word highlighting.</p>`
}

/** Re-render just the captions card body — never a full render (player stays mounted). */
const refreshCaptionsDom = (): void => {
  const body = root.querySelector<HTMLElement>('#captions-body')
  if (!body || !review) return
  body.innerHTML = captionsBody()
  bindCaptions(body)
}

const bindCaptions = (scope: ParentNode): void => {
  const r = review
  if (!r) return
  scope.querySelector('[data-action="transcribe"]')?.addEventListener('click', () => void transcribeCaptions())
  scope.querySelector<HTMLInputElement>('[data-captions-enabled]')?.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked
    mutateProject((p) => {
      if (p.captions) p.captions.enabled = on
    })
  })
  scope.querySelectorAll<HTMLInputElement>('[data-caption-text]').forEach((el) => {
    el.addEventListener('input', () => {
      const id = el.dataset.captionText!
      const text = el.value
      mutateProject((p) => {
        const seg = p.captions?.segments.find((s) => s.id === id)
        if (seg) {
          seg.text = text
          seg.words = null // hand-edited text has no trustworthy word timings
        }
      })
    })
  })
}

const transcribeCaptions = async (): Promise<void> => {
  const r = review
  if (!r || !api || r.transcribing) return
  r.transcribing = true
  refreshCaptionsDom()
  try {
    const next = await api.transcribeCaptions(r.dir)
    if (review === r) {
      r.project = { ...r.project, captions: next.captions } // keep edits made in the meantime
      r.load.captionsDownloadBytes = 0
      r.player?.setProject(r.project)
    }
  } catch (err) {
    if (review === r) setReviewError(`Could not make captions: ${msg(err)}`)
  } finally {
    if (review === r) {
      r.transcribing = false
      refreshCaptionsDom()
    }
  }
}

const zoomRow = (z: AutoZoom, i: number): string => {
  const r = review!
  const edit = zoomEdit(r.project, z.id)
  const disabled = edit?.disabled === true
  const scale = edit && !disabled ? edit.scale : z.scale * (r.project.zoomStrength ?? 1)
  return `<div class="zoom-row${disabled ? ' off' : ''}" data-zoom-row="${z.id}">
    <div class="zoom-head">
      <span class="zoom-title">${icon('maximize', 14)}Zoom ${i + 1}</span>
      <span class="meta">${fmtTime(z.startSec)}–${fmtTime(z.endSec)} · ${z.clicks} click${z.clicks === 1 ? '' : 's'}</span>
      <label class="toggle" title="${disabled ? 'Restore zoom' : 'Delete zoom'}">
        <input type="checkbox" data-zoom-toggle="${z.id}" ${disabled ? '' : 'checked'} aria-label="Zoom ${i + 1} enabled">
        <span class="switch"></span>
      </label>
    </div>
    <div class="zoom-scale">
      <input type="range" data-zoom-scale="${z.id}" min="1" max="4" step="0.1" value="${scale.toFixed(1)}" ${disabled ? 'disabled' : ''} aria-label="Zoom ${i + 1} scale">
      <span class="val" data-zoom-scale-label="${z.id}">${scale.toFixed(1)}×</span>
    </div>
  </div>`
}

const switchRow = (label: string, name: string, on: boolean): string => `<div class="control-row">
    <span class="label">${label}</span>
    <label class="toggle"><input type="checkbox" data-option="${name}" ${on ? 'checked' : ''} aria-label="${label}"><span class="switch"></span></label>
  </div>`

const reviewTemplate = (): string => {
  const r = review!
  const m = r.load.meta.manifest
  const strength = r.project.zoomStrength ?? 1
  const bg = r.project.background
  const zoomRows =
    r.zooms.length === 0
      ? '<p class="muted" style="font-size:13px;margin:8px 0">No automatic zooms — no clicks were recorded.</p>'
      : r.zooms.map(zoomRow).join('')
  return `<div class="review-head">
      <button class="icon-btn" data-action="close-review" aria-label="Back to recordings">${icon('arrowLeft', 16)}</button>
      <span class="name">${esc(titleOf(m.createdAt))}</span>
      <span class="meta tabular">${m.durationSec.toFixed(1)}s · ${m.screen.width}×${m.screen.height}</span>
    </div>
    <div class="banner error" id="review-error" ${r.error ? '' : 'hidden'}>${icon('alert')}<div class="grow">${esc(r.error ?? '')}</div></div>
    <div class="review"><div class="review-main">
    <section class="card player-card">
      <canvas id="preview-canvas"></canvas>
      <div class="transport">
        <button class="icon-btn" data-action="playpause" aria-label="Play">${icon('play', 16)}</button>
        <input type="range" id="seek" min="0" max="${m.durationSec}" step="0.01" value="0" aria-label="Seek">
        <span class="time" id="time-label">0:00 / ${fmtTime(m.durationSec)}</span>
      </div>
      <p class="cut-note" id="cut-note" hidden>${icon('check', 14)}<span></span></p>
    </section>
    <section class="section">
      <p class="section-label">Export</p>
      <div class="card">
        <div class="row" style="border-bottom:0;padding:0;min-height:0">
          <div class="main">
            <span class="name">MP4 with your edits</span>
            <span class="meta">Saved in your Videos folder</span>
          </div>
          <div class="actions" data-export-slot="${esc(r.dir)}">${exportAction(r.dir)}</div>
        </div>
        <div class="progress" data-progress-dir="${esc(r.dir)}" hidden><div class="fill"></div></div>
      </div>
    </section>
    </div><div class="review-side">
    <section class="section">
      <p class="section-label">Video</p>
      <div class="card">
        <div class="control-row">
          <span class="label">Shape</span>
          <div class="segmented">
            <button data-aspect="16:9" aria-pressed="${r.project.aspect !== '9:16'}">Wide</button>
            <button data-aspect="9:16" aria-pressed="${r.project.aspect === '9:16'}">Vertical (Shorts)</button>
          </div>
        </div>
        ${r.load.cuts.length > 0 ? switchRow('Cut silences', 'cutSilences', r.project.cutSilences !== false) : ''}
        ${m.files.webcam ? switchRow('Webcam', 'webcam', r.project.webcamBubble?.enabled ?? true) : ''}
      </div>
    </section>
    <section class="section">
      <p class="section-label">Zooms</p>
      <div class="card" style="padding:4px 20px">
        ${zoomRows}
        <div class="control-row" style="border-top:1px solid var(--border)">
          <span class="label">Zoom strength</span>
          <input type="range" id="zoom-strength" min="0.5" max="2" step="0.05" value="${strength}" aria-label="Zoom strength">
          <span class="val" id="zoom-strength-label">${strength.toFixed(2)}×</span>
        </div>
        <div class="control-row">
          <span class="label"></span>
          <button class="btn ghost" data-action="reset-edits">${icon('rotateCcw', 14)}Reset all edits</button>
        </div>
      </div>
    </section>
    <section class="section">
      <p class="section-label">Background</p>
      <div class="card">
        <div class="control-row">
          <span class="label">Color</span>
          <div class="swatches">
            ${BG_SWATCHES.map(
              (c) =>
                `<button class="swatch" data-swatch="${c}" style="background:${c}" aria-pressed="${c === bg.color}" aria-label="Background ${c}"></button>`
            ).join('')}
            <input type="color" id="bg-color" value="${bg.color}" aria-label="Custom background color">
          </div>
        </div>
        <div class="control-row">
          <span class="label">Padding</span>
          <input type="range" id="bg-padding" min="0" max="96" step="4" value="${bg.paddingPx}" aria-label="Padding">
          <span class="val" id="bg-padding-label">${bg.paddingPx}px</span>
        </div>
        <div class="control-row">
          <span class="label">Corner radius</span>
          <input type="range" id="bg-radius" min="0" max="48" step="2" value="${bg.cornerRadiusPx}" aria-label="Corner radius">
          <span class="val" id="bg-radius-label">${bg.cornerRadiusPx}px</span>
        </div>
        <div class="control-row">
          <span class="label">Backdrop</span>
          <div class="segmented">
            <button data-backdrop="gradient" aria-pressed="${(bg.backdrop ?? 'gradient') === 'gradient'}">Gradient</button>
            <button data-backdrop="blur" aria-pressed="${bg.backdrop === 'blur'}">Blur</button>
            <button data-backdrop="solid" aria-pressed="${bg.backdrop === 'solid'}">Solid</button>
          </div>
        </div>
      </div>
    </section>
    <section class="section">
      <p class="section-label">Captions</p>
      <div class="card" id="captions-body">${captionsBody()}</div>
    </section>
    </div></div>`
}

const bindReview = (): void => {
  const r = review
  if (!r) return
  bindCaptions(root)
  root.querySelector('[data-action="close-review"]')?.addEventListener('click', () => closeReview())
  root.querySelector('[data-action="playpause"]')?.addEventListener('click', () => {
    if (!r.player) return
    if (r.playing) r.player.pause()
    else void r.player.play()
  })
  const seek = root.querySelector<HTMLInputElement>('#seek')
  seek?.addEventListener('pointerdown', () => {
    seekDragging = true
  })
  seek?.addEventListener('pointerup', () => {
    seekDragging = false
  })
  seek?.addEventListener('input', () => {
    r.player?.seek(Number(seek.value))
  })
  root.querySelectorAll<HTMLInputElement>('[data-zoom-toggle]').forEach((el) => {
    el.addEventListener('change', () => setZoomEnabled(el.dataset.zoomToggle!, el.checked))
  })
  root.querySelectorAll<HTMLInputElement>('[data-zoom-scale]').forEach((el) => {
    el.addEventListener('input', () => setZoomScale(el.dataset.zoomScale!, Number(el.value)))
  })
  root.querySelector<HTMLInputElement>('#zoom-strength')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value)
    mutateProject((p) => {
      p.zoomStrength = v
    })
    const label = root.querySelector<HTMLElement>('#zoom-strength-label')
    if (label) label.textContent = `${v.toFixed(2)}×`
    for (const z of r.zooms) syncZoomRowDom(z.id)
  })
  root.querySelector('[data-action="reset-edits"]')?.addEventListener('click', () => {
    mutateProject((p) => {
      p.zooms = []
      p.zoomStrength = 1
      p.background = defaultProjectFile().background
    })
    syncAllControls()
  })
  root.querySelectorAll<HTMLButtonElement>('[data-swatch]').forEach((el) => {
    el.addEventListener('click', () => {
      const c = el.dataset.swatch!
      mutateProject((p) => {
        p.background.color = c
      })
      syncAllControls()
    })
  })
  root.querySelector<HTMLInputElement>('#bg-color')?.addEventListener('input', (e) => {
    const c = (e.target as HTMLInputElement).value
    mutateProject((p) => {
      p.background.color = c
    })
    syncAllControls()
  })
  root.querySelector<HTMLInputElement>('#bg-padding')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value)
    mutateProject((p) => {
      p.background.paddingPx = v
    })
    const label = root.querySelector<HTMLElement>('#bg-padding-label')
    if (label) label.textContent = `${v}px`
  })
  root.querySelector<HTMLInputElement>('#bg-radius')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value)
    mutateProject((p) => {
      p.background.cornerRadiusPx = v
    })
    const label = root.querySelector<HTMLElement>('#bg-radius-label')
    if (label) label.textContent = `${v}px`
  })
  root.querySelectorAll<HTMLButtonElement>('[data-aspect]').forEach((el) => {
    el.addEventListener('click', () => {
      mutateProject((p) => {
        p.aspect = el.dataset.aspect === '9:16' ? '9:16' : '16:9'
      })
      root.querySelectorAll('[data-aspect]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)))
    })
  })
  root.querySelectorAll<HTMLInputElement>('[data-option]').forEach((el) => {
    el.addEventListener('change', () => {
      mutateProject((p) => {
        if (el.dataset.option === 'webcam') p.webcamBubble = { enabled: el.checked }
        else p.cutSilences = el.checked
      })
    })
  })
  root.querySelectorAll<HTMLButtonElement>('[data-backdrop]').forEach((el) => {
    el.addEventListener('click', () => {
      const b = el.dataset.backdrop as Backdrop
      mutateProject((p) => {
        p.background.backdrop = b
      })
      syncAllControls()
    })
  })
}

const template = (): string => {
  if (review) return reviewTemplate()
  const banners: string[] = []
  if (state.phase === 'error' && state.error) {
    banners.push(`<div class="banner error">${icon('alert')}<div class="grow">${esc(state.error)}</div></div>`)
  }
  if (state.lastSavedDir) {
    banners.push(`<div class="banner ok">${icon('check')}<div class="grow">Recording saved</div></div>`)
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
  root.querySelector('[data-action="stop"]')?.addEventListener('click', () => void stopCapture(true))
  root.querySelector('[data-action="reset"]')?.addEventListener('click', () => dispatch({ type: 'reset' }))
  root.querySelectorAll<HTMLElement>('[data-review]').forEach((el) => {
    el.addEventListener('click', () => void openReview(el.dataset.review!))
  })
  bindExportSlot(root)
  root.querySelectorAll<HTMLButtonElement>('[data-recover]').forEach((el) => {
    el.addEventListener('click', () => {
      el.disabled = true
      el.textContent = 'Recovering…'
      void api
        ?.recover(el.dataset.recover!)
        .then(refreshLists)
        .catch((err: unknown) => dispatch({ type: 'fail', message: msg(err) }))
    })
  })
  root.querySelectorAll<HTMLSelectElement>('[data-device]').forEach((el) => {
    el.addEventListener('change', () => {
      dispatch({ type: 'device', field: el.dataset.device as 'mic' | 'webcam', id: el.value || null })
    })
  })
  root.querySelector('[data-action="refresh-sources"]')?.addEventListener('click', () => void refreshSources())
  if (review) bindReview()
}

const render = (): void => {
  // never rebuild the DOM under a live (or mounting) review player
  if (review && (review.player || review.playerMounting)) return
  root.innerHTML = template()
  bind()
  syncTimers()
  if (review) void mountReviewPlayer()
}

const boot = async (): Promise<void> => {
  if (!api) {
    root.innerHTML = '<div class="banner error">Preload bridge missing — run the app through Electron.</div>'
    return
  }
  api.onCaptionProgress((p) => {
    const el = root.querySelector<HTMLElement>('#caption-progress')
    if (el) el.textContent = `${p.step === 'download' ? 'Downloading the speech model' : 'Listening to your recording'}… ${Math.round(p.fraction * 100)}%`
  })
  api.onStopRequested(() => {
    if (state.phase === 'recording') void stopCapture(false)
  })
  api.onExportProgress((p) => {
    const st = exportStates.get(p.dir)
    if (!st || st.status !== 'working') return
    st.done = p.done
    st.total = p.total
    updateProgressDom(p.dir)
  })
  await Promise.all([refreshSources(), refreshLists()])
  navigator.mediaDevices.addEventListener('devicechange', () => {
    if (state.phase === 'pick' && !review) void refreshSources()
  })
}

void boot()
