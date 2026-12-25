import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeImage, powerSaveBlocker, screen, shell } from 'electron'
import { join, resolve, sep } from 'node:path'
import type { CaptureSource } from '../shared/capture/capture'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import { VIEW_KEYS, ZOOM_KEYS, type CaptionProgress, type ExportOptions, type LiveState, type RecordingMedia, type ViewKey, type ZoomKey } from '../shared/ipc'
import type { LiveInput } from '../shared/planner/liveCamera'
import { VIEWS, type SceneView } from '../shared/recording/types'
import { findRecoverableRecordings, RecorderSession, recoverRecording } from '../shared/recorder/session'
import { readRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { requestFor } from '../shared/ai/guide'
import { overviewOf } from '../shared/ai/overview'
import { captionsDownloadBytes, makeCaptions } from './captions'
import { capturable, createCaptureBackend, displayOf, placeOf, resolveTarget, sourcePicture } from './capture/backend'
import { LivePictures } from './capture/livePictures'
import { captureEncoder } from './capture/screenRecorder'
import { windowsApi } from './capture/windowsApi'
import { Effort } from './effort'
import { EngineClient } from './engineClient'
import { cutsOf, exportFormat, exportVideo } from './exporter'
import { adoptBackground, IMAGE_TYPES, library, makePoster, savePoster } from './library'
import { ProjectFileWatch, rescueProject } from './projectFile'
import { mediaFolderUrl, mediaUrlFor, registerMediaScheme, serveMedia } from './media'
import { Aim, Countdown, Hud, LiveView, OWN_WINDOWS } from './overlays'
import { RecordingController, type RecordingRequest } from './recording'
import { SettingsStore } from './settings'
import { StreamWindow } from './stream/streamWindow'

// the name Windows knows it by: one taskbar button, shared with the installed shortcut
app.setAppUserModelId('app.zoomies.desktop')
// The window for OBS sits behind all others and has to be drawn all the same. And no
// spare process has to be kept ready for other sites: Zoomies never opens any.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,SpareRendererForSitePerProcess')
// Zoomies' windows load nothing from the internet, so networking needs no process of its own.
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')

// a second copy would fight over the shortcut, the microphone and the recordings folder
if (!app.requestSingleInstanceLock()) app.exit(0)

registerMediaScheme()

const recordingsRoot = resolve(process.env.ZOOMIES_RECORDINGS_DIR ?? join(app.getPath('userData'), 'recordings'))
const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), {
  countdown: 3,
  autoZoom: true,
  autoViews: true,
  motion: {},
  liveView: true,
  exportsFolder: resolve(process.env.ZOOMIES_EXPORTS_DIR ?? join(app.getPath('videos'), 'Zoomies')),
  mic: true,
  systemAudio: process.platform === 'win32', // offered by Windows only
  webcam: false,
  micId: null,
  webcamId: null,
  sourceId: null
})
/** videos made since the app was started; windows may ask for these and no other files */
const exported = new Set<string>()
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
    if (e.type === 'active' || !busyWithApp()) recording.input(e)
  },
  isOwnWindow: (name) => OWN_WINDOWS.includes(name),
  onEnded: () => void recording.stop()
})
const hud = new Hud(page, (action) => {
  // while live, zooms and views are the stream's, and the recording hears of them from there
  if (stream.active && action === 'zoom') stream.toggleZoom()
  else if (stream.active && views.includes(action)) stream.pressView(action as SceneView)
  else recording.act(action)
})
const liveView = new LiveView(page, {
  onHold: (zoom) => recording.holdZoom(zoom),
  onZoomBy: (steps, at) => recording.zoomBy(steps, at, true),
  onLevel: (zoom) => recording.setLevel(zoom),
  onFollow: (on) => recording.setFollow(on),
  onAutoZoom: (on) => recording.setAutoZoom(on),
  onSpeed: (speed) => recording.setSpeed(speed)
})
/** running pictures, by the window that shows them */
const pictures = new Map<Electron.WebContents, LivePictures>()
const stopPictures = (of: Electron.WebContents): void => {
  pictures.get(of)?.stop()
  pictures.delete(of)
}
let filmed: RecordingRequest['source'] | null = null
const aim = new Aim(page, (a) => (stream.active ? stream.aimed(a) : recording.aimed(a)))
const views: readonly string[] = VIEWS
const aiming = {
  async open(source: CaptureSource, state: LiveState): Promise<void> {
    if (process.platform === 'win32') await aim.open(await placeOf(source), await windowsApi(), state)
  },
  update: (s: LiveState) => aim.update(s),
  input: (e: LiveInput) => aim.input(e),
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
    if (s.phase === 'off') recording.leaderGone()
    // no export is possible while live, and the hidden window for it takes memory; a recording opens it again
    if (s.phase === 'on') engine.rest()
    if (win && !win.isDestroyed()) win.webContents.send('stream:status', s)
  }
})
engine.onLevel = (value) => hud.level(value)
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
      if (other && settings.get().liveView && !stream.active) await liveView.open(other, () => capturable(request.source.id), state)
      adjustEffort()
    },
    update: (s) => liveView.update(s),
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
  leader: () => stream.shown,
  displayOf: (r) => displayOf(r.source),
  countdownSec: () => settings.get().countdown,
  onEscape: (cb) => {
    if (cb) globalShortcut.register('Escape', cb)
    else globalShortcut.unregister('Escape')
  },
  report: (action) => {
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
  // keeps Zoomies itself out of the recording (Windows 10 version 2004 and later)
  win.setContentProtection(true)
  // titles would otherwise follow the page and break leaving Zoomies out of the source list
  win.on('page-title-updated', (e) => e.preventDefault())
  win.once('ready-to-show', () => win?.show())
  win.on('focus', () => {
    if (session.recording) returnedAt = Date.now()
  })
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

  ipcMain.handle('sources:list', (_e, pictures: unknown) => backend.listSources(pictures === true))
  ipcMain.on('pictures:watch', (e, id: unknown) => {
    const { sender } = e
    stopPictures(sender)
    const source = liveView.owns(sender) ? filmed
      : sender === win?.webContents && typeof id === 'string' ? { id, kind: id.startsWith('screen:') ? 'screen' as const : 'window' as const } : null
    if (!source) return
    let area: ((hwnd: string) => unknown) | null = null
    if (process.platform === 'win32') void windowsApi().then((api) => (area = api.windowArea))
    pictures.set(sender, new LivePictures({
      ffmpeg: resolveFfmpegPath,
      target: async () => (await resolveTarget(source)).target,
      visible: ({ hwnd }) => !hwnd || !area || area(hwnd) !== null,
      to: sender,
      first: liveView.owns(sender)
    }))
    sender.once('destroyed', () => stopPictures(sender))
  })
  ipcMain.on('pictures:seen', (e) => pictures.get(e.sender)?.seen())
  ipcMain.on('pictures:stop', (e) => stopPictures(e.sender))
  ipcMain.handle('sources:picture', (_e, id: string) => sourcePicture(id))
  /** an export would take the power the stream needs */
  const notWhileStreaming = (): void => {
    if (stream.active) throw new Error('Close the window for OBS first.')
  }
  // opened when the pointer goes for the button; until then, and after a while without work, it would only take memory
  ipcMain.on('record:soon', () => engine.warmUp())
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
      captionsDownloadBytes: captionsDownloadBytes()
    }
  })
  ipcMain.handle('recording:close', () => projectFile.close())
  ipcMain.on('preview:playing', (e, on: unknown) => {
    if (e.sender !== win?.webContents) return
    playing = on === true
    adjustEffort()
  })
  ipcMain.handle('project:ask-ai', async (_e, dir: string) => {
    const r = await recordingAt(dir)
    await projectFile.prepare(r.dir, r.meta.project, resolveFfmpegPath())
    clipboard.writeText(requestFor(r.dir))
  })
  ipcMain.handle('project:save', async (_e, dir: string, project: unknown) => {
    const r = await recordingAt(dir)
    const clean = sanitizeProject(project)
    await projectFile.save(r.dir, clean)
    return clean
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
  ipcMain.handle('captions:transcribe', async (e, dir: string) => {
    const r = await recordingAt(dir)
    const report = (p: CaptionProgress): void => {
      if (!e.sender.isDestroyed()) e.sender.send('captions:progress', p)
    }
    const made = await makeCaptions(resolveFfmpegPath(), r.dir, r.meta, report)
    // edits made in the meantime win over the project the captions started from
    const now = (await readRecordingMeta(r.dir)).project
    const project = { ...now, captions: { ...now.captions, ...made.captions! } }
    await projectFile.save(r.dir, project)
    return project
  })

  let exporting = false
  ipcMain.handle('export:start', async (e, dir: string, options: ExportOptions) => {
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
          if (!e.sender.isDestroyed()) e.sender.send('export:progress', { dir, done, total, picture })
          win?.setProgressBar(done / total)
        }
      })
      exported.add(resolve(result.outPath))
      if (win && !win.isFocused()) win.flashFrame(true)
      return result
    } finally {
      exporting = false
      win?.setProgressBar(-1)
    }
  })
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
  ipcMain.on('export:drag', (e, path: string) => {
    e.sender.startDrag({ file: exportedFile(path), icon: nativeImage.createFromPath(join(__dirname, '../../assets/icon.png')).resize({ width: 64 }) })
  })

  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:save', (_e, change: unknown) => {
    // the folder is only ever set through its dialog
    const { exportsFolder: _, ...rest } = (change ?? {}) as Record<string, unknown>
    return settings.save(rest)
  })
  ipcMain.handle('settings:exports-folder', async () => {
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Where should finished videos go?',
      defaultPath: settings.get().exportsFolder,
      properties: ['openDirectory', 'createDirectory']
    })
    return picked.filePaths[0] ? settings.save({ exportsFolder: picked.filePaths[0] }) : settings.get()
  })

  globalShortcut.register(STOP_SHORTCUT, () => void recording.stop())

  createWindow()
  // takes a moment the first time; do it now, not when record is pressed
  try {
    void captureEncoder(resolveFfmpegPath())
  } catch (err) {
    console.error(err)
  }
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
  for (const p of pictures.values()) p.stop()
  void stream.stop()
})
