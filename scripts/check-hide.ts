/**
 * Do "Hide", "Speed up waiting" and "Make a short" work in the real app, from the mouse to the exported file?
 *   npm run check:hide
 * Draws a box over a made-up secret with the mouse, lets a made-up wait go by faster, makes a short, exports the long
 * video, and looks into the files. Works in a temporary folder with a profile of its own; sends input only to its own
 * window. CHECK_PICTURES=<folder>: keep pictures of the window and the video. About half a minute.
 */
import { createCanvas } from '@napi-rs/canvas'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { RECORDING_FILES, writeRecordingMeta } from '../src/shared/recording/io'
import { defaultProjectFile, type ProjectFile } from '../src/shared/recording/types'

const root = resolve(__dirname, '..')
const out = join(tmpdir(), `zoomies-hide-check-${process.pid}`)
const dir = join(out, 'recordings', 'rec-made-up')
const PORT = 9339
const SEC = 40
/** talking until then, then waiting for something that moves, then talking again */
const WAIT = { start: 7, end: 35 }
const SECRET = { x: 700, y: 120, w: 420, h: 60 }
/** what is drawn with the mouse: a little more than the text */
const BOX = { x: 680, y: 105, w: 460, h: 90 }
const windows = process.platform === 'win32'
const ffmpeg = resolveFfmpegPath(root)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const ff = (...args: string[]): Buffer => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: 1 << 29, windowsHide: true })
const problems: string[] = []
const must = (yes: boolean, what: string): void => {
  console.log(`${yes ? 'ok ' : 'NOT'} ${what}`)
  if (!yes) problems.push(what)
}
const project = (of = dir): ProjectFile => JSON.parse(readFileSync(join(of, RECORDING_FILES.project), 'utf8')) as ProjectFile

