/**
 * Pictures of the real app for the page: records scene.ts as if on a screen, opens it in the app's own interface and photographs that.
 *   npm i --no-save playwright-core
 *   APP=<checkout of main, after npm ci and npm run build> node pictures/make.mjs
 * CHROMIUM=<program>: another browser. The folder with the recordings is kept in $WORK when that is set.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { SEC, WAIT, events, loudAt, manifest, project } from './recording.mjs'

const { chromium } = await import('playwright-core')
const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const app = resolve(process.env.APP ?? '')
if (!process.env.APP || !existsSync(join(app, 'out/renderer/renderer/index.html'))) throw new Error('APP has to be a checkout of main with a finished build')
const work = process.env.WORK ?? mkdtempSync(join(tmpdir(), 'zoomies-pictures-'))
const FPS = 10
const json = (file, v) => writeFileSync(file, JSON.stringify(v))
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args])

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/local/bin/chromium', args: ['--no-sandbox', '--enable-unsafe-swiftshader'] })
let stand
try {
  /* ---------- film it ---------- */
  const filmed = join(work, 'filmed')
  if (!existsSync(join(filmed, 'mic.wav'))) {
    mkdirSync(join(filmed, 'frames'), { recursive: true })
    const vite = await createServer({ root: site, configFile: false, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
    await vite.listen()
    const page = await browser.newPage()
    await page.goto(`${vite.resolvedUrls.local[0]}pictures/blank.html`)
    const loud = Array.from({ length: SEC * FPS }, (_, i) => loudAt(i / FPS))
    for (let from = 0; from < loud.length; from += 50) {
      const shots = await page.evaluate(async ([from, loud, fps]) => {
        const { drawScreen, drawFace } = await import('/pictures/scene.ts')
        await Promise.all([500, 650, 750, 850].map((w) => document.fonts.load(`${w} 40px "Mona Sans"`)))
        const [a, b] = [Object.assign(document.createElement('canvas'), { width: 1600, height: 900 }), Object.assign(document.createElement('canvas'), { width: 640, height: 360 })]
        return loud.map((v, i) => {
          drawScreen(a.getContext('2d'), (from + i) / fps)
          drawFace(b.getContext('2d'), 640, 360, (from + i) / fps, v)
          return [a, b].map((x) => x.toDataURL('image/jpeg', 0.95).split(',')[1])
        })
      }, [from, loud.slice(from, from + 50), FPS])
      shots.forEach((pair, i) => pair.forEach((data, k) => writeFileSync(join(filmed, 'frames', `${'ab'[k]}${from + i}.jpg`), Buffer.from(data, 'base64'))))
    }
    await page.close()
    await vite.close()
    for (const [k, name] of [['a', 'video'], ['b', 'webcam']]) {
      ffmpeg('-framerate', String(FPS), '-i', join(filmed, 'frames', `${k}%d.jpg`), '-c:v', 'libx264', '-crf', '14', '-g', '5', '-pix_fmt', 'yuv420p', join(filmed, `${name}.mp4`))
    }
    // a voice as far as a waveform shows it
    const rate = 16000
    const pcm = Buffer.alloc(SEC * rate * 2)
    let noise = 7
    for (let i = 0; i < SEC * rate; i++) {
      noise = (noise * 16807) % 2147483647
      pcm.writeInt16LE(Math.round((noise / 2147483647 - 0.5) * 24000 * (loudAt(i / rate) || 0.004)), i * 2)
    }
    writeFileSync(join(filmed, 'mic.raw'), pcm)
    ffmpeg('-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', join(filmed, 'mic.raw'), '-ar', '48000', join(filmed, 'mic.wav'))
  }

  /* ---------- one recording for each picture ---------- */
  const key = { id: 'h1', start: 0, end: SEC, x: 176, y: 366, w: 868, h: 104 }
  const RECORDINGS = [
    project({}),
    project({ speeds: [WAIT] }),
    project({ hidden: [key], cutSilences: false }),
    project({ title: 'How to set up a ball machine (short)', aspect: '9:16', trim: { start: 30.8, end: 38.6 }, cuts: [], mistakes: [], zoomStrength: 0.55 })
  ]
  rmSync(join(work, 'recordings'), { recursive: true, force: true })
  RECORDINGS.forEach((p, i) => {
    const dir = join(work, 'recordings', `rec-${i}`)
    mkdirSync(dir, { recursive: true })
    for (const f of ['video.mp4', 'webcam.mp4', 'mic.wav']) execFileSync('cp', [join(filmed, f), dir])
    json(join(dir, 'recording.json'), manifest())
    json(join(dir, 'events.json'), events())
    json(join(dir, 'project.json'), p)
  })

  /* ---------- the app's interface, and the camera ---------- */
  stand = spawn('npx', ['vite-node', 'scripts/ui-stand.ts'], { cwd: app, env: { ...process.env, STAND_PORT: '9378', STAND_DIR: work }, detached: true })
  const url = await new Promise((ok, no) => {
    stand.stdout.on('data', (d) => /http\S+/.test(String(d)) && ok(/http\S+/.exec(String(d))[0]))
    stand.stderr.on('data', (d) => console.error(String(d)))
    stand.on('exit', () => no(new Error('the interface did not start')))
  })
  const out = join(site, 'public/app')
  mkdirSync(out, { recursive: true })
  const SHOTS = [
    { name: 'mistake', rec: 0, tab: 'cuts', at: 5.2 },
    { name: 'waiting', rec: 1, tab: 'cuts', at: 16.4 },
    { name: 'hide', rec: 2, tab: 'hide', at: 22.4 },
    { name: 'short', rec: 3, tab: 'look', at: 34.9 }
  ]
  await Promise.all(SHOTS.map(async ({ name, rec, tab, at }) => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 833 }, deviceScaleFactor: 2 })
    page.on('pageerror', (e) => console.error(name, e.message))
    await page.goto(url)
    await page.click('.menu-recorded')
    await page.locator('.card-text h3 button').nth(rec).click()
    await page.waitForSelector('.preview-picture[data-ready=true]')
    await page.click(`#tab-${tab}`)
    // the playhead, by clicking on the scale of the timeline, whose first and last second are at 104 and 1348
    const lane = await page.locator('.tl-lane.sound').boundingBox()
    await page.mouse.click(104 + (1244 * at) / SEC, lane.y - 98)
    await page.mouse.move(600, 20)
    await page.waitForTimeout(3500)
    const png = join(work, `${name}.png`)
    await page.screenshot({ path: png })
    // large enough to stay sharp when the page zooms in
    ffmpeg('-i', png, '-c:v', 'libwebp', '-quality', '82', '-compression_level', '6', join(out, `${name}.webp`))
    await page.close()
  }))
} finally {
  await browser.close()
  if (stand?.pid) try { process.kill(-stand.pid) } catch { /* gone already */ }
  if (!process.env.WORK) rmSync(work, { recursive: true, force: true })
}
