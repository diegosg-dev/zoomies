#!/usr/bin/env node
// The installer from start to finish, on this computer: install, record a small
// test window with the installed app, export it, install again over it,
// uninstall. Uses its own profile and no microphone. It refuses to run when
// Zoomies is installed already, because it uninstalls at the end.
//   npm run dist:win && npm run check:install [folder for a picture of the title bar]
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const setup = join(root, 'dist', `Zoomies-Setup-${version}.exe`)
const programs = join(process.env.LOCALAPPDATA, 'Programs', 'zoomies')
const exe = join(programs, 'Zoomies.exe')
const startMenu = join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Zoomies.lnk')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = (what, ok, detail = '') => {
  if (!ok) failed = true
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
}
const recordings = join(process.env.APPDATA, 'zoomies', 'recordings')
const listing = () => existsSync(recordings) ? readdirSync(recordings, { recursive: true }).map((f) => { const s = statSync(join(recordings, f)); return s.isFile() ? `${f} ${s.size} ${s.mtimeMs}` : f }).sort().join('\n') : ''
const registered = () => spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'Zoomies', '/d'], { encoding: 'utf8' }).stdout.includes('DisplayName')

/** Runs code in the app's main window through Chromium's debugging port. */
const open = async (port) => {
  for (let i = 0; i < 100; i++, await wait(200)) {
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
    const page = pages.find((p) => p.url.includes('/renderer/index.html') && !/engine|hud|countdown|liveView|aim/.test(p.url))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    const waiting = new Map()
    let id = 0
    ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m) }
    const send = (method, params) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })) })
    return {
      send,
      eval: async (expression) => {
        const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed')
        return result.result.value
      }
    }
  }
  throw new Error('the app did not open')
}

if (existsSync(programs)) { console.error('Zoomies is installed here already; uninstall it first.'); process.exit(1) }
const before = listing()
const dir = mkdtempSync(join(tmpdir(), 'zoomies-install-'))
const title = 'Zoomies install check'
let app
let win
const giveUp = setTimeout(() => { console.error('gave up after 3 minutes'); process.exit(2) }, 180000)
try {
  let t = Date.now()
  const install = spawnSync(setup, ['/S'])
  check('installs without questions', install.status === 0 && existsSync(exe), `${((Date.now() - t) / 1000).toFixed(0)} s`)
  check('is in the start menu and in the list of installed apps', existsSync(startMenu) && registered())

  win = spawn('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $f=New-Object Windows.Forms.Form; $f.Text='${title}'; $f.Size='700,460'; $f.TopMost=$true; $f.BackColor=[Drawing.Color]::FromArgb(30,70,140); $l=New-Object Windows.Forms.Label; $l.Font='Segoe UI,40'; $l.AutoSize=$true; $l.ForeColor='White'; $f.Controls.Add($l); $i=0; $t=New-Object Windows.Forms.Timer; $t.Interval=50; $t.Add_Tick({ $script:i++; $l.Text=[string]$script:i; $l.Left=($script:i*4)%500 }); $t.Start(); [void]$f.ShowDialog()`], { stdio: 'ignore' })
  const start = () => spawn(exe, ['--remote-debugging-port=9591', `--user-data-dir=${join(dir, 'data')}`], { stdio: 'ignore', env: { ...process.env, ZOOMIES_EXPORTS_DIR: join(dir, 'videos') } })
  app = start()
  const ui = await open(9591)
  for (let i = 0; i < 75 && !(await ui.eval('!!document.querySelector(".wordmark")')); i++) await wait(200)
  check('opens, under its new name and version', (await ui.eval('document.querySelector(".wordmark").textContent.trim() + " " + zoomies.version')) === `Zoomies ${version}`)
  if (process.argv[2]) {
    // only the title bar: the rest of the start screen shows the real screen
    const shot = await ui.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 48, scale: 3 } })
    writeFileSync(join(process.argv[2], 'titlebar.png'), Buffer.from(shot.result.data, 'base64'))
  }
  await ui.eval('zoomies.saveSettings({ countdown: 0, liveView: false }).then(() => 0)')
  const begun = await ui.eval(`zoomies.listSources().then(async (all) => { const s = all.find((x) => x.name === ${JSON.stringify(title)}); if (!s) return false; const { thumbnail, icon, ...source } = s; await zoomies.startRecording({ source, mic: false, systemAudio: false, webcam: false, micId: null, webcamId: null, autoZoom: true, motion: {} }); return true })`)
  check('finds and records the test window', begun)
  await wait(5000)
  await ui.eval('zoomies.stopRecording().then(() => 0)')
  let list = []
  for (let i = 0; i < 40 && !list.some((r) => r.manifest.status === 'complete'); i++, await wait(500)) list = await ui.eval('zoomies.listRecordings()')
  const rec = list[0]
  check('keeps the recording', rec?.manifest.durationSec > 3, `${rec?.manifest.durationSec.toFixed(1)} s`)
  const video = await ui.eval(`zoomies.exportVideo(${JSON.stringify(rec.dir)}, { size: 720, fps: 30 })`)
  const ffmpeg = join(programs, 'resources/ffmpeg/ffmpeg.exe')
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', video.outPath], { encoding: 'utf8' }).stderr
  check('exports a video', /Video: h264/.test(probe), /Duration: [\d:.]+|$/.exec(probe)[0])
  const px = spawnSync(ffmpeg, ['-loglevel', 'error', '-ss', '1', '-i', video.outPath, '-frames:v', '1', '-vf', 'scale=64:36,format=rgb24', '-f', 'rawvideo', 'pipe:1']).stdout
  let blue = 0
  for (let k = 0; k < px.length; k += 3) if (Math.abs(px[k] - 30) < 14 && Math.abs(px[k + 1] - 70) < 14 && Math.abs(px[k + 2] - 140) < 14) blue++
  check('the video shows the test window', blue / (px.length / 3) > 0.25, `${((blue / (px.length / 3)) * 100).toFixed(0)}% of the picture`)

  // an update while the app is open, as happens in real life
  const update = spawnSync(setup, ['/S'])
  await wait(1000)
  check('installs over an open copy', update.status === 0 && existsSync(exe))
  app.kill()
  app = start()
  const again = await open(9591)
  check('still has its recording afterwards', (await again.eval('zoomies.listRecordings().then((l) => l.length)')) === 1)
  spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'])
} catch (e) {
  check('ran to the end', false, String(e.message ?? e))
} finally {
  if (app) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'])
  win?.kill()
  const un = readdirSync(programs).find((f) => /^Uninstall.*\.exe$/.test(f))
  if (un) spawnSync(join(programs, un), ['/S', '/currentuser'])
  for (let i = 0; i < 40 && (existsSync(exe) || registered()); i++) await wait(500)
  check('uninstalls completely', !existsSync(exe) && !existsSync(startMenu) && !registered())
  check('leaves no copy of the installer behind', !existsSync(join(process.env.LOCALAPPDATA, 'zoomies-updater')))
  check('leaves its recordings when uninstalled', existsSync(join(dir, 'data/recordings')) && readdirSync(join(dir, 'data/recordings')).length === 1)
  check('never touched the recordings of this computer', listing() === before)
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  clearTimeout(giveUp)
}
process.exit(failed ? 1 : 0)
