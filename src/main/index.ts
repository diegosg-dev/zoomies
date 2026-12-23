import { app, BrowserWindow, globalShortcut, ipcMain, net, protocol, shell } from 'electron'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CaptureSettings } from '../shared/capture/capture'
import { createFakeBackend } from '../shared/capture/capture'
import { applyTranscription } from '../shared/captions/captions'
import {
  createSpeechScriptTranscriber,
  createUnavailableTranscriber,
  createWhisperCppTranscriber,
  WHISPER_NOT_CONFIGURED_MESSAGE,
  type Transcriber
} from '../shared/captions/transcriber'
import { RECORDING_FILES, readRecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { exportRecording } from '../shared/render/export'
import {
  findRecoverableRecordings,
  listRecordings,
  markRecordingComplete,
  RecorderSession
} from '../shared/recorder/session'
import { createWindowsBackend } from './windowsBackend'

// Recordings live outside the repo. PUNCHIN_RECORDINGS_DIR overrides the location (dev/tests).
const recordingsRoot = resolve(process.env.PUNCHIN_RECORDINGS_DIR ?? join(app.getPath('userData'), 'recordings'))

// Windows builds currently run in clearly-labeled DEMO mode (generated
// recordings) until real capture lands — see TRY-ON-WINDOWS.md and
// src/main/windowsBackend.ts. Other platforms use the fake backend so the
// whole app flow can be exercised on this headless machine.
const backend = process.platform === 'win32' ? createWindowsBackend() : createFakeBackend()
const session = new RecorderSession({ recorderFactory: () => backend.createRecorder(), recordingsRoot })

const STOP_SHORTCUT = 'CommandOrControl+Shift+X'

// punchin-media:// serves recording files to the renderer (preview player).
// Registered as a secure, standard scheme with fetch + streaming so media
// elements can play it and canvas readback stays untainted. Requests are
// confined to the recordings root — this must never become a general file
// server.
const MEDIA_SCHEME = 'punchin-media'
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

const mediaUrlFor = (absPath: string): string =>
  `${MEDIA_SCHEME}://media/${encodeURIComponent(absPath)}`

/** Resolve a renderer-supplied path, refusing anything outside the recordings root. */
const insideRecordings = (p: string): string => {
  const abs = resolve(p)
  if (abs !== recordingsRoot && !abs.startsWith(recordingsRoot + sep)) {
    throw new Error('path outside the recordings folder')
  }
  return abs
}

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
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.host !== 'media') return new Response('not found', { status: 404 })
      const abs = insideRecordings(decodeURIComponent(url.pathname.replace(/^\//, '')))
      const res = await net.fetch(pathToFileURL(abs).toString())
      const headers = new Headers(res.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
    } catch (err) {
      return new Response(err instanceof Error ? err.message : String(err), { status: 403 })
    }
  })

  ipcMain.handle('sources:list', () => backend.listSources())
  ipcMain.handle('record:start', (_e, settings: Omit<CaptureSettings, 'outDir'>) => session.start(settings))
  ipcMain.handle('record:stop', async () => {
    const dir = session.activeDir
    const meta = await session.stop()
    return { dir, manifest: meta.manifest }
  })
  ipcMain.handle('recordings:list', () => listRecordings(recordingsRoot))
  ipcMain.handle('recordings:recoverable', () => findRecoverableRecordings(recordingsRoot))
  ipcMain.handle('recordings:markComplete', (_e, dir: string) => markRecordingComplete(insideRecordings(dir)))
  ipcMain.handle('recording:load', async (_e, dir: string) => {
    const safe = insideRecordings(dir)
    const meta = await readRecordingMeta(safe)
    const f = meta.manifest.files
    return {
      meta,
      media: {
        video: mediaUrlFor(join(safe, f.video)),
        micAudio: f.micAudio ? mediaUrlFor(join(safe, f.micAudio)) : null,
        systemAudio: f.systemAudio ? mediaUrlFor(join(safe, f.systemAudio)) : null,
        webcam: f.webcam ? mediaUrlFor(join(safe, f.webcam)) : null
      }
    }
  })
  ipcMain.handle('project:save', async (_e, dir: string, project: unknown) => {
    const safe = insideRecordings(dir)
    await readRecordingMeta(safe) // must be a real recording folder
    const clean = sanitizeProject(project)
    await writeFile(join(safe, RECORDING_FILES.project), JSON.stringify(clean, null, 2) + '\n', 'utf8')
    return clean
  })
  ipcMain.handle('captions:transcribe', async (_e, dir: string) => {
    const safe = insideRecordings(dir)
    const meta = await readRecordingMeta(safe)
    const audioRel = meta.manifest.files.micAudio ?? meta.manifest.files.systemAudio
    if (!audioRel) throw new Error('this recording has no audio track to transcribe')
    const audioPath = join(safe, audioRel)
    if (!existsSync(audioPath)) throw new Error('the audio file is missing from the recording folder')
    // Backend choice, in order: scripted speech (generated/demo recordings
    // only — real captures never have speech.json), whisper.cpp when the user
    // has configured it, otherwise a loud not-configured error. No model is
    // ever downloaded by the app itself.
    let transcriber: Transcriber
    const scriptRel = meta.manifest.files.speechScript
    if (scriptRel && existsSync(join(safe, scriptRel))) {
      transcriber = createSpeechScriptTranscriber(join(safe, scriptRel))
    } else if (process.env.PUNCHIN_WHISPER_CLI && process.env.PUNCHIN_WHISPER_MODEL) {
      transcriber = createWhisperCppTranscriber({
        cliPath: process.env.PUNCHIN_WHISPER_CLI,
        modelPath: process.env.PUNCHIN_WHISPER_MODEL,
        ...(process.env.PUNCHIN_WHISPER_LANG ? { language: process.env.PUNCHIN_WHISPER_LANG } : {})
      })
    } else {
      transcriber = createUnavailableTranscriber(WHISPER_NOT_CONFIGURED_MESSAGE)
    }
    const words = await transcriber.transcribe({ audioPath, durationSec: meta.manifest.durationSec, workDir: safe })
    const next = sanitizeProject(applyTranscription(meta.project, words, meta.manifest.durationSec))
    await writeFile(join(safe, RECORDING_FILES.project), JSON.stringify(next, null, 2) + '\n', 'utf8')
    return next
  })
  ipcMain.handle('export:start', async (e, dir: string) => {
    const safe = insideRecordings(dir)
    const outPath = join(safe, 'export.mp4')
    const result = await exportRecording({
      recordingDir: safe,
      outPath,
      onProgress: (done, total) => e.sender.send('export:progress', { dir: safe, done, total })
    })
    return { outPath: result.outPath, srtPath: result.srtPath }
  })
  ipcMain.handle('export:reveal', (_e, path: string) => {
    shell.showItemInFolder(insideRecordings(path))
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
