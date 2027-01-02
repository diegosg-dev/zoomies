import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, powerSaveBlocker, screen, shell } from 'electron'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { voiceWish, type VoiceWish } from '../shared/audio/voice'
import { voiceSound } from '../shared/audio/voiceFile'
import type { CaptureSource } from '../shared/capture/capture'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import { MISTAKE_KEYS, TOPIC_KEYS, VIEW_KEYS, ZOOM_KEYS, type TopicKey, type CaptionProgress, type EditorFocus, type ExportOptions, type ExportResult, type LiveState, type RecordingMedia, type ViewKey, type ZoomKey } from '../shared/ipc'
import type { LiveInput } from '../shared/planner/liveCamera'
import { VIEWS, type ProjectFile, type SceneView, type TimeRange } from '../shared/recording/types'
import { findRecoverableRecordings, RecorderSession, recoverRecording } from '../shared/recorder/session'
import { readRecordingMeta, RECORDING_FILES, type RecordingMeta } from '../shared/recording/io'
import { sanitizeCaptions, sanitizeProject } from '../shared/recording/project'
import { shortOf } from '../shared/edit/short'
import { importVideo, IMPORT_TYPES } from './importVideo'
import { saveTake } from './narration'
import { makeShort, makeVersion } from './shorts'
import { AI_FILES, requestFor } from '../shared/ai/guide'
import { overviewOf } from '../shared/ai/overview'
import { activeAssistant } from '../shared/ai/assistant'
import { Assistant } from './agent/assistant'
import { AgentPipe } from './agent/pipe'
import { AgentService } from './agent/service'
import { commandPath, connectAgy, connectClaude, mcpConfig, writeCommand, type Launch } from './agent/setup'
import { captionsDownloadBytes, makeCaptions } from './captions'
import { capturable, createCaptureBackend, displayOf, placeOf, resolveTarget, sourcePicture } from './capture/backend'
import { LivePictures } from './capture/livePictures'
import { captureEncoder } from './capture/screenRecorder'
import { windowsApi } from './capture/windowsApi'
import { Effort } from './effort'
import { EngineClient, type RenderProgress } from './engineClient'
import { cutsOf, exportFormat, exportVideo, levelsOf, savePicture, soundsOf, takePicture, waitsOf } from './exporter'
import { adoptBackground, IMAGE_TYPES, library, makePoster, noteExport, replaceFile, savePoster } from './library'
import { adoptMedia, OVERLAY_TYPES } from './adoptMedia'
import { Styles } from './styles'
import { nextPlan, type PlanChange } from '../shared/plans'
import { VideoPlans } from './plans'
import { holdWhile, isOn, Shield } from './shield'
import { TopicList } from './topics'
import { parseTopics } from '../shared/recorder/topics'
import { applyStyle } from '../shared/recording/styles'
import { withNewCaptions } from '../shared/captions/captions'
import { ProjectFileWatch, rescueProject } from './projectFile'
import { mediaFolderUrl, mediaUrlFor, registerMediaScheme, serveMedia } from './media'
import { Aim, Countdown, Hud, LiveView, OWN_WINDOWS } from './overlays'
import { RecordingController, type RecordingRequest } from './recording'
import { SettingsStore } from './settings'
import { disposeNativeHelper, nativeHelper } from './nativeHelper'
import { StreamWindow } from './stream/streamWindow'
import { Updater, updateSourceOr } from './updater'

// the name Windows knows it by: one taskbar button, shared with the installed shortcut
app.setAppUserModelId('app.zoomies.desktop')
// The window for OBS sits behind all others and has to be drawn all the same. Disable
// unused browser subsystems, out-of-process audio service, and HTTP cache so Chromium stays light on low-RAM PCs.
app.commandLine.appendSwitch(
  'disable-features',
  'CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,BackForwardCache,MediaRouter,OptimizationHints,Translate,AudioServiceOutOfProcess,GlobalMediaControls,AutofillServerCommunication'
)
// Zoomies' windows load nothing from the internet, so networking needs no process of its own.
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')
app.commandLine.appendSwitch('disable-http-cache')
app.commandLine.appendSwitch('disk-cache-size', '1')
app.commandLine.appendSwitch('media-cache-size', '1')
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.commandLine.appendSwitch('gpu-program-cache-size-kb', '1024')
app.commandLine.appendSwitch('force-gpu-mem-available-mb', '96')
app.commandLine.appendSwitch('disable-gpu-rasterization')
app.commandLine.appendSwitch('num-raster-threads', '1')
app.commandLine.appendSwitch('disable-software-rasterizer')
app.commandLine.appendSwitch('js-flags', '--optimize-for-size')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
if (totalmem() <= 8.5 * 1024 ** 3) app.commandLine.appendSwitch('renderer-process-limit', '4')

// a second copy would fight over the shortcut, the microphone and the recordings folder
if (!app.requestSingleInstanceLock()) app.exit(0)

registerMediaScheme()

const recordingsRoot = resolve(process.env.ZOOMIES_RECORDINGS_DIR ?? join(app.getPath('userData'), 'recordings'))
const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), {
  countdown: 3,
  autoZoom: true,
  autoViews: true,
  motion: {},
  styles: [],
  usualStyle: null,
  preferences: [],
  language: null,
  editNew: false,
  assistant: null,
  liveView: true,
  exportsFolder: resolve(process.env.ZOOMIES_EXPORTS_DIR ?? join(app.getPath('videos'), 'Zoomies')),
  mic: true,
  systemAudio: process.platform === 'win32', // offered by Windows only
  webcam: false,
  micId: null,
  webcamId: null,
  sourceId: null,
  updateSource: null,
  autoUpdate: true
})
declare const __BUILD_FOLDER__: string | null
/** videos made since the app was started; windows may ask for these and no other files */
const exported = new Set<string>()
const styles = new Styles(settings, join(app.getPath('userData'), 'styles'))
const topics = new TopicList(join(app.getPath('userData'), 'topics.txt'), (text) => win?.webContents.send('topics:changed', text))
const plans = new VideoPlans(join(app.getPath('userData'), 'plans.json'), (list) => win?.webContents.send('plans:changed', list))
const STOP_SHORTCUT = 'CommandOrControl+Shift+X'

