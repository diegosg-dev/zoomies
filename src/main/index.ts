import { app, BrowserWindow, globalShortcut, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import type { CaptureSettings } from '../shared/capture/capture'
import { createFakeBackend } from '../shared/capture/capture'
import { exportRecording } from '../shared/render/export'
import {
  findRecoverableRecordings,
  listRecordings,
  markRecordingComplete,
  RecorderSession
} from '../shared/recorder/session'
import { createWindowsBackend } from './windowsBackend'

// Recordings live outside the repo. PUNCHIN_RECORDINGS_DIR overrides the location (dev/tests).
const recordingsRoot = process.env.PUNCHIN_RECORDINGS_DIR ?? join(app.getPath('userData'), 'recordings')

// Windows builds currently run in clearly-labeled DEMO mode (generated
// recordings) until real capture lands — see TRY-ON-WINDOWS.md and
// src/main/windowsBackend.ts. Other platforms use the fake backend so the
// whole app flow can be exercised on this headless machine.
const backend = process.platform === 'win32' ? createWindowsBackend() : createFakeBackend()
const session = new RecorderSession({ recorderFactory: () => backend.createRecorder(), recordingsRoot })

const STOP_SHORTCUT = 'CommandOrControl+Shift+X'

let win: BrowserWindow | null = null

const createWindow = (): void => {
  win = new BrowserWindow({
    width: 720,
    height: 880,
    minWidth: 600,
    minHeight: 640,
    backgroundColor: '#0b0d10',
    title: 'PunchIn',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  win.on('closed', () => {
    win = null
  })
}

app.whenReady().then(() => {
  ipcMain.handle('sources:list', () => backend.listSources())
  ipcMain.handle('record:start', (_e, settings: Omit<CaptureSettings, 'outDir'>) => session.start(settings))
  ipcMain.handle('record:stop', async () => {
    const dir = session.activeDir
    const meta = await session.stop()
    return { dir, manifest: meta.manifest }
  })
  ipcMain.handle('recordings:list', () => listRecordings(recordingsRoot))
  ipcMain.handle('recordings:recoverable', () => findRecoverableRecordings(recordingsRoot))
  ipcMain.handle('recordings:markComplete', (_e, dir: string) => markRecordingComplete(dir))
  ipcMain.handle('export:start', async (e, dir: string) => {
    const outPath = join(dir, 'export.mp4')
    const result = await exportRecording({
      recordingDir: dir,
      outPath,
      onProgress: (done, total) => e.sender.send('export:progress', { dir, done, total })
    })
    return { outPath: result.outPath }
  })
  ipcMain.handle('export:reveal', (_e, path: string) => {
    shell.showItemInFolder(path)
  })

  globalShortcut.register(STOP_SHORTCUT, () => {
    if (session.recording) win?.webContents.send('record:stop-shortcut')
  })

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})