async function makeRecording(): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await writeRecordingMeta(dir, {
    manifest: {
      version: 1, app: 'zoomies', createdAt: '2026-01-01T12:00:00.000Z', durationSec: SEC, status: 'complete', fps: 30, shown: [WAIT],
      screen: { width: 1280, height: 720, scaleFactor: 1 },
      files: { video: RECORDING_FILES.video, micAudio: RECORDING_FILES.micAudio, systemAudio: null, webcam: null, events: RECORDING_FILES.events }
    },
    events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 2, type: 'move', x: 300, y: 500 }] },
    project: { ...defaultProjectFile(), audio: { clean: false, even: false } }
  })
  const page = createCanvas(1280, 720)
  const c = page.getContext('2d')
  c.fillStyle = '#fff'
  c.fillRect(0, 0, 1280, 720)
  c.fillStyle = '#111'
  c.font = 'bold 44px sans-serif'
  c.fillText('Everybody may read this', 80, 160)
  c.fillText('KEY 4711-0815-XQ', SECRET.x, SECRET.y + 45, SECRET.w)
  writeFileSync(join(out, 'page.png'), page.toBuffer('image/png'))
  ff('-y', '-loop', '1', '-framerate', '30', '-t', String(SEC), '-i', join(out, 'page.png'), '-f', 'lavfi', '-i', `testsrc2=s=400x240:r=30:d=${SEC}`,
    '-filter_complex', `[0][1]overlay=100:380:enable='between(t,${WAIT.start},${WAIT.end})',format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-g', '60', '-t', String(SEC), join(dir, RECORDING_FILES.video))
  ff('-y', '-f', 'lavfi', '-i', `aevalsrc='if(between(t,1,${WAIT.start - 0.5})+between(t,${WAIT.end + 1},39),0.3*sin(2*PI*220*t),0.0005*sin(2*PI*50*t))':s=48000:d=${SEC}`, '-c:a', 'pcm_s16le', join(dir, RECORDING_FILES.micAudio))
}

interface Answer { id: number; result?: { data?: string; result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }
async function connect() {
  for (let i = 0; i < 300; i++, await wait(100)) {
    const pages = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/renderer/index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    let id = 0
    const waiting = new Map<number, (m: Answer) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as Answer; waiting.get(m.id)?.(m) }
    const send = (method: string, params: object): Promise<Answer> => new Promise((ok) => {
      waiting.set(++id, ok)
      ws.send(JSON.stringify({ id, method, params }))
    })
    const ui = async (expression: string): Promise<unknown> => {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed in the window')
      return result?.result?.value
    }
    const until = async (code: string, sec = 20): Promise<void> => {
      for (const end = Date.now() + sec * 1000; !(await ui(code)); await wait(100)) if (Date.now() > end) throw new Error(`waited too long for ${code}`)
    }
    const drag = async (from: [number, number], to: [number, number]): Promise<void> => {
      const mouse = (type: string, [x, y]: [number, number], buttons: number) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })
      await mouse('mousePressed', from, 1)
      for (let i = 1; i <= 5; i++) await mouse('mouseMoved', [from[0] + ((to[0] - from[0]) * i) / 5, from[1] + ((to[1] - from[1]) * i) / 5], 1)
      await mouse('mouseReleased', to, 0)
    }
    const key = async (k: string, code: string, vk: number, shift = false): Promise<void> => {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers: shift ? 8 : 0 })
    }
    const picture = async (name: string): Promise<void> => {
      if (!process.env.CHECK_PICTURES) return
      mkdirSync(process.env.CHECK_PICTURES, { recursive: true })
      const { result } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(process.env.CHECK_PICTURES, `${name}.png`), Buffer.from(result!.data!, 'base64'))
    }
    return { ui, until, drag, key, picture }
  }
  throw new Error('the app did not open')
}

/** The largest step from one pixel to the next inside of a part of the video, at a moment. */
function sharpest(file: string, at: number, r: { x: number; y: number; w: number; h: number }): number {
  const g = ff('-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `format=gray,crop=${r.w}:${r.h}:${r.x}:${r.y}`, '-f', 'rawvideo', 'pipe:1')
  let most = 0
  for (let i = 1; i < g.length; i++) if (i % r.w) most = Math.max(most, Math.abs(g[i]! - g[i - 1]!))
  return most
}

async function main(): Promise<void> {
  mkdirSync(out, { recursive: true })
  await makeRecording()
  const headless = !windows && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
  // without a screen, Electron falls over the buttons that Windows adds to the title bar
  const plain = join(out, 'plain.cjs')
  writeFileSync(plain, `const M = require('module'), load = M._load; let made
M._load = function (id, ...rest) { const e = load.call(this, id, ...rest); if (id !== 'electron') return e
  return (made ??= new Proxy(e, { get: (t, k) => (k !== 'BrowserWindow' ? t[k] : new Proxy(t.BrowserWindow, { construct: (B, [o]) => new B({ ...o, titleBarOverlay: undefined }) })) })) }`)
  const app = spawn(join(root, 'node_modules/electron/dist', windows ? 'electron.exe' : 'electron'), [
    ...(headless ? ['-r', plain] : []), root, `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${PORT}`,
    ...(headless ? ['--ozone-platform=headless', '--no-sandbox', '--disable-gpu'] : [])
  ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, ZOOMIES_RECORDINGS_DIR: join(out, 'recordings'), ZOOMIES_EXPORTS_DIR: join(out, 'videos') }, stdio: process.env.CHECK_LOG ? 'inherit' : 'ignore', cwd: root })
  try {
    const { ui, until, drag, key, picture } = await connect()
    const press = async (text: string): Promise<void> => {
      const has = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}) && !b.disabled)`
      await until(`!!${has}`)
      await ui(`${has}.click()`)
    }
    const saved = async (yes: () => boolean): Promise<void> => { for (let i = 0; i < 50 && !yes(); i++) await wait(100) }
    await until(`(() => { document.querySelector('.menu-recorded')?.click(); return !!document.querySelector('.card .poster') })()`)
    await ui(`document.querySelector('.card .poster').click()`)
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    await wait(500)

    // ---------- hide ----------
    const at = JSON.parse(String(await ui(`JSON.stringify((({ left, top, width, height }) => ({ left, top, width, height }))(document.querySelector('.preview-picture').getBoundingClientRect()))`))) as { left: number; top: number; width: number; height: number }
    // the usual margin is 48 pixels on a screen of this size
    const part = 1 - 96 / 720
    const spot = (x: number, y: number): [number, number] => [at.left + at.width * ((1 - part) / 2 + (x / 1280) * part), at.top + at.height * ((1 - part) / 2 + (y / 720) * part)]
    await key('h', 'KeyH', 72)
    await until(`!!document.querySelector('.top-stage.drawing')`)
    await picture('1-drawing')
    await drag(spot(BOX.x, BOX.y), spot(BOX.x + BOX.w, BOX.y + BOX.h))
    await saved(() => (project().hidden?.length ?? 0) > 0)
    const h = project().hidden?.[0]
    must(!!h && Math.abs(h.x - BOX.x) < 6 && Math.abs(h.y - BOX.y) < 6 && Math.abs(h.w - BOX.w) < 10 && Math.abs(h.h - BOX.h) < 10, `the box is where it was drawn (${JSON.stringify(h)})`)
    must(h?.start === 0 && h.end === SEC, 'and holds for the whole recording')
    await wait(300)
    await picture('2-hidden')

    // ---------- waiting ----------
    await ui(`document.getElementById('tab-audio').click()`)
    await press('Speed up waiting')
    await saved(() => (project().speeds?.length ?? 0) > 0)
    const speeds = project().speeds ?? []
    must(speeds.length === 1 && speeds[0]!.start < WAIT.start + 1 && speeds[0]!.end > WAIT.end - 1, `the wait was found and nothing else (${JSON.stringify(speeds)})`)
    await until(`!!document.querySelector('.tl-speed')`)
    await ui(`document.querySelector('.tl-speed').click()`)
    await wait(400)
    await picture('3-faster')

    // through all of the wait in the preview: 1 s before it, about 2 s of it, and on
    await key('Home', 'Home', 36)
    for (let i = 0; i < 6; i++) await key('ArrowRight', 'ArrowRight', 39, true)
    await wait(600)
    const shown = async (): Promise<number> => Number(String(await ui(`document.querySelector('.timecode b').textContent`)).split(':').at(-1))
    const from = await shown()
    await ui(`document.querySelector('.play').click()`)
    const began = Date.now()
    /** how colourful the picture is where something moves only during the wait */
    const colours = async (): Promise<number> => Number(await ui(`(() => {
      const from = document.querySelector('.preview-picture'), c = document.createElement('canvas'), at = (v, all) => ((${(1 - part) / 2} + (v / all) * ${part}))
      c.width = 40; c.height = 24
      const x = c.getContext('2d', { willReadFrequently: true })
      x.drawImage(from, at(110, 1280) * from.width, at(390, 720) * from.height, ${(380 / 1280) * part} * from.width, ${(220 / 720) * part} * from.height, 0, 0, 40, 24)
      const d = x.getImageData(0, 0, 40, 24).data
      let most = 0
      for (let i = 0; i < d.length; i += 4) most = Math.max(most, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]))
      return most
    })()`))
    const seenAt: string[] = []
    for (const [after, moving] of [[500, false], [1900, true], [3600, false]] as const) {
      await wait(after - (Date.now() - began))
      const c = await colours()
      seenAt.push(`${(await shown()).toFixed(1)} s: ${c > 100 ? 'waiting' : 'page'}${(c > 100) === moving ? '' : ', which is wrong'}`)
      if (moving) await picture('3-playing')
    }
    must(!seenAt.join().includes('wrong') && from > 5.9, `the preview shows the right thing before, in and after the wait (${seenAt.join(', ')})`)
    const [now, sec] = [await shown(), (Date.now() - began) / 1000]
    must(Math.abs(now - from - sec) < 0.6, `the preview plays on through it (${(now - from).toFixed(1)} s in ${sec.toFixed(1)} s)`)
    await ui(`document.querySelector('.play').click()`)
    await wait(200)

    // ---------- short ----------
    const lane = JSON.parse(String(await ui(`JSON.stringify((({ left, top, width, height }) => ({ left, top, width, height }))(document.querySelector('.tl-lane.sound').getBoundingClientRect()))`))) as { left: number; top: number; width: number; height: number }
    const moment = (t: number): [number, number] => [lane.left + 20 + ((lane.width - 40) * t) / SEC, lane.top + lane.height / 3]
    await drag(moment(1.2), moment(6))
    await wait(200)
    await picture('4-marked')
    await press('Make a short')
    const short = `${dir}-short-1`
    await saved(() => existsSync(join(short, RECORDING_FILES.manifest)))
    must(existsSync(join(short, RECORDING_FILES.manifest)) && project(short).aspect === '9:16' && project(short).hidden?.length === 1, 'the short is a recording of its own, upright, and hides the same place')
    must(project().aspect !== '9:16' && project().trim === undefined, 'the long video is as it was')
    await press('Open it')
    await until(`!!document.querySelector('.preview-picture[data-ready=true]') && document.querySelector('.preview-picture').height > document.querySelector('.preview-picture').width`)
    await wait(700)
    await picture('5-short')
    await ui(`window.zoomies.listRecordings().then((all) => { if (all.length !== 2) throw new Error('not both are listed') })`)

    // ---------- export of the long one ----------
    await until(`(() => { document.querySelector('.menu-recorded, .titlebar [aria-label^="Back"], .titlebar .back')?.click(); return document.querySelectorAll('.card .poster').length === 2 })()`)
    await ui(`[...document.querySelectorAll('.card .poster')].at(-1).click()`)
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    await ui(`[...document.querySelectorAll('.titlebar .button')].find((b) => b.textContent.includes('Export')).click()`)
    await until(`!!document.querySelector('.dialog.export .switch-row')`)
    await ui(`[...document.querySelectorAll('.dialog.export .segmented button')].find((b) => b.textContent === '720p')?.click()`)
    await wait(300)
    await ui(`document.querySelector('.dialog.export .primary.big').click()`)
    await until(`!!document.querySelector('.export-name') || !!document.querySelector('.dialog.export > p')`, 120)
    const file = String(await ui(`document.querySelector('.export-name b')?.title ?? ''`))
    if (!file) throw new Error(`the export did not work: ${await ui(`document.querySelector('.dialog.export > p').textContent`)}`)
    if (process.env.CHECK_PICTURES) copyFileSync(file, join(process.env.CHECK_PICTURES, 'video.mp4'))
    const inVideo = (r: typeof BOX): typeof BOX => ({ x: Math.ceil(1280 * (1 - part) / 2 + r.x * part) + 3, y: Math.ceil(720 * (1 - part) / 2 + r.y * part) + 3, w: Math.floor(r.w * part) - 8, h: Math.floor(r.h * part) - 8 })
    const seen = [0.05, 3, 7.5, 9].map((t) => sharpest(file, t, inVideo(BOX)))
    must(seen.every((s) => s < 25), `nothing can be read there in the exported video (sharpest edges ${seen.join(', ')})`)
    must(sharpest(file, 3, inVideo({ x: 70, y: 105, w: 560, h: 90 })) > 100, 'the text beside it can')
    // ---------- sound and picture of the exported file ----------
    const raw = ff('-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1')
    const loud: number[] = []
    for (let i = 0; i + 1 < raw.length; i += 2) if (Math.abs(raw.readInt16LE(i)) > 3000) loud.push(i / 96000)
    const [s] = speeds
    const fast = { start: loud.find((t, i) => (loud[i + 1] ?? t) - t > 1) ?? NaN }
    const again = loud.find((t) => t > fast.start + 0.5) ?? NaN
    // no pause is cut out before the wait, except the first second
    const quiet = s ? s.start - (WAIT.start - 0.5) + (s.end - s.start) / s.rate + (WAIT.end + 1 - s.end) : NaN
    must(Math.abs(again - fast.start - quiet) < 0.5, `the wait takes ${(again - fast.start).toFixed(2)} s in the video instead of ${(WAIT.end + 1.5 - WAIT.start).toFixed(1)} s`)
    const pictures = ff('-i', file, '-map', '0:v', '-c', 'copy', '-f', 'framecrc', 'pipe:1').toString().split('\n').filter((l) => /^0,/.test(l)).length
    must(pictures > 60, `the video has ${pictures} pictures and ${(raw.length / 96000).toFixed(2)} s of sound`)
  } finally {
    app.kill()
    await wait(800)
    rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
  if (problems.length > 0) throw new Error(`${problems.length} not as it should be`)
}

main().then(() => process.exit(0), (e) => {
  console.error(e)
  process.exit(1)
})
