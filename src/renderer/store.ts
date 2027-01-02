import { computed, effect, signal, untracked } from '@preact/signals'
import { activeAssistant, ASSISTANT_NAME, type AssistantId } from '../shared/ai/assistant'
import { FIRST_CUT } from '../shared/ai/standard'
import { CAMERA_SOURCE, type CaptureSource } from '../shared/capture/source'
import type { AppSettings, ExportOptions, ExportResult, LibraryItem, RecordingInfo, StreamStatus, ZoomiesApi } from '../shared/ipc'
import type { UpdateStatus } from '../shared/update'
import { noPlans, type PlanList } from '../shared/plans'
import { initialUiState, reduceUi, type UiAction } from '../shared/recorder/uiState'
import { EditorSession } from './editorSession'

declare global {
  interface Window {
    zoomies: ZoomiesApi
  }
}

/** State of the whole window. Components read the signals; only the functions below change them. */
export const api = window.zoomies

export const recorder = signal(initialUiState())
export const settings = signal<AppSettings | null>(null)
/** installed AI programs on this computer; null = not checked yet */
export const availableAssistants = signal<AssistantId[] | null>(null)
export const currentAssistant = computed<AssistantId | null>(() => activeAssistant(availableAssistants.value ?? [], settings.value?.assistant))
export const currentAssistantName = computed<string>(() => (currentAssistant.value ? ASSISTANT_NAME[currentAssistant.value] : 'AI'))

export async function refreshAssistants(): Promise<AssistantId[]> {
  const list = await api.assistants()
  availableAssistants.value = list
  return list
}
/** the user's list of topics, as it is in its file */
export const topics = signal('')
/** the videos the user may make */
export const plans = signal<PlanList>(noPlans())
/** where the menu on the left leads */
export type Page = 'record' | 'planned' | 'recorded' | 'voiceover'
export const page = signal<Page>('record')
export type SettingsSection = 'recording' | 'devices' | 'videos' | 'ai' | 'shortcuts' | 'about'
/** the settings lie over the page, open at this part; null = closed */
export const settingsAt = signal<SettingsSection | null>(null)
export const sources = signal<CaptureSource[] | null>(null)
export const mics = signal<MediaDeviceInfo[]>([])
export const webcams = signal<MediaDeviceInfo[]>([])
export const library = signal<LibraryItem[] | null>(null)
export const recoverable = signal<RecordingInfo[]>([])
export const editor = signal<EditorSession | null>(null)
/** recording whose editor is being opened */
export const opening = signal<string | null>(null)
export const windowActive = signal(document.visibilityState === 'visible')

export const source = computed(
  () => (recorder.value.sourceId === CAMERA_SOURCE.id ? CAMERA_SOURCE : sources.value?.find((s) => s.id === recorder.value.sourceId) ?? sources.value?.[0] ?? null)
)
/** the part of the chosen screen that is recorded; null = all of it */
export const part = computed(() => (source.value?.kind === 'screen' ? (settings.value?.part ?? null) : null))
/** the next drag over the picture of the screen chooses that part */
export const choosingPart = signal(false)

// ---------- messages ----------

export interface Toast {
  id: number
  kind: 'info' | 'error'
  text: string
  action?: { label: string; run(): void }
}
export const toasts = signal<Toast[]>([])
let toastId = 0
export const dropToast = (id: number): void => {
  toasts.value = toasts.value.filter((t) => t.id !== id)
}
export function toast(kind: Toast['kind'], text: string, action?: Toast['action']): void {
  const id = ++toastId
  toasts.value = [...toasts.value.filter((t) => t.text !== text).slice(-2), { id, kind, text, ...(action ? { action } : {}) }]
  setTimeout(() => dropToast(id), kind === 'error' ? 12000 : 5000)
}

/** Electron wraps errors from the main process in its own text; show only ours. */
export const messageOf = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '')
export const failed = (what: string) => (err: unknown): void => toast('error', `${what} ${messageOf(err)}`)

// ---------- names ----------

