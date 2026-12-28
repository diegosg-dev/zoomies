/**
 * How long people wait for Zoomies: starting, listing sources, opening a recording, editing, exporting.
 *   npm run build && npx vite-node scripts/check-speed.ts
 * CHECK_APP=<Zoomies.exe>: a packaged app; CHECK_ROOT=<folder>: another checkout's build.
 * CHECK_SEC=<n>: length of the made-up recording (20); CHECK_STEPS=start,edit,export: only some of it.
 * Works on a made-up recording in a temporary folder, with a profile of its own; does not touch the
 * mouse, the keyboard or anybody's recordings. Takes about a minute.
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { probeMediaInfo, resolveFfmpegPath } from '../src/shared/ffmpeg'
import { RECORDING_FILES, writeRecordingMeta } from '../src/shared/recording/io'
import { defaultProjectFile, type RecordedEvent } from '../src/shared/recording/types'

const run = promisify(execFile)
const root = resolve(process.env.CHECK_ROOT ?? join(__dirname, '..'))
const SEC = Number(process.env.CHECK_SEC ?? 20)
const steps = (process.env.CHECK_STEPS ?? 'start,edit,export').split(',')
const out = join(tmpdir(), `zoomies-speed-check-${process.pid}`)
const recordings = join(out, 'recordings')
/** the made-up videos take longer to make than to test with, so they are kept for the next time */
const made = join(tmpdir(), `zoomies-speed-media-1-${SEC}`)
const PORT = 9336
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const say = (what: string, ms: number, more = ''): void => console.log(`${what.padEnd(34)} ${ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`} ${more}`)

/** A tutorial: the screen stands still three quarters of the time, a camera moves all the time, somebody talks with pauses. */
async function makeRecording(ffmpeg: string): Promise<void> {
  const dir = join(recordings, 'rec-made-up')
  mkdirSync(dir, { recursive: true })
  const events: RecordedEvent[] = []
  for (let i = 0; i < SEC * 60; i++) {
    const t = i / 60
    const x = 960 + 700 * Math.sin(t / 3)
    const y = 540 + 380 * Math.cos(t / 4)
    if (t % 6 < 2) events.push({ t, type: 'move', x, y })
    if (i % 360 === 119) events.push({ t, type: 'down', x, y, button: 'left' }, { t, type: 'click', x, y, button: 'left' }, { t: t + 0.001, type: 'up', x, y, button: 'left' })
  }
  await writeRecordingMeta(dir, {
    manifest: {
      version: 1, app: 'zoomies', createdAt: '2026-01-01T12:00:00.000Z', durationSec: SEC, status: 'complete', fps: 60, shown: [],
      screen: { width: 1920, height: 1080, scaleFactor: 1 },
      files: { video: RECORDING_FILES.video, micAudio: RECORDING_FILES.micAudio, systemAudio: null, webcam: RECORDING_FILES.webcam, events: RECORDING_FILES.events }
    },
    events: { version: 1, clock: 'seconds-since-record-start', events },
    project: { ...defaultProjectFile(), autoViews: true }
  })
  const files = [RECORDING_FILES.video, RECORDING_FILES.webcam, RECORDING_FILES.micAudio]
  if (!existsSync(made)) {
    const making = `${made}.${process.pid}`
    mkdirSync(making, { recursive: true })
    await makeMedia(ffmpeg, making)
    renameSync(making, made)
  }
  for (const f of files) copyFileSync(join(made, f), join(dir, f))
}

async function makeMedia(ffmpeg: string, dir: string): Promise<void> {
  const lines = join(out, 'lines.txt')
  await writeFile(lines, Array.from({ length: 160 }, (_, i) => `${String(i + 1).padStart(3)}  const line${i} = render(scene, { zoom: ${(i * 7) % 13}, at: ${i * 31} })`).join('\n'))
  const text = lines.replaceAll('\\', '/').replace(':', '\\:')
  await Promise.all([
    // like the recorder writes it: equal pictures left out, a complete one every two seconds
    run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=0x1e1e24:s=1920x1080:r=60:d=${SEC}`,
      '-vf', `drawtext=fontfile='C\\:/Windows/Fonts/consola.ttf':textfile='${text}':fontsize=22:fontcolor=0xd8d8e0:x=90:y=40-300*(floor(t/8)+min(1\\,mod(t\\,8)/2)),mpdecimate=hi=0:lo=0:frac=0:max=14,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-bf', '0', '-fps_mode', 'vfr', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-t', String(SEC), join(dir, RECORDING_FILES.video)]),
    run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `gradients=s=1280x720:r=30:d=${SEC}:speed=0.03:seed=5,noise=alls=8:allf=t,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'baseline', '-b:v', '12M', '-g', '102', '-keyint_min', '102', join(dir, RECORDING_FILES.webcam)]),
    run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `aevalsrc='if(lt(mod(t,9),7),0.3*sin(2*PI*220*t)*(0.6+0.4*sin(9*t)),0.0005*sin(700*t))':s=48000:d=${SEC}`, '-c:a', 'pcm_s16le', '-ac', '2', join(dir, RECORDING_FILES.micAudio)])
  ])
}

