#!/usr/bin/env node
// Draws everything in brand/files from kit.ts and art.ts: node brand/make.mjs
// Needs Edge or Chrome (BROWSER=<path> to choose one). Loads nothing from the internet.
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { C, letteringSvg } from './art.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const out = join(here, 'files')
mkdirSync(out, { recursive: true })

const browser = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p))
if (!browser) throw new Error('No Edge or Chrome found. Set BROWSER to its path.')

const code = ['art.ts', 'kit.ts']
  .map((f) => stripTypeScriptTypes(readFileSync(join(here, f), 'utf8')).replace(/^import .*$/gm, '').replace(/^export /gm, ''))
  .join('\n')
const font = `data:font/woff2;base64,${readFileSync(join(here, '../node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-standard-normal.woff2')).toString('base64')}`
const work = mkdtempSync(join(tmpdir(), 'zoomies-brand-'))
try {
  const page = join(work, 'page.html')
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><pre id="out"></pre><script type="module">${code}
    const done = (v) => { document.getElementById('out').textContent = JSON.stringify(v) }
    drawAll(${JSON.stringify(font)}).then(done, (e) => done({ error: String(e?.stack ?? e) }))</script>`)
  const { stdout } = await promisify(execFile)(browser, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(work, 'profile')}`, '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(page).href], { maxBuffer: 1 << 28, timeout: 60000 })
  const made = /<pre id="out">([^<]+)<\/pre>/.exec(stdout)?.[1]
  if (!made) throw new Error('The browser drew nothing.')
  const pictures = JSON.parse(made)
  if (pictures.error) throw new Error(pictures.error)
  for (const [name, url] of Object.entries(pictures)) writeFileSync(join(out, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'))
  console.log(`${Object.keys(pictures).length} pictures`)
} finally {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* the browser may still hold its profile */ }
}

// the logos as shapes, for anything that needs them sharp at every size
const ball = `<g transform="translate(354 354) rotate(28.6)"><clipPath id="b"><circle r="50"/></clipPath><circle r="50" fill="${C.ball}"/><g clip-path="url(#b)" fill="none"><circle cx="-10" cy="-12.5" r="52.5" stroke="${C.ballDeep}" stroke-width="25"/><circle cx="-67.5" r="47.5" stroke="#fff" stroke-width="8.5"/><circle cx="67.5" r="47.5" stroke="#fff" stroke-width="8.5"/></g></g>`
const z = (color) => `<path d="M148 158H352L160 354H254" fill="none" stroke="${color}" stroke-width="60" stroke-linecap="round" stroke-linejoin="round"/>`
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>\n`
writeFileSync(join(out, 'mark.svg'), svg(`<rect x="16" y="16" width="480" height="480" rx="112" fill="${C.ember}"/>${z('#fff')}${ball}`))
writeFileSync(join(out, 'mark-small.svg'), svg(`<rect width="512" height="512" rx="120" fill="${C.ember}"/>${z('#fff')}<circle cx="354" cy="354" r="50" fill="${C.ball}"/>`))
writeFileSync(join(out, 'mark-one-colour.svg'), svg(`${z(C.ink)}<circle cx="354" cy="354" r="50" fill="${C.ink}"/>`))
// the app's icon is the same logo; `npm run icon` turns it into the PNG and the ICO
for (const [from, to] of [['mark.svg', 'icon.svg'], ['mark-small.svg', 'icon-small.svg']]) copyFileSync(join(out, from), join(here, '../assets', to))
const word = (letters, dot) => letteringSvg().replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(' aria-hidden="true"', '').replace('currentColor', letters).replace(/fill="#ff5b2e"/, `fill="${dot}"`) + '\n'
writeFileSync(join(out, 'wordmark-on-colour.svg'), word('#fff', C.ball))
writeFileSync(join(out, 'wordmark-on-light.svg'), word(C.ink, C.ember))
console.log('5 logos')

// how readable each pair of colours is (4.5 for text, 3 for large letters)
const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return ((x + 0.05) / (y + 0.05)).toFixed(1) }
for (const [a, b] of [['ink', 'ember'], ['white', 'ember'], ['ink', 'sky'], ['white', 'ink'], ['ember', 'ink'], ['ball', 'ink'], ['ball', 'ember'], ['ink', 'ball']]) console.log(`${a} on ${b}: ${ratio(C[a], C[b])}`)