/** "Wed 23 Dec, 16:11" says more than a folder name */
export const dateOf = (createdAt: string): string =>
  new Date(createdAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export const dayOf = (at: string): string => new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

// ---------- library ----------

export async function refreshLibrary(): Promise<void> {
  try {
    const [all, broken] = await Promise.all([api.listRecordings(), api.listRecoverable()])
    library.value = all
    recoverable.value = broken
  } catch (e) {
    library.value ??= []
    failed('Could not read your recordings.')(e)
  }
}

export async function refreshPlans(): Promise<void> {
  try {
    plans.value = await api.plans()
  } catch (e) {
    failed('Could not read your planned videos.')(e)
  }
}

export async function openEditor(dir: string, forVoiceover = false): Promise<void> {
  if (opening.value) return
  opening.value = dir
  try {
    const load = await api.loadRecording(dir)
    const session = new EditorSession(dir, load)
    if (forVoiceover) {
      session.panel.value = 'audio'
      session.openVoiceover = true
    }
    editor.value = session
  } catch (e) {
    failed('Could not open this recording.')(e)
  } finally {
    opening.value = null
  }
}

/** how far a video from somewhere else is, 0..1; null = none is being imported */
export const importing = signal<number | null>(null)
export async function importVideo(forVoiceover = false): Promise<void> {
  if (importing.value !== null) return
  importing.value = 0
  try {
    const dir = await api.importVideo()
    await refreshLibrary()
    if (!dir) return
    // straight to it, unless the user went on to something else
    if (!editor.value && recorder.value.phase === 'pick') await openEditor(dir, forVoiceover)
    else toast('info', 'The video is with your recordings.', { label: 'Open it', run: () => void showRecording({ dir }) })
  } catch (e) {
    failed('Could not import the video.')(e)
  } finally {
    importing.value = null
  }
}

export async function closeEditor(): Promise<void> {
  const session = editor.value
  if (!session) return
  await session.leave()
  editor.value = null
  await refreshLibrary()
}

/** Go to a recording, whatever is open now, and to a moment of it. */
export async function showRecording({ dir, at }: { dir: string; at?: number }): Promise<void> {
  if (editor.value?.dir !== dir) {
    await closeEditor()
    await openEditor(dir)
  }
  if (at === undefined || editor.value?.dir !== dir) return
  const { player } = editor.value
  const stop = player.subscribe((p) => {
    if (!p) return // still opening
    p.pause()
    p.seekMoment(at)
    queueMicrotask(() => stop())
  })
}

/** while playing the playhead changes with every picture; this often is enough */
const FOCUS_MS = 200
function reportFocus(): void {
  let timer: number | null = null
  effect(() => {
    const now = editor.value
    if (!now) return
    // Subscribe to the focus-relevant signals without building a throwaway EditorFocus object at 60 fps
    void now.time.value
    void now.playing.value
    void now.selection.value
    void now.selectedZoom.value
    void now.selectedView.value
    void now.selectedOverlay.value
    void now.selectedText.value
    void now.selectedMark.value
    timer ??= window.setTimeout(() => {
      timer = null
      const cur = editor.peek()
      if (cur) api.editorFocus(untracked(() => cur.focus()))
    }, FOCUS_MS)
  })
}

// ---------- recording ----------

const dispatch = (action: UiAction): void => {
  recorder.value = reduceUi(recorder.value, action)
}

let devicesLoaded = false
/** Ask Chromium for camera/mic device names only when needed (avoids spawning the 56 MB video_capture process at startup). */
export async function refreshDevices(): Promise<void> {
  if (!devicesLoaded) {
    devicesLoaded = true
    navigator.mediaDevices.addEventListener('devicechange', () => {
      void refreshDevices()
    })
  }
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
  // "default" and "communications" are aliases of devices that are listed anyway
  const real = devices.filter((d) => d.deviceId && !['default', 'communications'].includes(d.deviceId))
  mics.value = real.filter((d) => d.kind === 'audioinput')
  webcams.value = real.filter((d) => d.kind === 'videoinput')
}

/** `pictures`: also what each one looks like, for choosing between them; the names are there long before. */
export async function refreshSources(pictures = false): Promise<void> {
  const { webcam, micId: savedMic, webcamId: savedCam } = recorder.value
  const needDevices = devicesLoaded || webcam || savedMic !== null || savedCam !== null
  const devicesPromise = needDevices ? refreshDevices() : Promise.resolve()
  const take = (list: CaptureSource[]): void => {
    const known = new Map(sources.value?.map((s) => [s.id, s]))
    sources.value = list.map((s) => ({ ...s, thumbnail: s.thumbnail ?? known.get(s.id)?.thumbnail, icon: s.icon ?? known.get(s.id)?.icon }))
    // one press on record should be enough, so something is always chosen
    if (source.value && source.value.id !== recorder.value.sourceId) dispatch({ type: 'selectSource', id: source.value.id })
  }
  const sourcesPromise = (async () => {
    try {
      take(await api.listSources(false))
      if (pictures) take(await api.listSources(true))
    } catch (e) {
      sources.value ??= []
      failed('Could not list your screens.')(e)
    }
  })()
  await Promise.all([devicesPromise, sourcesPromise])
}

/** Drop source-picker JPEG thumbnails once the picker closes so they do not linger in renderer RAM. */
export function clearSourceThumbnails(): void {
  if (!sources.value?.some((s) => s.thumbnail)) return
  sources.value = sources.value.map(({ thumbnail: _t, ...rest }) => rest)
}

export const remember = (change: Partial<AppSettings>): void => {
  void api.saveSettings(change).then((s) => (settings.value = s), failed('Could not save this setting.'))
}
export const chooseSource = (id: string): void => {
  dispatch({ type: 'selectSource', id })
  // a part belongs to the screen it was drawn on
  remember({ sourceId: id, part: null })
  choosingPart.value = false
  // without the camera nothing would be left
  if (id === CAMERA_SOURCE.id && !recorder.value.webcam) toggleInput('webcam')
}
export const toggleInput = (field: 'mic' | 'systemAudio' | 'webcam'): void => {
  const screen = sources.value?.[0]
  if (field === 'webcam' && recorder.value.webcam && source.value?.kind === 'camera' && screen) chooseSource(screen.id)
  dispatch({ type: 'toggle', field })
  remember({ [field]: recorder.value[field] })
}
export const chooseDevice = (field: 'mic' | 'webcam', id: string | null): void => {
  dispatch({ type: 'device', field, id })
  if (!recorder.value[field]) dispatch({ type: 'toggle', field })
  remember({ [field]: true, [`${field}Id`]: id })
}

/** the devices a recording would use; one that was unplugged falls back to the default */
export const micId = computed(() => mics.value.find((d) => d.deviceId === recorder.value.micId)?.deviceId ?? null)
export const webcamId = computed(() => webcams.value.find((d) => d.deviceId === recorder.value.webcamId)?.deviceId ?? null)

export async function startRecording(): Promise<void> {
  const from = source.value
  if (!from || recorder.value.phase === 'countdown' || recorder.value.phase === 'recording') return
  const { thumbnail: _t, icon: _i, ...plain } = from
  const { mic, systemAudio } = recorder.value
  const webcam = recorder.value.webcam || from.kind === 'camera'
  const chosenWebcam = webcams.value.find((d) => d.deviceId === webcamId.value) ?? null
  try {
    await api.startRecording({
      source: part.value ? { ...plain, part: part.value } : plain, mic, systemAudio, webcam, autoZoom: settings.value?.autoZoom !== false, autoViews: settings.value?.autoViews !== false,
      motion: settings.value?.motion ?? {},
      ...(micId.value ? { micId: micId.value } : {}),
      ...(webcamId.value ? { webcamId: webcamId.value, ...(chosenWebcam?.label ? { webcamLabel: chosenWebcam.label } : {}) } : {})
    })
  } catch (e) {
    failed('The recording did not start.')(e)
  }
}

// ---------- the window for OBS ----------

export const stream = signal<StreamStatus>({ phase: 'off' })

export async function startStream(): Promise<void> {
  const from = source.value
  if (!from || from.kind === 'camera' || part.value || stream.value.phase !== 'off') return
  const { thumbnail: _t, icon: _i, ...plain } = from
  await api.startStream(plain, recorder.value.webcam ? (webcamId.value ?? 'default') : null).catch(failed('The window for OBS did not open.'))
}

function onStream(s: StreamStatus): void {
  stream.value = s
  if (s.phase === 'on') clearSourceThumbnails()
  if (s.error) toast('error', `The window for OBS was closed. ${s.error}`)
}

/** Asking comes first in a new recording. For users who want that, the AI begins without being asked. */
async function firstCut(dir: string): Promise<void> {
  const session = editor.value
  if (session?.dir !== dir || stream.value.phase !== 'off' || (await refreshAssistants()).length === 0) return
  session.panel.value = 'ask'
  if (!settings.value?.editNew) return
  await session.ask(FIRST_CUT.wish, FIRST_CUT.name)
}

function onRecorder(action: UiAction): void {
  dispatch(action)
  if (action.type === 'started') {
    recordingSince.value = Date.now()
    page.value = 'record'
  }
  if (action.type === 'stopped') void openEditor(action.dir).then(() => firstCut(action.dir)) // straight to the result: that is the point of the app
  if (action.type === 'fail') {
    toast('error', action.message)
    dispatch({ type: 'reset' })
    void refreshLibrary()
  }
}
export const recordingSince = signal(0)

// ---------- updates ----------

export const updateStatus = signal<UpdateStatus>({ phase: 'idle', source: null })
let announcedUpdateVersion: string | null = null

export const installReadyUpdate = (): Promise<void> =>
  api.installUpdate().catch(failed('Could not start the update.'))

function onUpdateStatus(next: UpdateStatus): void {
  updateStatus.value = next
  if (next.phase === 'ready' && announcedUpdateVersion !== next.version) {
    announcedUpdateVersion = next.version
    toast('info', `Zoomies ${next.version} is ready.`, {
      label: 'Restart to update',
      run: () => void installReadyUpdate()
    })
  }
}

// ---------- export ----------

export interface ExportState {
  dir: string
  title: string
  status: 'working' | 'done' | 'error'
  done: number
  total: number
  startedAt: number
  result?: ExportResult
  error?: string
}
export const exporting = signal<ExportState | null>(null)
/** picture of the frame being exported */
export const exportPicture = signal<string | null>(null)
export const exportOpen = signal(false)

const showPicture = (jpeg: Uint8Array | undefined): void => {
  const old = exportPicture.value
  exportPicture.value = jpeg ? URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })) : null
  // the image element may still be reading it
  if (old) setTimeout(() => URL.revokeObjectURL(old), 2000)
}