const isInside = (root: string, abs: string): boolean => abs === root || abs.startsWith(root + sep)

/** Resolve a path sent by a window, refusing anything outside the recordings folder. */
const insideRecordings = (p: string): string => {
  const abs = resolve(p)
  if (!isInside(recordingsRoot, abs)) throw new Error('path outside the recordings folder')
  return abs
}

type Page = 'renderer' | 'engine' | 'hud' | 'countdown' | 'liveView' | 'aim' | 'stream'
const page = (win: BrowserWindow, name: Page): Promise<void> =>
  process.env.ELECTRON_RENDERER_URL
    ? win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${name}/index.html`)
    : win.loadFile(join(__dirname, `../renderer/${name}/index.html`))

let win: BrowserWindow | null = null
/** when the user last came back to Zoomies during a recording */
let returnedAt: number | null = null

const busyWithApp = (): boolean => (win?.isFocused() ?? false) || hud.hoveredSince !== null || liveView.hovered

const engine = new EngineClient((w) => page(w, 'engine'))
const session = new RecorderSession({
  recorderFactory: () => backend.createRecorder(),
  recordingsRoot
})
const backend = createCaptureBackend({
  get ffmpeg() {
    return resolveFfmpegPath()
  },
  engine,
  // wheel and clicks while aiming are meant for the zoom
  busyWithApp: () => busyWithApp() || aim.active,
  onInput: (e) => {
    // reaching for Zoomies' own buttons is not part of what is filmed
    if (e.type === 'active' || e.type === 'scroll' || e.type === 'window' || !busyWithApp()) recording.input(e)
  },
  isOwnWindow: (name) => OWN_WINDOWS.includes(name),
  onEnded: () => void recording.stop()
})
const hud = new Hud(
  page,
  (action) => {
    // while live, zooms and views are the stream's, and the recording hears of them from there
    if (stream.active && action === 'zoom') stream.toggleZoom()
    else if (stream.active && views.includes(action)) stream.pressView(action as SceneView)
    else recording.act(action)
  },
  (url) => void shell.openExternal(url).catch((e) => console.error('opening a link:', e)),
  (text) => clipboard.writeText(text),
  (index) => recording.jumpTopic(index),
  (topic, index) => recording.togglePoint(topic, index)
)
const liveView = new LiveView(page, {
  onPause: () => recording.act('pause'),
  onPoint: (topic, index) => recording.togglePoint(topic, index),
  onHudTopics: (show) => hud.showCard(show),
  onConfigure: (presenter) => {
    try {
      const saved = settings.save({ presenter })
      win?.webContents.send('settings:changed', saved)
    } catch (error) {
      console.error('Saving presenter settings:', error)
    }
  },
  onHold: (zoom) => recording.holdZoom(zoom),
  onZoomBy: (steps, at) => recording.zoomBy(steps, at, true),
  onLevel: (zoom) => recording.setLevel(zoom),
  onFollow: (on) => recording.setFollow(on),
  onAutoZoom: (on) => recording.setAutoZoom(on),
  onSpeed: (speed) => recording.setSpeed(speed),
  onView: (view) => recording.act(view),
  onTopicStep: (key) => recording.act(key),
  onTopicJump: (index) => recording.jumpTopic(index),
  onTopicLink: (url) => void shell.openExternal(url).catch((e) => console.error('opening a link:', e)),
  onTopicCopy: (text) => clipboard.writeText(text)
})
/** running pictures, by the window that shows them */
const pictures = new Map<Electron.WebContents, LivePictures>()
const stopPictures = (of: Electron.WebContents): void => {
  pictures.get(of)?.stop()
  pictures.delete(of)
}
/** keeps the main window out of recordings, streams and the preview; at any other time the user can take screenshots of it */
const shield = new Shield((on) => {
  if (win && !win.isDestroyed()) win.setContentProtection(on)
})
const shieldRecording = holdWhile(shield)
const shieldStream = holdWhile(shield)
/** Zoomies would see itself in a picture of this source, and in that picture again, without end. */
const showsUs = (id: string): boolean => {
  const display = screen.getAllDisplays().find((d) => `screen:${d.id}` === id)
  return !!win && !!display && isOn(win.getBounds(), display.bounds)
}
/** what the start screen shows. `still`: Zoomies is on that screen, so it hides for one picture instead of all the time */
let preview: { id: string; still: boolean; at: number } | null = null
const STILL_FOR_MS = 2000
const showPreview = (id: string): void => {
  if (!win) return
  const to = win.webContents
  stopPictures(to)
  const still = showsUs(id)
  preview = { id, still, at: Date.now() }
  const hidden = still ? shield.hold() : null
  const source = { id, kind: id.startsWith('screen:') ? 'screen' as const : 'window' as const }
  let area: ((hwnd: string) => unknown) | null = null
  if (process.platform === 'win32') void windowsApi().then((api) => (area = api.windowArea))
  pictures.set(to, new LivePictures({
    ffmpeg: resolveFfmpegPath,
    target: async () => {
      await hidden?.settled
      return (await resolveTarget(source)).target
    },
    visible: ({ hwnd }) => !hwnd || !area || area(hwnd) !== null,
    to,
    preview: true,
    once: still,
    onStopped: hidden?.release
  }))
}
/** The user came back, or moved Zoomies to another screen. */
const renewPreview = (): void => {
  // after an end the window asks again by itself, or gets single pictures
  if (!win || win.isMinimized() || !preview || pictures.get(win.webContents)?.ended) return
  const still = showsUs(preview.id)
  if (still !== preview.still || (still && Date.now() - preview.at > STILL_FOR_MS)) showPreview(preview.id)
}
let filmed: RecordingRequest['source'] | null = null
const aim = new Aim(page, (a) => (stream.active ? stream.aimed(a) : recording.aimed(a)), () => stream.camera ?? recording.camera)
const views: readonly string[] = VIEWS
const aiming = {
  async open(source: CaptureSource, state: LiveState): Promise<void> {
    if (process.platform === 'win32') await aim.open(await placeOf(source), await windowsApi(), state)
  },
  update: (s: LiveState) => aim.update(s),
  input: (e: LiveInput) => aim.input(e),
  wheel: (steps: number, x: number, y: number) => aim.wheelFallback(steps, x, y),
  close: () => aim.close()
}
/** Keys that work in every program, for as long as there is something for them to do. */
const everywhere = <K extends string>(keys: Record<K, string>) => (cb: ((key: K) => void) | null): void => {
  for (const key of Object.keys(keys) as K[]) {
    const shortcut = keys[key]
    globalShortcut.unregister(shortcut)
    if (cb && !globalShortcut.register(shortcut, () => cb(key))) console.error(`${shortcut} is taken by another program`)
  }
}
const onZoomKey = everywhere<ZoomKey>(ZOOM_KEYS)
const onViewKey = everywhere<ViewKey>(VIEW_KEYS)
const onTopicKey = everywhere<TopicKey>(TOPIC_KEYS)
const onMistakeKey = everywhere<'mistake'>(MISTAKE_KEYS)
const effort = new Effort({
  stayAwake() {
    const id = powerSaveBlocker.start('prevent-display-sleep') // a dark screen cannot be filmed
    return () => powerSaveBlocker.stop(id)
  },
  processes: () => app.getAppMetrics().map((m) => m.pid)
})
/** the editor is playing a recording */
let playing = false
const adjustEffort = (): void => effort.set(stream.status.phase === 'on' || recording.running || playing)
/** running native WASAPI mic meter on Windows */
let stopNativeMic: (() => void) | null = null
const stopMicMeter = (): void => {
  stopNativeMic?.()
  stopNativeMic = null
}
const stream = new StreamWindow({
  load: (w) => page(w, 'stream'),
  ffmpeg: resolveFfmpegPath,
  onZoomKey,
  onViewKey,
  onZoom: (zoom) => recording.holdZoom(zoom),
  onView: (view) => recording.setView(view),
  aim: aiming,
  onStatus: (s) => {
    adjustEffort()
    shieldStream(s.phase !== 'off')
    if (s.phase !== 'off') stopMicMeter()
    if (s.phase === 'off') recording.leaderGone()
    // no export is possible while live, and the hidden window for it takes memory; a recording opens it again
    if (s.phase === 'on') {
      engine.rest()
      if (win && !win.isDestroyed()) {
        void win.webContents.session.clearCache()
        win.webContents.send('memory:trim')
      }
    }
    if (win && !win.isDestroyed()) win.webContents.send('stream:status', s)
  }
})
engine.onLevel = (value) => hud.level(value)
/** A new recording gets the look that the user chose for all of them. */
const dress = async (dir: string): Promise<void> => {
  const { usualStyle } = settings.get()
  if (!usualStyle) return
  const { project } = await readRecordingMeta(dir)
  const parts = await styles.for(usualStyle, dir)
  // a speed chosen for this recording counts more
  await projectFile.save(dir, applyStyle(project, project.motion ? { ...parts, motion: project.motion } : parts))
}
const recording = new RecordingController({
  session,
  hud: {
    open: async (d, s) => {
      await hud.open(d, s)
      adjustEffort()
    },
    update: (s) => hud.update(s),
    close: () => hud.close(),
    get hoveredSince() {
      return hud.hoveredSince
    }
  },
  countdown: new Countdown(page),
  live: {
    async open(display, request, state) {
      filmed = request.source
      const other = screen.getAllDisplays().find((d) => d.id !== display.id)
      if (other && settings.get().liveView && !stream.active) await liveView.open(other, async () => (request.source.part ? null : capturable(request.source.id)), { ...state, presenter: settings.get().presenter })
      adjustEffort()
    },
    update: (s) => liveView.update({ ...s, presenter: settings.get().presenter }),
    input: (e) => liveView.input(e),
    close: () => liveView.close()
  },
  // While live, these belong to the window for OBS
  aim: {
    open: async (request, state) => { if (!stream.active) await aiming.open(request.source, state) },
    update: (s) => { if (!stream.active) aim.update(s) },
    input: (e) => { if (!stream.active) aim.input(e) },
    close: () => { if (!stream.active) aim.close() }
  },
  onZoomKey: (cb) => { if (!stream.active) onZoomKey(cb) },
  onViewKey: (cb) => { if (!stream.active) onViewKey(cb) },
  topics: () => parseTopics(plans.begin() ?? topics.get()),
  onTopicKey,
  onMistakeKey,
  leader: () => stream.shown,
  displayOf: (r) => displayOf(r.source),
  countdownSec: () => settings.get().countdown,
  async finished(dir) {
    try {
      const title = await plans.finish(basename(dir))
      const { project } = await readRecordingMeta(dir)
      if (title && !project.title) await projectFile.save(dir, { ...project, title })
    } catch (e) {
      console.error('noting the recording for its plan:', e) // its look is still to come
    }
    await dress(dir)
  },
  onEscape: (cb) => {
    if (cb) globalShortcut.register('Escape', cb)
    else globalShortcut.unregister('Escape')
  },
  report: (action) => {
    // 'begin' comes before anything is captured, the others once nothing is any more
    if (action.type === 'begin') shieldRecording(true)
    else if (action.type === 'stopped' || action.type === 'fail' || action.type === 'reset') shieldRecording(false)
    adjustEffort()
    if (stream.active && (action.type === 'stopped' || action.type === 'fail')) engine.rest()
    win?.webContents.send('record:event', action)
  },
  stepAside: () => {
    returnedAt = null
    win?.minimize()
  },
  comeBack: () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  }
})

const projectFile = new ProjectFileWatch(
  (change) => {
    if (win && !win.isDestroyed()) win.webContents.send('project:changed', change)
  },
  async (dir, project) => {
    const meta = { ...(await readRecordingMeta(dir)), project }
    return overviewOf(meta, await cutsOf(resolveFfmpegPath(), dir, meta))
  }
)

const mediaOf = (dir: string, meta: RecordingMeta): RecordingMedia => {
  const url = (f: string | null): string | null => (f ? mediaUrlFor(join(dir, f)) : null)
  const { files } = meta.manifest
  return {
    folder: mediaFolderUrl(dir),
    video: url(files.video)!, micAudio: url(files.micAudio), systemAudio: url(files.systemAudio), webcam: url(files.webcam)
  }
}

const createWindow = (): void => {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#100f0e',
    title: 'Zoomies',
    show: false,
    // the app draws its own title bar; Windows adds its three buttons to it
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#100f0e', symbolColor: '#b3aca2', height: 47 },
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.setMenu(null)
  // titles would otherwise follow the page and break leaving Zoomies out of the source list
  win.on('page-title-updated', (e) => e.preventDefault())
  win.once('ready-to-show', () => win?.show())
  win.on('focus', () => {
    if (session.recording) returnedAt = Date.now()
    renewPreview()
  })
  win.on('moved', renewPreview)
  win.on('blur', () => (returnedAt = null))
  win.on('closed', () => {
    win = null
    app.quit()
  })
  void page(win, 'renderer')
}

app.on('second-instance', () => {
  if (win?.isMinimized()) win.restore()
  win?.focus()
})

app.whenReady().then(() => {
  serveMedia(insideRecordings)

  /** a finished video, and nothing else on the computer */
  const exportedFile = (path: unknown): string => {
    const abs = resolve(String(path))
    if (!exported.has(abs)) throw new Error('not a video made by Zoomies')
    return abs
  }
  /** a folder with a readable recording inside the recordings folder */
  const recordingAt = async (dir: string): Promise<{ dir: string; meta: RecordingMeta }> => {
    const safe = insideRecordings(dir)
    return { dir: safe, meta: await readRecordingMeta(safe) }
  }

  ipcMain.handle('sources:list', (_e, pictures: unknown) => (pictures === true ? shield.during(() => backend.listSources(true)) : backend.listSources(false)))
  ipcMain.on('pictures:watch', (e, id: unknown) => {
    const { sender } = e
    if (sender === win?.webContents) {
      if (typeof id === 'string') showPreview(id)
      return
    }
    stopPictures(sender)
    const source = liveView.owns(sender) ? filmed : null
    if (!source) return
    let area: ((hwnd: string) => unknown) | null = null
    if (process.platform === 'win32') void windowsApi().then((api) => (area = api.windowArea))
    pictures.set(sender, new LivePictures({
      ffmpeg: resolveFfmpegPath,
      target: async () => (await resolveTarget(source)).target,
      visible: ({ hwnd }) => !hwnd || !area || area(hwnd) !== null,
      to: sender,
      first: true
    }))
    sender.once('destroyed', () => stopPictures(sender))
  })
  ipcMain.on('pictures:seen', (e) => pictures.get(e.sender)?.seen())
  ipcMain.on('pictures:stop', (e) => {
    if (e.sender === win?.webContents) preview = null
    stopPictures(e.sender)
  })
  ipcMain.handle('sources:picture', (_e, id: string) => (showsUs(id) ? shield.during(() => sourcePicture(id)) : sourcePicture(id)))
  ipcMain.handle('mic:start', async (e) => {
    stopMicMeter()
    if (process.platform !== 'win32' || stream.active || recording.active) return false
    const helper = nativeHelper()
    if (!helper) return false
    try {
      const target = e.sender
      stopNativeMic = await helper.startMicMeter((level) => {
        if (!target.isDestroyed()) target.send('mic:level', level)
      })
      return true
    } catch {
      return false
    }
  })
  ipcMain.on('mic:stop', () => stopMicMeter())
  /** an export would take the power the stream needs */
  const notWhileStreaming = (): void => {
    if (stream.active) throw new Error('Close the window for OBS first.')
  }
  const probeEncoder = (): void => {
    try {
      void captureEncoder(resolveFfmpegPath())
    } catch (err) {
      console.error(err)
    }
  }
  // opened when the pointer goes for the button; until then, and after a while without work, it would only take memory
  ipcMain.on('record:soon', () => {
    engine.warmUp()
    probeEncoder()
  })
  ipcMain.handle('record:start', (_e, request: RecordingRequest) => {
    // while live, what is shown is what is recorded
    void recording.start(stream.source ? { ...request, source: stream.source } : request)
  })
  ipcMain.handle('stream:start', async (_e, source: CaptureSource, webcam: unknown) => {
    if (process.platform !== 'win32') throw new Error('This needs Windows.')
    if (recording.active) throw new Error('Finish the recording first.')
    if (exporting) throw new Error('Wait for the export to finish first.')
    const { autoZoom, motion } = settings.get()
    await stream.start(source, { autoZoom, motion, webcam: typeof webcam === 'string' ? webcam : null })
  })
  ipcMain.handle('stream:stop', () => stream.stop())
  ipcMain.handle('stream:view', (_e, view: unknown) => {
    if (views.includes(String(view))) stream.pressView(view as SceneView)
  })
  ipcMain.handle('stream:status', () => stream.status)
  ipcMain.handle('record:stop', (_e, viaButton: boolean) => void recording.stop(viaButton && returnedAt ? returnedAt : undefined))

  ipcMain.handle('recordings:list', async () => {
    const all = await library(recordingsRoot)
    for (const r of all.filter((x) => !x.poster)) await makePoster(resolveFfmpegPath(), r.dir, r.manifest)
    return all.every((r) => r.poster) ? all : library(recordingsRoot)
  })
  ipcMain.handle('recordings:recoverable', async () => {
    const all = await findRecoverableRecordings(recordingsRoot)
    return all.filter((r) => resolve(r.dir) !== session.activeDir) // the running one has not crashed
  })
  ipcMain.handle('recordings:recover', async (_e, dir: string) => {
    await recoverRecording(insideRecordings(dir), resolveFfmpegPath())
  })
  ipcMain.handle('recordings:rename', async (_e, dir: string, title: string) => {
    const r = await recordingAt(dir)
    await projectFile.save(r.dir, sanitizeProject({ ...r.meta.project, title: String(title) }))
  })
  ipcMain.handle('recordings:trash', async (_e, dir: string) => {
    const safe = insideRecordings(dir)
    if (safe === recordingsRoot || safe === session.activeDir) throw new Error('This recording cannot be deleted right now.')
    await shell.trashItem(safe)
  })
  ipcMain.handle('recordings:folder', (_e, dir: string) => shell.openPath(insideRecordings(dir)))
  ipcMain.handle('recordings:poster', async (_e, dir: string, jpeg: Uint8Array, videoSec: number) =>
    savePoster((await recordingAt(dir)).dir, jpeg, Number(videoSec))
  )

  ipcMain.handle('recording:load', async (_e, dir: string) => {
    await rescueProject(insideRecordings(dir))
    const r = await recordingAt(dir)
    await projectFile.open(r.dir, r.meta.project)
    return {
      meta: r.meta,
      media: mediaOf(r.dir, r.meta),
      cuts: await cutsOf(resolveFfmpegPath(), r.dir, r.meta),
      captionsDownloadBytes: captionsDownloadBytes(),
      aiWasHere: existsSync(join(r.dir, AI_FILES.left))
    }
  })
  ipcMain.handle('recording:voice', async (_e, dir: string, wish: Partial<VoiceWish> | undefined) => {
    const r = await recordingAt(insideRecordings(dir))
    const voice = await voiceSound(resolveFfmpegPath(), r.dir, r.meta, voiceWish(wish))
    return voice && { url: mediaUrlFor(join(r.dir, voice.file)), cleaned: voice.cleaned }
  })
  ipcMain.handle('recording:close', () => {
    assistant.forget(projectFile.openDir)
    projectFile.close()
    void win?.webContents.session.clearCache()
  })
  let focus: EditorFocus | null = null
  ipcMain.on('editor:focus', (e, now: EditorFocus) => {
    if (e.sender === win?.webContents) focus = now
  })
  ipcMain.on('preview:playing', (e, on: unknown) => {
    if (e.sender !== win?.webContents) return
    playing = on === true
    adjustEffort()
  })
  ipcMain.handle('project:ask-ai', async (_e, dir: string) => {
    const r = await recordingAt(dir)
    await projectFile.prepare(r.dir, r.meta.project, resolveFfmpegPath(), command)
    clipboard.writeText(requestFor(r.dir, command))
  })
  ipcMain.handle('project:save', async (_e, dir: string, project: unknown) => {
    const r = await recordingAt(dir)
    const clean = sanitizeProject(project)
    await projectFile.save(r.dir, clean)
    return clean
  })
  ipcMain.handle('project:waits', async (_e, dir: string) => {
    const r = await recordingAt(dir)
    return waitsOf(resolveFfmpegPath(), r.dir, r.meta)
  })
  ipcMain.handle('project:short', async (_e, dir: string, parts: TimeRange[], title: unknown) => {
    const r = await recordingAt(dir)
    return makeShort(recordingsRoot, r.dir, r.meta, sanitizeProject(shortOf(r.meta.project, parts, String(title))))
  })
  ipcMain.handle('project:version', async (_e, dir: string, title: unknown) => {
    const r = await recordingAt(dir)
    return makeVersion(recordingsRoot, r.dir, r.meta, String(title))
  })
  ipcMain.handle('project:picture', async (_e, dir: string, at: unknown) => {
    const r = await recordingAt(dir)
    const { jpeg } = await takePicture({ stills: (req) => engine.stills(req), media: mediaOf(r.dir, r.meta) }, r.meta, await cutsOf(resolveFfmpegPath(), r.dir, r.meta), Number(at))
    return keepPicture(r.meta, Number(at), jpeg)
  })
  ipcMain.handle('project:background', async (_e, dir: string) => {
    const r = await recordingAt(dir)
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Choose a background',
      properties: ['openFile'],
      filters: [{ name: 'Pictures', extensions: IMAGE_TYPES }]
    })
    return picked.filePaths[0] ? adoptBackground(r.dir, picked.filePaths[0]) : null
  })
  ipcMain.handle('project:overlay', async (_e, dir: string) => {
    const r = await recordingAt(dir)
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Choose a picture or video', properties: ['openFile'], filters: [{ name: 'Pictures and videos', extensions: OVERLAY_TYPES }]
    })
    return picked.filePaths[0] ? adoptMedia(resolveFfmpegPath(), r.dir, picked.filePaths[0]) : null
  })
  ipcMain.handle('styles:save', async (_e, dir: string, name: unknown) => {
    const r = await recordingAt(dir)
    await styles.save(String(name), r.dir, r.meta.project)
    return settings.get()
  })
  ipcMain.handle('styles:for', async (_e, dir: string, name: unknown) => styles.for(String(name), (await recordingAt(dir)).dir))
  ipcMain.handle('styles:remove', async (_e, name: unknown) => {
    await styles.remove(String(name))
    return settings.get()
  })
  ipcMain.handle('styles:usual', (_e, name: unknown) => {
    styles.setUsual(name === null ? null : String(name))
    return settings.get()
  })
  let listening = false
  /** one at a time: they share files in the recording's folder */
  const captionsFor = async (dir: string, meta: RecordingMeta, report: (p: CaptionProgress) => void, signal?: AbortSignal, language: string | null = null): Promise<ProjectFile> => {
    if (listening) throw new Error('Captions are already being made.')
    listening = true
    try {
      return await makeCaptions(resolveFfmpegPath(), dir, meta, report, signal, language ?? settings.get().language)
    } finally {
      listening = false
    }
  }
  ipcMain.handle('captions:transcribe', async (e, dir: string) => {
    const r = await recordingAt(dir)
    const report = (p: CaptionProgress): void => {
      if (!e.sender.isDestroyed()) e.sender.send('captions:progress', p)
    }
    const made = await captionsFor(r.dir, r.meta, report)
    // edits made in the meantime win over the project the captions started from
    const now = (await readRecordingMeta(r.dir)).project
    const project = withNewCaptions(now, made.captions!)
    await projectFile.save(r.dir, project)
    return project
  })

  const keepPicture = async ({ manifest, project }: RecordingMeta, at: number, jpeg: Uint8Array): Promise<string> => {
    const path = await savePicture(settings.get().exportsFolder, { createdAt: manifest.createdAt, title: project.title, aspect: project.aspect }, at, jpeg)
    exported.add(resolve(path))
    return path
  }
  let importing = false
  /** a recording out of a video from somewhere else */
  const bringIn = async (path: string, title: string | undefined, onProgress: (part: number) => void, signal?: AbortSignal): Promise<string> => {
    if (importing) throw new Error('Another video is still being imported.')
    importing = true
    try {
      const dir = await importVideo(resolveFfmpegPath(), recordingsRoot, path, { ...(title ? { title } : {}), onProgress, ...(signal ? { signal } : {}) })
      await dress(dir).catch((e) => console.error('the look of an imported video:', e))
      return dir
    } finally {
      importing = false
    }
  }
  let stopImport: AbortController | null = null
  ipcMain.handle('recordings:import', async (e) => {
    const picked = await dialog.showOpenDialog(win!, { title: 'Choose a video to edit', properties: ['openFile'], filters: [{ name: 'Videos', extensions: IMPORT_TYPES }] })
    const from = picked.filePaths[0]
    if (!from) return null
    const why = notWhileFilming()
    if (why) throw new Error(why)
    const stop = (stopImport = new AbortController())
    try {
      return await bringIn(from, undefined, (part) => {
        if (!e.sender.isDestroyed()) e.sender.send('recordings:import-progress', part)
      }, stop.signal)
    } catch (err) {
      if (stop.signal.aborted) return null
      throw err
    }
  })
  ipcMain.handle('recordings:import-stop', () => stopImport?.abort())
  let exporting = false
  const makeVideo = async (dir: string, options: ExportOptions, onProgress: RenderProgress): Promise<ExportResult> => {
    if (exporting) throw new Error('Another export is still running.')
    notWhileStreaming()
    exporting = true
    try {
      const r = await recordingAt(dir)
      const result = await exportVideo({
        ffmpeg: resolveFfmpegPath(),
        engine,
        dir: r.dir,
        folder: settings.get().exportsFolder,
        media: mediaOf(r.dir, r.meta),
        options,
        onProgress: (done, total, picture) => {
          onProgress(done, total, picture)
          win?.setProgressBar(done / total)
        }
      })
      exported.add(resolve(result.outPath))
      await noteExport(r.dir).catch((e) => console.error('library:', e))
      if (win && !win.isFocused()) win.flashFrame(true)
      return result
    } finally {
      exporting = false
      win?.setProgressBar(-1)
    }
  }
  ipcMain.handle('export:start', (e, dir: string, options: ExportOptions) =>
    makeVideo(dir, options, (done, total, picture) => {
      if (!e.sender.isDestroyed()) e.sender.send('export:progress', { dir, done, total, picture })
    })
  )
  ipcMain.handle('export:prepare', async (_e, dir: string, options: ExportOptions) => {
    // encoders would take computing power away from a recording
    if (exporting || session.recording || stream.active) return
    const { meta } = await recordingAt(dir)
    await engine.prepare({ ...exportFormat(meta, options), software: false })
  })
  ipcMain.handle('export:cancel', () => engine.cancelRender())
  ipcMain.handle('export:reveal', (_e, path: string) => shell.showItemInFolder(exportedFile(path)))
  ipcMain.handle('export:play', async (_e, path: string) => {
    const problem = await shell.openPath(exportedFile(path))
    if (problem) throw new Error(problem)
  })
  ipcMain.handle('topics:get', () => topics.get())
  ipcMain.handle('topics:save', (_e, text: unknown) => topics.save(String(text)))
  const takeDir = app.getPath('userData')
  ipcMain.handle('recording:narration', async (_e, dir: string, bytes: Uint8Array) =>
    saveTake((await recordingAt(dir)).dir, bytes))
  ipcMain.handle('plans:take', async (_e, id: string) => {
    const file = plans.get().plans.find((p) => p.id === id)?.take
    if (!file) throw new Error('No voice recording for this plan.')
    return new Uint8Array(await readFile(join(takeDir, file)))
  })
  ipcMain.handle('plans:setTake', async (_e, id: string | null, bytes: Uint8Array | null, title?: string) => {
    const file = bytes === null ? null : await saveTake(takeDir, bytes)
    try {
      if (id !== null) {
        const { list, old } = await plans.setTake(id, file)
        if (old) await rm(join(takeDir, old), { force: true }).catch(() => undefined)
        return list
      }
      if (!file) throw new Error('Record a take first.')
      return await plans.createWithTake(String(title ?? ''), file)
    } catch (e) {
      if (file) await rm(join(takeDir, file), { force: true }).catch(() => undefined)
      throw e
    }
  })
  ipcMain.handle('plans:get', () => plans.get())
  ipcMain.handle('plans:change', async (_e, ask: PlanChange) => (await plans.change(ask, null)).list)
  ipcMain.handle('text:copy', (_e, text: unknown) => clipboard.writeText(String(text).slice(0, 20000)))
  ipcMain.handle('link:open', async (_e, url: unknown) => {
    // it comes out of a plan, and an AI program may have written that
    if (!/^https?:\/\//i.test(String(url))) throw new Error('Only web pages can be opened.')
    await shell.openExternal(String(url))
  })
  ipcMain.on('export:drag', (e, path: string) => {
    e.sender.startDrag({ file: exportedFile(path), icon: nativeImage.createFromPath(join(__dirname, '../../assets/icon.png')).resize({ width: 64 }) })
  })

  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:save', (_e, change: unknown) => {
    // the folder is only ever set through its dialog, and styles through their own calls
    const { exportsFolder: _, styles: _styles, usualStyle: _usual, ...rest } = (change ?? {}) as Record<string, unknown>
    const prev = settings.get().updateSource
    const saved = settings.save(rest)
    if (saved.updateSource !== prev) updater.syncSource()
    return saved
  })
  ipcMain.handle('settings:exports-folder', async () => {
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Where should finished videos go?',
      defaultPath: settings.get().exportsFolder,
      properties: ['openDirectory', 'createDirectory']
    })
    return picked.filePaths[0] ? settings.save({ exportsFolder: picked.filePaths[0] }) : settings.get()
  })

  // ---------- AI programs ----------
  const launch: Launch = { exe: process.execPath, script: join(__dirname, 'cli.js'), home: app.getPath('userData') }
  const command = commandPath(launch.home)
  const assistant = new Assistant(launch)
  const named = async (name: string): Promise<{ dir: string; meta: RecordingMeta }> => {
    // a plain name: nothing that leads anywhere else
    const dir = join(recordingsRoot, name)
    if (!/^[\w-]+$/.test(name) || !existsSync(join(dir, RECORDING_FILES.manifest))) throw new Error(`There is no recording "${name}". list_recordings has them all.`)
    if (dir === session.activeDir) throw new Error('This one is still being recorded.')
    await rescueProject(dir)
    return recordingAt(dir)
  }
  const send = (channel: string, value: unknown): void => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, value)
  }
  const notWhileFilming = (): string | null =>
    recording.active ? 'The user is recording right now. Wait until that is over.' : stream.active ? 'The user is live right now. Wait until that is over.' : null
  const updateCacheDir = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'zoomies-updater')
    : join(app.getPath('userData'), 'updater')
  const automatedRun = process.argv.some((a) => a.startsWith('--remote-debugging-port')) || !!process.env.ZOOMIES_NO_AUTO_UPDATE
  const updater = new Updater({
    currentVersion: app.getVersion(),
    cacheDir: updateCacheDir,
    getSource: () => process.env.ZOOMIES_UPDATE_SOURCE ?? updateSourceOr(settings.get().updateSource, __BUILD_FOLDER__),
    canInstall: () => notWhileFilming() ?? (exporting ? 'Wait for the export to finish before updating.' : null),
    autoInstallOnQuit: () => app.isPackaged && !automatedRun && settings.get().autoUpdate,
    quit: () => app.quit(),
    onStatus: (s) => send('update:status', s)
  })
  ipcMain.handle('update:status', () => updater.status)
  ipcMain.handle('update:check', () => updater.check(true))
  ipcMain.handle('update:install', () => updater.installNow())
  app.on('will-quit', () => updater.onWillQuit())
  void updater.cleanCache()
  if (app.isPackaged && !automatedRun && settings.get().autoUpdate) {
    setTimeout(() => void updater.check(false), 4000)
  }
  const agent = new AgentService({
    recordings: () => library(recordingsRoot),
    openDir: () => projectFile.openDir,
    focus: () => (focus && focus.dir === projectFile.openDir ? focus : null),
    read: named,
    async show(dir, at) {
      const why = notWhileFilming()
      if (why) throw new Error(why)
      send('agent:show', { dir, at })
      for (let i = 0; i < 100 && projectFile.openDir !== dir; i++) await new Promise((r) => setTimeout(r, 100))
      if (projectFile.openDir !== dir) throw new Error('Zoomies could not open it.')
    },
    silences: (dir, meta) => cutsOf(resolveFfmpegPath(), dir, meta),
    sounds: (dir, meta) => soundsOf(resolveFfmpegPath(), dir, meta),
    levels: (dir, meta) => levelsOf(resolveFfmpegPath(), dir, meta),
    said: async (dir) => sanitizeCaptions((JSON.parse(await readFile(join(dir, RECORDING_FILES.project), 'utf8')) as Partial<ProjectFile>).captions)?.segments ?? null,
    waits: (dir, meta) => waitsOf(resolveFfmpegPath(), dir, meta),
    makeShort: (dir, meta, project) => makeShort(recordingsRoot, dir, meta, project),
    makeVersion: (dir, meta, title) => makeVersion(recordingsRoot, dir, meta, title),
    importVideo: bringIn,
    savePicture: keepPicture,
    change: (dir, act, note) => projectFile.change(dir, act, note),
    media: mediaOf,
    stills: (req) => engine.stills(req),
    busy: notWhileFilming,
    adopt: (dir, path) => adoptMedia(resolveFfmpegPath(), dir, path),
    forget: (dir, file) => rm(join(dir, file), { force: true }),
    plans: () => plans.get(),
    changePlans: (ask, by) => plans.change(ask, by),
    topics: () => (nextPlan(plans.get()) ?? { topics: topics.get() }).topics,
    async saveTopics(text) {
      const plan = nextPlan(plans.get())
      if (plan) await plans.change({ change: [{ id: plan.id, topics: text }] }, null)
      else await topics.save(text)
    },
    preferences: () => settings.get().preferences,
    savePreferences: (preferences) => send('settings:changed', settings.save({ preferences })),
    styles: () => styles.names,
    style: (dir, name) => styles.for(name, dir),
    usualStyle: () => settings.get().usualStyle,
    async saveStyle(dir, meta, name) {
      await styles.save(name, dir, meta.project)
      send('settings:changed', settings.get())
    },
    setUsualStyle(name) {
      styles.setUsual(name)
      send('settings:changed', settings.get())
    },
    async removeStyle(name) {
      await styles.remove(name)
      send('settings:changed', settings.get())
    },
    captionsDownloadBytes,
    captions: captionsFor,
    cancelExport: () => engine.cancelRender(),
    undoSteps: async (dir) => JSON.parse(await readFile(join(dir, AI_FILES.undo), 'utf8').catch(() => '[]')) as unknown,
    saveUndoSteps: (dir, steps) => replaceFile(join(dir, AI_FILES.undo), JSON.stringify(steps) + '\n'),
    left: async (dir) => JSON.parse(await readFile(join(dir, AI_FILES.left), 'utf8').catch(() => 'null')) as unknown,
    saveLeft: (dir, left) => replaceFile(join(dir, AI_FILES.left), JSON.stringify(left) + '\n'),
    export: (dir, options, onProgress) => makeVideo(dir, options, (done, total) => onProgress(total > 0 ? done / total : 0)),
    tell: (message, file) => send('agent:note', { message, file })
  })
  const pipe = new AgentPipe(launch.home, (r) => agent.call(r))
  app.on('will-quit', () => {
    assistant.stop()
    pipe.close()
  })
  void pipe.listen()
    .then(() => writeCommand(launch, {
      pipe: pipe.path, exe: launch.exe,
      args: [...(app.isPackaged ? [] : [app.getAppPath()]), ...(app.commandLine.hasSwitch('user-data-dir') ? [`--user-data-dir=${launch.home}`] : [])]
    }))
    .catch((e) => console.error('AI programs cannot reach Zoomies:', e))
  ipcMain.handle('assistant:there', () => assistant.available)
  ipcMain.handle('assistant:list', () => assistant.installed())
  ipcMain.handle('assistant:ask', async (_e, dir: string, wish: unknown) => {
    const why = notWhileFilming()
    if (why) throw new Error('Finish recording or streaming first.')
    const r = await recordingAt(dir)
    const chosen = activeAssistant(assistant.installed(), settings.get().assistant)
    return assistant.ask(r.dir, basename(r.dir), String(wish), (doing) => send('assistant:doing', { dir, doing }), chosen)
  })
  ipcMain.handle('assistant:stop', () => assistant.stop())
  ipcMain.handle('agent:connect-claude', () => connectClaude(launch))
  ipcMain.handle('agent:connect-agy', () => connectAgy(launch))
  ipcMain.handle('agent:copy-setup', () => clipboard.writeText(mcpConfig(launch)))

  globalShortcut.register(STOP_SHORTCUT, () => void recording.stop())

  createWindow()
  // Probe hardware capture encoders after the UI is interactive so FFmpeg doesn't contend with app startup on slower CPUs
  win?.webContents.once('did-finish-load', () => {
    setTimeout(probeEncoder, 2000).unref()
  })
})

app.on('window-all-closed', () => app.quit())

// closing Zoomies during a recording finishes the recording first
let finishing = false
app.on('before-quit', (e) => {
  if (!session.recording || finishing) return
  finishing = true
  e.preventDefault()
  void session
    .stop()
    .catch((err) => console.error('finishing the recording:', err))
    .finally(() => app.quit())
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopMicMeter()
  for (const p of pictures.values()) p.stop()
  void stream.stop()
  disposeNativeHelper()
})