type Eval = (code: string) => Promise<unknown>
async function connect(): Promise<Eval> {
  for (let i = 0; i < 1500; i++, await wait(20)) {
    const pages = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/renderer/index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    let id = 0
    const waiting = new Map<number, (m: Answer) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as Answer & { id: number }; waiting.get(m.id)?.(m) }
    return async (expression) => {
      const { result } = await new Promise<Answer>((ok) => {
        waiting.set(++id, ok)
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
      })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed in the window')
      return result?.result.value
    }
  }
  throw new Error('the app did not open')
}
interface Answer { result?: { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }

async function main(): Promise<void> {
  mkdirSync(recordings, { recursive: true })
  const ffmpeg = resolveFfmpegPath(join(__dirname, '..'))
  await makeRecording(ffmpeg)
  const packaged = process.env.CHECK_APP || undefined
  const began = performance.now()
  const app = spawn(packaged ?? join(__dirname, '../node_modules/electron/dist/electron.exe'),
    [...(packaged ? [] : [root]), `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${PORT}`],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, ZOOMIES_RECORDINGS_DIR: recordings, ZOOMIES_EXPORTS_DIR: join(out, 'videos') }, stdio: process.env.CHECK_LOG ? 'inherit' : 'ignore', cwd: root })
  try {
    const ui = await connect()
    const until = async (code: string, ms = 60000): Promise<void> => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(15)) if (await ui(code).catch(() => false)) return
      throw new Error(`timed out: ${code}`)
    }
    await until(`!!document.querySelector('.dock')`)
    say('start: buttons are there', performance.now() - began)
    await until(`!!document.querySelector('.record:not(:disabled)')`)
    say('start: ready to record', performance.now() - began)
    await wait(2500)
    if (steps.includes('start')) {
      for (const pictures of [false, true]) {
        const took = (await ui(`(async () => { const all = []; for (let i = 0; i < 4; i++) { const t = performance.now(); await zoomies.listSources(${pictures}); all.push(performance.now() - t) } return all })()`)) as number[]
        say(pictures ? 'sources with their pictures' : 'names of the sources', took.sort((a, b) => a - b)[1]!, `(${took.map((t) => t.toFixed(0)).join(', ')})`)
      }
    }
    await ui(`document.querySelector('.menu-recorded').click()`)
    let t = performance.now()
    await until(`(() => { const b = document.querySelector('.card .poster'); b?.click(); return !!b })()`)
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    say('open a recording', performance.now() - t)
    await wait(1500)
    if (steps.includes('edit')) {
      // dragging a slider: what one step takes until the next picture can be shown
      const took = (await ui(`(async () => {
        const all = []
        for (let i = 0; i < 24; i++) {
          const r = document.querySelector('.inspector input[type=range], aside input[type=range], input[type=range]')
          const t = performance.now()
          r.value = String(Number(r.min) + ((Number(r.max) - Number(r.min)) * (i % 12 + 1)) / 14)
          r.dispatchEvent(new Event('input', { bubbles: true }))
          await new Promise((ok) => setTimeout(ok, 0))
          all.push(performance.now() - t)
          await new Promise((ok) => setTimeout(ok, 30))
        }
        return all
      })()`)) as number[]
      took.sort((a, b) => a - b)
      say('one step of a slider', took[12]!, `(at worst ${Math.round(took.at(-1)!)} ms)`)
    }
    if (steps.includes('export')) {
      await ui(`document.querySelector('.titlebar .primary').click()`)
      await until(`!!document.querySelector('dialog .primary.big')`)
      await wait(2500) // as long as people take to look at the choices
      t = performance.now()
      await ui(`document.querySelector('dialog .primary.big').click()`)
      await until(`!!document.querySelector('.export-name b') || !!document.querySelector('dialog > p')`, 100_000)
      const ms = performance.now() - t
      const path = (await ui(`document.querySelector('.export-name b')?.title`)) as string | undefined
      if (!path) throw new Error(`the export failed: ${String(await ui(`document.querySelector('dialog > p').innerText`))}`)
      const { bytes, seconds } = { bytes: (await stat(path)).size, seconds: probeMediaInfo(ffmpeg, path).durationSec }
      say('export with camera, 1080p60', ms, `for ${seconds.toFixed(1)} s of video, ${(bytes / 1e6).toFixed(1)} MB: ${((seconds * 1000) / ms).toFixed(2)}x as fast as playing it`)
      if (process.env.CHECK_KEEP) copyFileSync(path, process.env.CHECK_KEEP)
    }
  } finally {
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    await wait(1200)
    // a virus scanner may still hold a file: say so instead of losing the numbers
    try { rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch { console.error(`could not remove ${out}`) }
  }
}
const limit = setTimeout(() => { console.error('gave up after 150 s'); process.exit(2) }, 150_000)
void main().then(() => { clearTimeout(limit); process.exit(0) }, (e) => { console.error(e); process.exit(1) })
