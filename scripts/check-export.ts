/**
 * Can a video for another editing program be cut there without picture and sound drifting apart?
 *   npm run check:export
 * Exports one made-up recording in the real app, once as usual and once with a constant frame rate, and reads the
 * files like a simple editing program: picture number n belongs at n / fps, whatever time the file gives it.
 * The recording has flashes with a beep, still stretches and silences that are cut out. Works in a temporary folder,
 * with a profile of its own; does not touch mouse or keyboard. CHECK_PICTURES=<folder>: keep the videos. About a minute.
 */
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { RECORDING_FILES, writeRecordingMeta } from '../src/shared/recording/io'
import { defaultProjectFile } from '../src/shared/recording/types'

const root = resolve(__dirname, '..')
const out = join(tmpdir(), `zoomies-export-check-${process.pid}`)
const dir = join(out, 'recordings', 'rec-made-up')
const PORT = 9338
const SEC = 60
const FPS = 60
/** a flash and a beep at 2 s, 9 s, 16 s and so on, 0.2 s long; talking from 1 to 5 s of every seven */
const EVERY = 7
const windows = process.platform === 'win32'
const ffmpeg = resolveFfmpegPath(root)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const ff = (...args: string[]): Buffer => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: 1 << 29, windowsHide: true })
const problems: string[] = []
const must = (yes: boolean, what: string): void => {
  console.log(`${yes ? 'ok ' : 'NOT'} ${what}`)
  if (!yes) problems.push(what)
}

