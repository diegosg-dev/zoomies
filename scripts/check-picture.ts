/**
 * Does the graphics card draw the same picture as an ordinary canvas? The tests cannot tell: they only have the canvas.
 * Compiles the real shaders in a browser without a window and compares every scene of check-picture.page.ts. Needs no graphics card.
 *   npm run check:picture
 * BROWSER=<path of Chrome, Chromium or Edge> if it is not found, KEEP=<folder> keeps the pictures (.ppm),
 * AGAINST=<folder with another version of Zoomies> also compares the graphics card's pictures with what that version draws.
 */
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'

/** The card sharpens on purpose, which only moves light between neighbours. So squares of this many pixels are compared: they show what is missing, misplaced or has another colour. */
const SQUARE = 16
/** of 255: on average, and in the worst square */
const MOST_APART = 2.5
const MOST_IN_A_SQUARE = 12
/** the blurred backdrop is made in two different ways, so it only has to be alike */
const BLURRED = { mean: 4, square: 36 }
const LONGEST_MS = 240_000

type Drawn = Map<string, { width: number; height: number; px: Buffer }>
const here = resolve(import.meta.dirname, '..')
const browser = process.env.BROWSER ?? [
  '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].find((p) => existsSync(p))
if (!browser) {
  console.error('No browser found, set BROWSER')
  process.exit(2)
}

/** Everything the page draws with the code in `root`. */
async function drawnBy(root: string): Promise<{ card: Drawn; canvas: Drawn; blurred: Set<string> }> {
  const began = performance.now()
  const work = mkdtempSync(join(tmpdir(), 'zoomies-picture-'))
  const drawn = { card: new Map() as Drawn, canvas: new Map() as Drawn, blurred: new Set<string>() }
  try {
    const entry = join(root, 'scripts', 'check-picture.page.ts')
    if (root !== here) cpSync(join(here, 'scripts', 'check-picture.page.ts'), entry)
    const made = await build({
      root, configFile: false, logLevel: 'error',
      build: { write: false, minify: false, lib: { entry, formats: ['iife'], name: 'page', fileName: 'page' } }
    })
    const code = (Array.isArray(made) ? made : [made]).flatMap((m) => ('output' in m ? m.output : [])).flatMap((o) => (o.type === 'chunk' ? [o.code] : [])).join('\n')
    let over!: (problem: string) => void
    const finished = new Promise<string>((r) => (over = r))
    const server = createServer((req, res) => {
      const at = new URL(req.url!, 'http://x')
      const parts: Buffer[] = []
      req.on('data', (d: Buffer) => parts.push(d))
      req.on('end', () => {
        const body = Buffer.concat(parts)
        if (at.pathname === '/picture') {
          const q = at.searchParams
          if (process.env.TIMES) console.log(((performance.now() - began) / 1000).toFixed(1), q.get('by'), q.get('name'))
          if (q.get('blurred')) drawn.blurred.add(q.get('name')!)
          drawn[q.get('by') as 'card' | 'canvas'].set(q.get('name')!, { width: Number(q.get('width')), height: Number(q.get('height')), px: body })
        } else if (at.pathname === '/done') over(body.toString())
        res.setHeader('content-type', at.pathname === '/page.js' ? 'text/javascript' : 'text/html')
        res.end(at.pathname === '/page.js' ? code : at.pathname === '/' ? '<!doctype html><meta charset="utf-8"><script src="page.js"></script>' : '')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const proc = spawn(browser!, [
      '--headless=new', '--no-sandbox', '--no-first-run', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
      `--user-data-dir=${join(work, 'browser')}`, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    ], { stdio: 'ignore' })
    const ended = new Promise<void>((r) => proc.once('close', () => r()))
    const timer = setTimeout(() => over('the browser did not finish in time'), LONGEST_MS)
    proc.once('error', (e) => over(String(e)))
    void ended.then(() => over('the browser closed too early'))
    const problem = await finished
    clearTimeout(timer)
    proc.kill()
    await ended
    server.close()
    server.closeAllConnections()
    if (problem) throw new Error(problem)
    return drawn
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

function apart(a: Buffer, b: Buffer): { mean: number; most: number } {
  if (a.length !== b.length || a.length === 0) return { mean: 255, most: 255 }
  let [sum, most, n] = [0, 0, 0]
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue
    const d = Math.abs(a[i]! - b[i]!)
    sum += d
    n++
    if (d > most) most = d
  }
  return { mean: sum / n, most }
}

const [now, before] = await Promise.all([drawnBy(here), process.env.AGAINST ? drawnBy(resolve(process.env.AGAINST)) : null])
/** The same by squares. */
function squaresApart(a: Buffer, b: Buffer, width: number, height: number): { mean: number; most: number } {
  if (a.length !== b.length || a.length === 0) return { mean: 255, most: 255 }
  const across = Math.ceil(width / SQUARE)
  const sums = new Float64Array(across * Math.ceil(height / SQUARE) * 3)
  const many = new Float64Array(sums.length)
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) for (let c = 0; c < 3; c++) {
    const s = (Math.floor(y / SQUARE) * across + Math.floor(x / SQUARE)) * 3 + c
    sums[s]! += a[i + c]! - b[i + c]!
    many[s]!++
  }
  const each = sums.map((v, s) => Math.abs(v / many[s]!))
  return { mean: each.reduce((x, y) => x + y, 0) / each.length, most: each.reduce((x, y) => Math.max(x, y), 0) }
}

let bad = 0
for (const [name, p] of now.card) {
  const d = squaresApart(p.px, now.canvas.get(name)?.px ?? Buffer.alloc(0), p.width, p.height)
  const most = now.blurred.has(name) ? BLURRED : { mean: MOST_APART, square: MOST_IN_A_SQUARE }
  const ok = d.mean <= most.mean && d.most <= most.square
  if (!ok) bad++
  let line = `${ok ? 'ok ' : 'BAD'} ${name.padEnd(32)} card and canvas ${d.mean.toFixed(2)} apart (worst square ${d.most.toFixed(1)})`
  if (before) {
    const o = apart(p.px, before.card.get(name)?.px ?? Buffer.alloc(0))
    line += `; other version ${o.mean.toFixed(3)} (most ${o.most})`
  }
  console.log(line)
  if (process.env.KEEP) {
    mkdirSync(process.env.KEEP, { recursive: true })
    for (const by of ['card', 'canvas'] as const) {
      const { width, height, px } = now[by].get(name)!
      const rgb = Buffer.alloc(width * height * 3)
      for (let i = 0; i < width * height; i++) px.copy(rgb, i * 3, i * 4, i * 4 + 3)
      writeFileSync(join(process.env.KEEP, `${name.replace(/\W+/g, '-')}-${by}.ppm`), Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), rgb]))
    }
  }
}
console.log(bad === 0 ? `${now.card.size} scenes: the shaders compile and draw what the canvas draws` : `${bad} of ${now.card.size} scenes are too far apart`)
process.exit(bad === 0 ? 0 : 1)
