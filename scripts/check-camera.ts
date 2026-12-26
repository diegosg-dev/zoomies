/**
 * Is the face in time with the voice? The built engine films a made-up camera (a video file, never the real
 * camera) while somebody else notes when each of its pictures came. Then the first picture in the recorded file
 * is looked up there, and compared with the time the engine gave for it.
 *   npm run check:camera
 * Opens no window. Takes about 20 seconds.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'

const root = resolve(__dirname, '..')
const dir = join(tmpdir(), `zoomies camera check ${process.pid}`)
const RUNS = 3
const MOST_OFF_MS = 50
const [W, H] = [64, 36]

/** runs inside Electron: the engine's own page and preload, with a stand-in for the main process */
const MAIN = `
const { app, BrowserWindow, ipcMain } = require('electron')
const { appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const [root, dir] = ${JSON.stringify([root, dir])}
app.setPath('userData', join(dir, 'profile'))
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('use-file-for-fake-video-capture', join(dir, 'camera.y4m'))
let run = 0
const calls = new Map()
ipcMain.on('engine:result', (_e, id, r) => calls.get(id)(r))
ipcMain.handle('engine:write', (_e, sink, data) => appendFileSync(join(dir, run + '.' + sink.track), data))
ipcMain.on('engine:level', () => undefined)
const ahead = () => Number(process.hrtime.bigint()) / 1e6 - (performance.timeOrigin + performance.now())
const OBSERVE = () => \`(async () => {
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
  if (cameras.length === 0 || !cameras.every((d) => /camera\\\\.y4m/.test(d.label))) throw new Error('that is not the made-up camera')
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } })
  const reader = new MediaStreamTrackProcessor({ track: stream.getVideoTracks()[0] }).readable.getReader()
  const c = new OffscreenCanvas(${W}, ${H}).getContext('2d', { willReadFrequently: true })
  window.seen = []
  window.keep = [stream, reader]
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      const at = performance.timeOrigin + performance.now()
      const late = at + \${ahead()} - value.timestamp / 1000
      c.drawImage(value, 0, 0, ${W}, ${H})
      value.close()
      window.seen.push({ at, late, picture: Array.from(c.getImageData(0, 0, ${W}, ${H}).data).filter((_, i) => i % 4 === 1) })
    }
  })()
})()\`
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { preload: join(root, 'out/preload/engine.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  let id = 0
  const call = (method, arg) => new Promise((ok, fail) => { calls.set(++id, (r) => (r.error ? fail(new Error(r.error)) : ok(r.value))); win.webContents.send('engine:call', id, method, arg) })
  const ready = new Promise((r) => ipcMain.once('engine:ready', r))
  await win.loadFile(join(root, 'out/renderer/engine/index.html'))
  await ready
  await win.webContents.executeJavaScript(OBSERVE())
  const started = []
  for (; run < ${RUNS}; run++) {
    await new Promise((r) => setTimeout(r, 600 + run * 90))
    started.push(await call('startTracks', { mic: 'default', webcam: 'default', systemAudio: false, ticksMinusWallMs: ahead() }))
    await new Promise((r) => setTimeout(r, 1500))
    await call('stopTracks')
  }
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ started, seen: await win.webContents.executeJavaScript('window.seen') }))
  app.exit(0)
}).catch((e) => { console.error(e); app.exit(1) })
setTimeout(() => { console.error('gave up'); app.exit(2) }, 45000)
`

function main(): number {
  const ffmpeg = resolveFfmpegPath()
  mkdirSync(dir, { recursive: true })
  const make = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=15:d=6', '-pix_fmt', 'yuv420p', join(dir, 'camera.y4m')], { encoding: 'utf8' })
  if (make.status !== 0) throw new Error(make.stderr)
  writeFileSync(join(dir, 'main.js'), MAIN)
  writeFileSync(join(dir, 'package.json'), '{"name":"zoomies-camera-check","main":"main.js"}')
  const made = spawnSync(join(root, 'node_modules/electron/dist/electron.exe'), [dir], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, timeout: 60_000 })
  if (made.status !== 0) throw new Error(`${made.stdout}${made.stderr}`)
  const { started, seen } = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as { started: Array<{ webcam: number }>; seen: Array<{ at: number; late: number; picture: number[] }> }
  let worst = 0
  started.forEach(({ webcam }, i) => {
    const raw = spawnSync(ffmpeg, ['-v', 'error', '-i', join(dir, `${i}.webcam`), '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']).stdout
    // the made-up camera repeats itself, so only pictures from around that time come into question
    const near = seen.filter((s) => Math.abs(s.at - webcam) < 2000)
    const off = (s: { picture: number[] }): number => s.picture.reduce((n, v, k) => n + Math.abs(v - raw[k * 3 + 1]!), 0)
    const first = near.reduce((a, b) => (off(b) < off(a) ? b : a))
    const wrong = webcam - (first.at - first.late)
    worst = Math.max(worst, Math.abs(wrong))
    console.log(`recording ${i + 1}: the first picture is said to be ${wrong.toFixed(0)} ms after it was taken (it took ${first.late.toFixed(1)} ms to arrive)`)
  })
  if (!(worst <= MOST_OFF_MS)) throw new Error(`the face is ${worst.toFixed(0)} ms off; at most ${MOST_OFF_MS} are allowed`)
  console.log('The face is in time.')
  return 0
}

let code = 1
try {
  code = main()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
process.exit(code)
