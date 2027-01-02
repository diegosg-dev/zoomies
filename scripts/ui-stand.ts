/**
 * The interface in a browser, with a stand-in for everything Electron does: for looking at it and trying it where the
 * app itself cannot start. Made-up recordings and plans in a temporary folder; edits are really saved there.
 *   npm run build && STAND_PORT=9378 npx vite-node scripts/ui-stand.ts   then open the address it prints
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { cutsOf } from '../src/main/exporter'
import { saveTake } from '../src/main/narration'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'
import type { AppSettings, LibraryItem } from '../src/shared/ipc'
import { changePlans, type PlanList } from '../src/shared/plans'
import { readRecordingMeta } from '../src/shared/recording/io'
import type { ProjectFile, RecordingManifest } from '../src/shared/recording/types'

const root = resolve(__dirname, '..')
const built = join(root, 'out/renderer')
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.webm': 'audio/webm', '.woff2': 'font/woff2' }
const read = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T
const write = (file: string, v: unknown): void => writeFileSync(file, JSON.stringify(v))

const MADE_UP = [
  { title: 'Setting up a home server', sec: 42, webcam: true, seed: 3 },
  { title: 'Why I moved to Postgres', sec: 24, webcam: true, seed: 5 },
  { title: 'Quick tour of the new dashboard', sec: 20, webcam: false, seed: 8 },
  { title: null, sec: 14, webcam: false, seed: 12 }
]
const SAID = ['Today we set up a small server at home', 'First we install the system', 'It takes about five minutes', 'Now we open the settings', 'Here you choose who may sign in', 'And that is all you need']

export async function makeRecordings(folder: string): Promise<void> {
  await Promise.all(MADE_UP.map(async ({ title, sec, webcam, seed }, i) => {
    const dir = join(folder, 'recordings', `rec-${i}`)
    if (existsSync(dir)) return
    mkdirSync(dir, { recursive: true })
    await generateTestRecording({ outDir: dir, screen: { width: 1280, height: 720 }, durationSec: sec, seed, webcam, ffmpegPath: resolveFfmpegPath(root) })
    write(join(dir, 'recording.json'), { ...read<RecordingManifest>(join(dir, 'recording.json')), createdAt: new Date(Date.UTC(2026, 11, 28 - i, 15, 11)).toISOString() })
    write(join(dir, 'project.json'), {
      ...read<ProjectFile>(join(dir, 'project.json')), ...(title ? { title } : {}), ...(webcam ? { autoViews: true } : {}),
      ...(i === 0 ? {
        captions: { enabled: true, segments: SAID.map((text, k) => ({ id: `c${k}`, startSec: 1 + k * 6, endSec: 5 + k * 6, text, words: null })) },
        chapters: [{ at: 0, title: 'Hello' }, { at: 14, title: 'Install' }, { at: 28, title: 'Settings' }], cuts: [{ start: 11, end: 13 }]
      } : {})
    })
  }))
}

const PLANS: PlanList = {
  next: 'a', plans: [
    { id: 'a', title: 'Five shortcuts I use every day', idea: 'Short and practical, for people new to Windows 11.', topics: '# Clipboard history\n- Win+V\n- https://support.microsoft.com\n# Snap windows\n- Win+Z\n# Search everything\n- Say what it replaced', state: 'planned', recordings: [] },
    { id: 'b', title: 'Self hosting in 2027', idea: 'Is it still worth it?', topics: '', state: 'idea', by: 'Claude', recordings: [] },
    { id: 'c', title: 'Setting up a home server', idea: '', topics: '# Hello', state: 'filmed', recordings: ['rec-0'] }
  ]
}

/** Runs in the browser, before the app. Everything not named here does nothing. */
const BRIDGE = `(() => {
  const listeners = {}, calls = (window.standCalls = [])
  const ask = async (name, args) => { const r = await fetch('/api/' + name, { method: 'POST', body: JSON.stringify(args) }); const v = await r.json(); if (!r.ok) throw new Error(v); return v }
  window.standSend = (name, v) => (listeners[name] ?? []).forEach((f) => f(v))
  const own = {
    version: '0.0.0', platform: new URLSearchParams(location.search).get('platform') ?? 'win32',
    pictures: {
      watch(id, cb) { cb('unavailable') }, stop() {}
    },
    async sourcePicture() {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720
      const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 1280, 720)
      g.addColorStop(0, '#3a6ea5'); g.addColorStop(1, '#8fc1e3'); x.fillStyle = g; x.fillRect(0, 0, 1280, 720)
      x.fillStyle = '#f7f7f5'; x.fillRect(180, 90, 820, 500); x.fillStyle = '#dcdcd8'; x.fillRect(180, 90, 820, 36)
      x.fillStyle = '#333'; x.font = '600 34px sans-serif'; x.fillText('An open window', 220, 190); x.fillStyle = '#1f2937'; x.fillRect(0, 676, 1280, 44)
      const b = await new Promise((ok) => c.toBlob(ok, 'image/jpeg')); return new Uint8Array(await b.arrayBuffer())
    }
  }
  window.zoomies = new Proxy(own, { get: (t, name) => name in t ? t[name] : typeof name !== 'string' ? undefined
    : /^on[A-Z]/.test(name) ? (cb) => { (listeners[name] ??= []).push(cb) }
    : (...args) => { calls.push([name, ...args]); return ask(name, args.map((a) => a instanceof Uint8Array ? { __bytes: Array.from(a) } : a)).then((v) => v && v.__bytes ? new Uint8Array(v.__bytes) : v) } })
})()`