async function makeRecording(): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await writeRecordingMeta(dir, {
    manifest: {
      version: 1, app: 'zoomies', createdAt: '2026-01-01T12:00:00.000Z', durationSec: SEC, status: 'complete', fps: FPS, shown: [],
      screen: { width: 1280, height: 720, scaleFactor: 1 },
      files: { video: RECORDING_FILES.video, micAudio: RECORDING_FILES.micAudio, systemAudio: null, webcam: null, events: RECORDING_FILES.events }
    },
    events: { version: 1, clock: 'seconds-since-record-start', events: [] },
    // the voice as it was recorded: taking noise out would take the beeps for noise
    project: { ...defaultProjectFile(), audio: { clean: false, even: false } }
  })
  const flash = `between(mod(t\\,${EVERY})\\,2\\,2.199)`
  ff('-y', '-f', 'lavfi', '-i', `color=0x202028:s=1280x720:r=${FPS}:d=${SEC}`, '-vf', `drawbox=c=white:t=fill:enable='${flash}',mpdecimate=hi=0:lo=0:frac=0:max=14,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '0', '-fps_mode', 'vfr', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-t', String(SEC), join(dir, RECORDING_FILES.video))
  ff('-y', '-f', 'lavfi', '-i', `aevalsrc='if(between(mod(t,${EVERY}),2,2.2),0.6*sin(2*PI*3000*t),if(between(mod(t,${EVERY}),1,5),0.12*sin(2*PI*200*t),0))':s=48000:d=${SEC}`,
    '-c:a', 'pcm_s16le', join(dir, RECORDING_FILES.micAudio))
}

/** Numbers of the pictures where a flash begins. */
function flashes(file: string): number[] {
  const light = ff('-i', file, '-fps_mode', 'passthrough', '-vf', 'crop=iw/4:ih/4,scale=1:1:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1')
  return [...light].flatMap((v, i) => (v > 128 && (light[i - 1] ?? 0) <= 128 ? [i] : []))
}

/** Seconds at which a beep begins, to the millisecond. */
function beeps(file: string): number[] {
  const raw = ff('-i', file, '-ac', '1', '-ar', '48000', '-af', 'highpass=f=1800,highpass=f=1800', '-f', 's16le', 'pipe:1')
  const found: number[] = []
  let last = -Infinity
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (Math.abs(raw.readInt16LE(i)) < 4000) continue
    const t = i / 2 / 48000
    if (t - last > 0.5) found.push(t)
    last = t
  }
  return found
}

/** When each picture is shown, in the units of the file, and how many of them make a second. */
function times(file: string): { at: number[]; perSec: number } {
  const text = ff('-i', file, '-map', '0:v', '-c', 'copy', '-copyts', '-f', 'framecrc', 'pipe:1').toString()
  const [, one, per] = /#tb 0: (\d+)\/(\d+)/.exec(text)!
  return { at: text.split('\n').filter((l) => /^0,/.test(l)).map((l) => Number(l.split(',')[2])).sort((a, b) => a - b), perSec: Number(per) / Number(one) }
}

interface Answer { id: number; result?: { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }
async function connect(): Promise<(code: string) => Promise<unknown>> {
  for (let i = 0; i < 300; i++, await wait(100)) {
    const pages = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/renderer/index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    let id = 0
    const waiting = new Map<number, (m: Answer) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as Answer; waiting.get(m.id)?.(m) }
    return async (expression) => {
      const { result } = await new Promise<Answer>((ok) => {
        waiting.set(++id, ok)
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
      })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed in the window')
      return result?.result?.value
    }
  }
  throw new Error('the app did not open')
}

async function main(): Promise<void> {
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
    const ui = await connect()
    const until = async (code: string, sec = 20): Promise<void> => {
      for (const end = Date.now() + sec * 1000; !(await ui(code)); await wait(100)) if (Date.now() > end) throw new Error(`waited too long for ${code}`)
    }
    // through the window, as a person does it
    await until(`(() => { document.querySelector('.menu-recorded')?.click(); return !!document.querySelector('.card .poster') })()`)
    await ui(`document.querySelector('.card .poster').click()`)
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    const make = async (steady: boolean): Promise<{ file: string; sec: number }> => {
      await ui(`[...document.querySelectorAll('.titlebar .button')].find((b) => b.textContent.includes('Export')).click()`)
      await until(`!!document.querySelector('.dialog.export .switch-row')`)
      await ui(`[...document.querySelectorAll('.dialog.export .segmented button')].find((b) => b.textContent === '720p')?.click()`)
      if (steady) await ui(`document.querySelector('.dialog.export .switch-row input').click()`)
      await wait(300)
      const began = performance.now()
      await ui(`document.querySelector('.dialog.export .primary.big').click()`)
      await until(`!!document.querySelector('.export-name') || !!document.querySelector('.dialog.export > p')`, 120)
      const file = await ui(`document.querySelector('.export-name b')?.title ?? ''`)
      if (!file) throw new Error(`the export did not work: ${await ui(`document.querySelector('.dialog.export > p').textContent`)}`)
      await ui(`document.querySelector('.dialog.export header button').click()`)
      await wait(300)
      return { file: String(file), sec: (performance.now() - began) / 1000 }
    }
    const read = (x: { file: string; sec: number }, name: string): { off: number[]; uneven: number; pictures: number } => {
      const { at, perSec } = times(x.file)
      const [seen, heard] = [flashes(x.file), beeps(x.file)]
      const off = seen.map((n, i) => n / FPS - (heard[i] ?? NaN))
      const uneven = at.filter((t, i) => i > 0 && Math.abs((t - at[i - 1]!) / perSec - 1 / FPS) > 0.0002).length
      console.log(`${name}: ${at.length} pictures, ${uneven} uneven gaps, ${(statSync(x.file).size / 1e6).toFixed(2)} MB, made in ${x.sec.toFixed(1)} s; picture against sound: ${off.map((o) => `${Math.round(o * 1000)}`).join(', ')} ms`)
      must(seen.length === heard.length && seen.length === Math.ceil((SEC - 2) / EVERY), `${name}: every flash and every beep is there (${seen.length} and ${heard.length})`)
      return { off, uneven, pictures: at.length }
    }
    const usual = await make(false)
    const steady = await make(true)
    if (process.env.CHECK_PICTURES) {
      mkdirSync(process.env.CHECK_PICTURES, { recursive: true })
      copyFileSync(usual.file, join(process.env.CHECK_PICTURES, 'usual.mp4'))
      copyFileSync(steady.file, join(process.env.CHECK_PICTURES, 'steady.mp4'))
    }
    const a = read(usual, 'usual')
    const b = read(steady, 'constant')
    must(a.off.some((o) => Math.abs(o) > 0.5), 'this check notices a varying frame rate')
    must(b.uneven === 0, 'every picture lasts equally long')
    must(b.off.every((o) => Math.abs(o) < 0.03), 'counted by pictures, sound and picture stay within 30 ms from start to end')
    const length = b.pictures / FPS
    must(length < SEC - 5, `silences were cut out (${length.toFixed(1)} of ${SEC} s are left)`)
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
