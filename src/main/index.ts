import { app, BrowserWindow, globalShortcut, ipcMain, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { CaptureSettings } from '../shared/capture/capture'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import type { CaptionProgress, RecordingMedia } from '../shared/ipc'
import { findRecoverableRecordings, listRecordings, RecorderSession, recoverRecording } from '../shared/recorder/session'
import { RECORDING_FILES, readRecordingMeta, type RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { captionsDownloadBytes, makeCaptions } from './captions'
import { createCaptureBackend } from './capture/backend'
import { captureEncoder } from './capture/screenRecorder'
import { EngineClient } from './engineClient'
import { cutsOf, exportVideo } from './exporter'
import { mediaUrlFor, registerMediaScheme, serveMedia } from './media'

// a second copy would fight over the shortcut, the microphone and the recordings folder
if (!app.requestSingleInstanceLock()) app.exit(0)

registerMediaScheme()

const recordingsRoot = resolve(process.env.PUNCHIN_RECORDINGS_DIR ?? join(app.getPath('userData'), 'recordings'))
const exportsRoot = resolve(process.env.PUNCHIN_EXPORTS_DIR ?? join(app.getPath('videos'), 'PunchIn'))
const STOP_SHORTCUT = 'CommandOrControl+Shift+X'

const isInside = (root: string, abs: string): boolean => abs === root || abs.startsWith(root + sep)

/** Resolve a path sent by a window, refusing anything outside the recordings folder. */
const insideRecordings = (p: string): string => {
  const abs = resolve(p)
  if (!isInside(recordingsRoot, abs)) throw new Error('path outside the recordings folder')
  return abs
}

const page = (win: BrowserWindow, name: 'renderer' | 'engine'): Promise<void> =>
  process.env.ELECTRON_RENDERER_URL
    ? win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${name}/index.html`)
    : win.loadFile(join(__dirname, `../renderer/${name}/index.html`))

let win: BrowserWindow | null = null
/** when the user last came back to PunchIn during a recording */
let returnedAt: number | null = null

const engine = new EngineClient((w) => page(w, 'engine'))
const requestStop = (): void => {
  if (session.recording) win?.webContents.send('record:stop-requested')
}
const session = new RecorderSession({
  recorderFactory: () => backend.createRecorder(),
  recordingsRoot
})
const backend = createCaptureBackend({
  get ffmpeg() {
    return resolveFfmpegPath()
  },
  engine,
  busyWithApp: () => win?.isFocused() ?? false,
  onEnded: requestStop
})

const mediaOf = (dir: string, meta: RecordingMeta): RecordingMedia => {
  const url = (f: string | null): string | null => (f ? mediaUrlFor(join(dir, f)) : null)
  const { files } = meta.manifest
  return { video: url(files.video)!, micAudio: url(files.micAudio), systemAudio: url(files.systemAudio), webcam: url(files.webcam) }
}

const createWindow = (): void => {
  win = new BrowserWindow({
    width: 1120,
    height: 860,
    minWidth: 640,
    minHeight: 640,
    backgroundColor: '#0b0d10',
    title: 'PunchIn',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // keeps PunchIn itself out of the recording (Windows 10 version 2004 and later)
  win.setContentProtection(true)
  // titles would otherwise follow the page and break leaving PunchIn out of the source list
  win.on('page-title-updated', (e) => e.preventDefault())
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

  ipcMain.handle('sources:list', () => backend.listSources())
  ipcMain.handle('record:start', async (_e, settings: Omit<CaptureSettings, 'outDir'>) => {
    returnedAt = null
    const dir = await session.start(settings)
    win?.minimize() // out of the way; the shortcut or the taskbar brings it back
    return dir
  })
  ipcMain.handle('record:stop', async (_e, viaButton: boolean) => {
    const dir = session.activeDir
    // reaching for the stop button is not part of the video
    const meta = await session.stop(viaButton && returnedAt ? returnedAt : undefined).finally(() => {
      if (win?.isMinimized()) win.restore()
      win?.focus()
    })
    return { dir, manifest: meta.manifest }
  })
  ipcMain.handle('recordings:list', () => listRecordings(recordingsRoot))
  ipcMain.handle('recordings:recoverable', async () => {
    const all = await findRecoverableRecordings(recordingsRoot)
    return all.filter((r) => resolve(r.dir) !== session.activeDir) // the running one has not crashed
  })
  ipcMain.handle('recordings:recover', async (_e, dir: string) => {
    await recoverRecording(insideRecordings(dir), resolveFfmpegPath())
  })
  ipcMain.handle('recording:load', async (_e, dir: string) => {
    const safe = insideRecordings(dir)
    const meta = await readRecordingMeta(safe)
    return { meta, media: mediaOf(safe, meta), cuts: await cutsOf(resolveFfmpegPath(), safe, meta), captionsDownloadBytes: captionsDownloadBytes() }
  })
  ipcMain.handle('project:save', async (_e, dir: string, project: unknown) => {
    const safe = insideRecordings(dir)
    await readRecordingMeta(safe) // must be a real recording folder
    const clean = sanitizeProject(project)
    await writeFile(join(safe, RECORDING_FILES.project), JSON.stringify(clean, null, 2) + '\n', 'utf8')
    return clean
  })
  ipcMain.handle('captions:transcribe', async (e, dir: string) => {
    const safe = insideRecordings(dir)
    const report = (p: CaptionProgress): void => e.sender.send('captions:progress', p)
    await makeCaptions(resolveFfmpegPath(), safe, await readRecordingMeta(safe), report).then(async (made) => {
      // edits made in the meantime win over the project the captions started from
      const project = { ...(await readRecordingMeta(safe)).project, captions: made.captions }
      await writeFile(join(safe, RECORDING_FILES.project), JSON.stringify(project, null, 2) + '\n', 'utf8')
    })
    return (await readRecordingMeta(safe)).project
  })
  let exporting = false
  ipcMain.handle('export:start', async (e, dir: string) => {
    if (exporting) throw new Error('Another export is still running.')
    exporting = true
    try {
      const safe = insideRecordings(dir)
      return await exportVideo({
        ffmpeg: resolveFfmpegPath(),
        engine,
        dir: safe,
        folder: exportsRoot,
        media: mediaOf(safe, await readRecordingMeta(safe)),
        onProgress: (done, total) => {
          e.sender.send('export:progress', { dir, done, total })
          win?.setProgressBar(done / total)
        }
      })
    } finally {
      exporting = false
      win?.setProgressBar(-1)
    }
  })
  ipcMain.handle('export:cancel', () => engine.cancelRender())
  ipcMain.handle('export:reveal', (_e, path: string) => {
    const abs = resolve(path)
    if (!isInside(exportsRoot, abs)) throw new Error('path outside the exports folder')
    shell.showItemInFolder(abs)
  })

  globalShortcut.register(STOP_SHORTCUT, requestStop)

  createWindow()
  // both take a moment the first time; do it now, not when record is pressed
  engine.warmUp()
  try {
    void captureEncoder(resolveFfmpegPath())
  } catch (err) {
    console.error(err)
  }
})

app.on('window-all-closed', () => app.quit())

// closing PunchIn during a recording finishes the recording first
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

app.on('will-quit', () => globalShortcut.unregisterAll())