export async function serve(folder: string, port = 0): Promise<{ url: string; server: Server }> {
  let settings: AppSettings = {
    countdown: 3, autoZoom: true, autoViews: true, motion: {}, styles: [], preferences: [], language: null, editNew: false, assistant: null, usualStyle: null, liveView: true,
    exportsFolder: join(folder, 'videos'), mic: true, systemAudio: true, webcam: false, micId: null, webcamId: null, sourceId: null, updateSource: null, autoUpdate: true
  }
  let plans = PLANS
  let topics = ''
  const recordings = join(folder, 'recordings')
  const dirOf = (d: unknown): string => {
    const dir = resolve(String(d))
    if (!dir.startsWith(recordings + sep)) throw new Error('path outside the recordings folder')
    return dir
  }
  const item = async (name: string): Promise<LibraryItem> => {
    const dir = join(recordings, name)
    const { manifest, project } = await readRecordingMeta(dir)
    const poster = join(dir, 'poster.jpg')
    return { dir, manifest, title: project.title ?? null, poster: existsSync(poster) ? `/media/${name}/poster.jpg` : null, videoSec: null, exportedAt: name === 'rec-2' ? '2026-12-27T10:00:00.000Z' : null }
  }
  const answers: Record<string, (...args: never[]) => unknown> = {
    listSources: () => [{ id: 'screen:1', kind: 'screen', name: 'Screen 1' }, { id: 'screen:2', kind: 'screen', name: 'Screen 2' }, { id: 'window:1', kind: 'window', name: 'Dashboard - Browser' }, { id: 'window:2', kind: 'window', name: 'main.ts - Editor' }],
    getSettings: () => settings,
    saveSettings: (change: Partial<AppSettings>) => (settings = { ...settings, ...change }),
    listRecordings: () => Promise.all(MADE_UP.map((_, i) => `rec-${i}`).filter((n) => existsSync(join(recordings, n))).map(item)),
    listRecoverable: () => [],
    loadRecording: async (d: string) => {
      const dir = dirOf(d)
      const meta = await readRecordingMeta(dir)
      const at = `/media/${dir.slice(recordings.length + 1)}/`
      const { video, micAudio, systemAudio, webcam } = meta.manifest.files
      const url = (f: string | null): string | null => (f ? at + f : null)
      return { meta, media: { folder: at, video: at + video, micAudio: url(micAudio), systemAudio: url(systemAudio), webcam: url(webcam) }, cuts: await cutsOf(resolveFfmpegPath(root), dir, meta), captionsDownloadBytes: 57e6, aiWasHere: false }
    },
    saveProject: (d: string, project: ProjectFile) => { write(join(dirOf(d), 'project.json'), project); return project },
    rename: async (d: string, title: string) => { const f = join(dirOf(d), 'project.json'); write(f, { ...read<ProjectFile>(f), title }) },
    voice: () => null,
    findWaits: () => [],
    savePicture: () => join(folder, 'videos', 'picture.jpg'),
    makeVersion: () => join(recordings, 'rec-0-version-1'),
    plans: () => plans,
    changePlans: (ask: Parameters<typeof changePlans>[1]) => (plans = changePlans(plans, ask, null, () => `n${Date.now()}`).list),
    saveNarration: async (d: string, bytes: { __bytes: number[] }) => saveTake(dirOf(d), new Uint8Array(bytes.__bytes)),
    planTake: (id: string) => {
      const file = plans.plans.find((p) => p.id === id)?.take
      if (!file) throw new Error('No voice recording for this plan.')
      return { __bytes: Array.from(readFileSync(join(folder, file))) }
    },
    setPlanTake: async (id: string | null, bytes: { __bytes: number[] } | null, title?: string) => {
      const file = bytes === null ? null : await saveTake(folder, new Uint8Array(bytes.__bytes))
      if (id !== null) {
        plans = { ...plans, plans: plans.plans.map((p) => (p.id !== id ? p : file ? { ...p, take: file } : (({ take: _t, ...rest }) => rest)(p))) }
      } else if (file) {
        plans = { ...plans, plans: [{ id: `n${Date.now()}`, title: title || 'Voiceover', idea: '', topics: '', state: 'planned', recordings: [], take: file }, ...plans.plans] }
      }
      return plans
    },
    topics: () => topics,
    saveTopics: (t: string) => { topics = t },
    streamStatus: () => ({ phase: 'off' }),
    assistants: () => ['claude'],
    hasAssistant: () => true,
    getUpdateStatus: () => ({ phase: 'idle', source: null })
  }
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname)
    if (path === '/bridge.js') return void res.writeHead(200, { 'content-type': TYPES['.js'] }).end(BRIDGE)
    if (path.startsWith('/api/')) {
      let body = ''
      req.on('data', (d) => (body += d)).on('end', () => {
        void (async () => (answers[path.slice(5)] as ((...a: unknown[]) => unknown) | undefined)?.(...(JSON.parse(body) as unknown[])) ?? null)().then(
          (v) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v)),
          (e: unknown) => res.writeHead(500).end(JSON.stringify(e instanceof Error ? e.message : String(e)))
        )
      })
      return
    }
    const [base, file] = path.startsWith('/media/') ? [recordings, join(recordings, path.slice(7))] : [built, join(built, path)]
    if (!file.startsWith(base + sep) || !existsSync(file) || statSync(file).isDirectory()) return void res.writeHead(404).end()
    const type = TYPES[extname(file)] ?? 'application/octet-stream'
    if (type === 'text/html') return void res.writeHead(200, { 'content-type': type }).end(readFileSync(file, 'utf8').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '<script src="/bridge.js"></script>'))
    const { size } = statSync(file)
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const end = range?.[2] ? Math.min(size - 1, Number(range[2])) : size - 1
    if (start > end) return void res.writeHead(range ? 416 : 200, range ? { 'content-range': `bytes */${size}` } : {}).end()
    res.writeHead(range ? 206 : 200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1, ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) })
    createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
  })
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/renderer/index.html`, server }
}

if (process.env.STAND_PORT) {
  const folder = process.env.STAND_DIR ?? join(tmpdir(), 'zoomies-ui-stand')
  void makeRecordings(folder).then(() => serve(folder, Number(process.env.STAND_PORT))).then(({ url }) => console.log(url))
}