export async function startExport(session: EditorSession, options: ExportOptions): Promise<void> {
  if (exporting.value?.status === 'working') return
  const { dir } = session
  session.player.value?.pause() // leave the computer's power to the export
  await session.flush()
  const base = { dir, title: session.title.value, done: 0, total: 0, startedAt: Date.now() }
  exporting.value = { ...base, status: 'working' }
  showPicture(undefined)
  try {
    const result = await api.exportVideo(dir, options)
    exporting.value = { ...base, status: 'done', result }
    if (!exportOpen.value) toast('info', `“${base.title}” is ready.`, { label: 'Show in folder', run: () => void api.revealInFolder(result.outPath) })
  } catch (e) {
    const error = messageOf(e)
    exporting.value = /cancel/i.test(error) ? null : { ...base, status: 'error', error }
    if (exporting.value && !exportOpen.value) toast('error', `The export did not work. ${error}`)
  }
}

// ---------- start ----------

export async function boot(): Promise<void> {
  api.onRecorder(onRecorder)
  api.onStream(onStream)
  api.onImportProgress((part) => {
    if (importing.value !== null) importing.value = part
  })
  api.onProjectChanged(({ dir, project, note }) => {
    const session = editor.value
    if (session?.dir !== dir) return
    if (!project) toast('error', 'Another program left changes that Zoomies cannot read. Your video is as it was.')
    else if (session.takeOver(project) && !session.asking.value) toast('info', `${note ?? 'Changed by another program'}.`, { label: 'Undo', run: () => session.undo() })
  })
  api.onAssistant(({ dir, doing }) => {
    if (editor.value?.dir === dir) editor.value.nowDoing(doing)
  })
  api.onShowRecording((show) => void showRecording(show))
  reportFocus()
  api.onSettings((s) => (settings.value = s))
  api.onAgentNote(({ message, file }) => toast('info', message, file ? { label: 'Show in folder', run: () => void api.revealInFolder(file) } : undefined))
  void api.streamStatus().then((s) => (stream.value = s))
  api.onExportProgress((p) => {
    const now = exporting.value
    if (now?.status !== 'working' || now.dir !== p.dir) return
    exporting.value = { ...now, done: p.done, total: p.total }
    if (p.picture) showPicture(p.picture)
  })
  api.onCaptionProgress((p) => {
    if (editor.value?.captioning.value) editor.value.captioning.value = p
  })
  api.onUpdateStatus(onUpdateStatus)
  void api.getUpdateStatus().then(onUpdateStatus)
  document.addEventListener('visibilitychange', () => (windowActive.value = document.visibilityState === 'visible'))
  api.onPlans((list) => (plans.value = list))
  void api.plans().then((list) => (plans.value = list), failed('Could not read your planned videos.'))
  api.onTopics((t) => (topics.value = t))
  void api.topics().then((t) => (topics.value = t), failed('Could not read your topics.'))
  void refreshAssistants().catch(() => undefined)
  try {
    const s = await api.getSettings()
    settings.value = s
    const { mic, systemAudio, webcam } = s
    recorder.value = { ...recorder.value, mic, systemAudio, webcam, micId: s.micId, webcamId: s.webcamId, sourceId: s.sourceId }
  } catch (e) {
    failed('Could not read the settings.')(e)
  }
  await Promise.all([refreshSources(), refreshLibrary()])
}
