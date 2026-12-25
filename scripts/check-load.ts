/**
 * How much memory and processor Zoomies takes on the start screen and while live.
 *   npm run build && npx vite-node scripts/check-load.ts
 * CHECK_APP=<Zoomies.exe>: a packaged app; CHECK_ROOT=<folder>: another checkout's build.
 * Shows a small test window of its own; does not touch mouse or keyboard. Takes about a minute.
 * Memory is what is reserved by all its processes; processor is of the whole computer and
 * only comparable between runs on an equally busy one.
 */
import koffi from 'koffi'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { cpus, getPriority, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(process.env.CHECK_ROOT ?? join(__dirname, '..'))
const out = join(tmpdir(), `zoomies-load-check-${process.pid}`)
const PORT = 9335
const TITLE = 'Zoomies load check'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const findWindow = koffi.load('user32.dll').func('intptr __stdcall FindWindowW(str16 cls, str16 title)')

const testWindow = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;using System.Drawing;using System.Windows.Forms;
public class F:Form{int n;Font f=new Font("Consolas",12);protected override bool ShowWithoutActivation{get{return true;}}
 protected override CreateParams CreateParams{get{var c=base.CreateParams;c.ExStyle|=0x08000000;return c;}}
 public F(){Text="${TITLE}";StartPosition=FormStartPosition.Manual;DoubleBuffered=true;Location=new Point(40,40);ClientSize=new Size(1280,720);
  var t=new Timer();t.Interval=33;t.Tick+=(a,b)=>{n++;Invalidate();};t.Start();}
 protected override void OnPaint(PaintEventArgs e){for(int i=0;i<36;i++)e.Graphics.DrawString("line "+(i+n/3)+" the quick brown fox jumps over the lazy dog",f,Brushes.Black,80,i*20-(n%3)*6);}}
'@
$w=New-Object F;$w.Add_Shown({[Console]::Out.WriteLine('shown');[Console]::Out.Flush()});[Windows.Forms.Application]::Run($w)`

// Windows is asked directly: on a busy computer, every start of PowerShell takes seconds
const k32 = koffi.load('kernel32.dll')
const ENTRY = koffi.struct('PROCESSENTRY32W', { size: 'uint32', usage: 'uint32', pid: 'uint32', heap: 'uintptr', module: 'uint32', threads: 'uint32', parent: 'uint32', base: 'int32', flags: 'uint32', name: koffi.array('char16', 260, 'String') })
const COUNTERS = koffi.struct('COUNTERS', { size: 'uint32', faults: 'uint32', peakSet: 'size_t', set: 'size_t', a: 'size_t', b: 'size_t', c: 'size_t', d: 'size_t', pagefile: 'size_t', peakPagefile: 'size_t', reserved: 'size_t' })
const Snapshot = k32.func('intptr __stdcall CreateToolhelp32Snapshot(uint32 flags, uint32 pid)')
const First = k32.func('bool __stdcall Process32FirstW(intptr h, _Inout_ PROCESSENTRY32W *e)')
const Next = k32.func('bool __stdcall Process32NextW(intptr h, _Inout_ PROCESSENTRY32W *e)')
const OpenProcess = k32.func('intptr __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)')
const CloseHandle = k32.func('bool __stdcall CloseHandle(intptr h)')
const Memory = k32.func('bool __stdcall K32GetProcessMemoryInfo(intptr h, _Inout_ COUNTERS *c, uint32 size)')
const Times = k32.func('bool __stdcall GetProcessTimes(intptr h, _Out_ uint64 *made, _Out_ uint64 *ended, _Out_ uint64 *kernel, _Out_ uint64 *user)')
const QUERY = 0x1000

interface Proc { pid: number; kind: string; mb: number; cpu: number }
/** what Chromium calls its processes */
const kinds = async (): Promise<Map<number, string>> => {
  const { webSocketDebuggerUrl } = (await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json())) as { webSocketDebuggerUrl: string }
  const ws = new WebSocket(webSocketDebuggerUrl)
  await new Promise((ok) => (ws.onopen = ok))
  const answer = new Promise<{ result: { processInfo: { type: string; id: number }[] } }>((ok) => (ws.onmessage = (e) => ok(JSON.parse(String(e.data)))))
  ws.send(JSON.stringify({ id: 1, method: 'SystemInfo.getProcessInfo' }))
  const found = new Map((await answer).result.processInfo.map((p) => [p.id, p.type]))
  ws.close()
  return found
}
const processes = async (root: number): Promise<Proc[]> => {
  const all: { pid: number; parent: number; name: string }[] = []
  const snap = Snapshot(2, 0)
  const e = { size: koffi.sizeof(ENTRY) } as { size: number; pid: number; parent: number; name: string }
  for (let ok = First(snap, e); ok; ok = Next(snap, e)) all.push({ pid: e.pid, parent: e.parent, name: e.name })
  CloseHandle(snap)
  const ours = new Set([root])
  for (let n = 0; n !== ours.size; ) {
    n = ours.size
    for (const p of all) if (ours.has(p.parent)) ours.add(p.pid)
  }
  const named = await kinds()
  return all.filter((p) => ours.has(p.pid) && p.name !== 'conhost.exe').flatMap((p) => {
    const h = OpenProcess(QUERY, false, p.pid)
    if (!h) return []
    const c = { size: koffi.sizeof(COUNTERS) } as { size: number; pagefile: number | bigint }
    const [kernel, user] = [[0], [0]] as [(number | bigint)[], (number | bigint)[]]
    Memory(h, c, c.size)
    Times(h, [0], [0], kernel, user)
    CloseHandle(h)
    return [{ pid: p.pid, kind: p.name === 'ffmpeg.exe' ? 'ffmpeg' : named.get(p.pid) ?? p.name, mb: Math.round(Number(c.pagefile) / 1048576), cpu: (Number(kernel[0]) + Number(user[0])) / 1e7 }]
  })
}
const priority = (pid: number): string => {
  try {
    return getPriority(pid) < 0 ? '+' : ''
  } catch {
    return '?'
  }
}
/** Memory goes up and down by hundreds of MB within seconds, so it is looked at twice a second. */
const measure = async (name: string, pid: number, sec: number): Promise<void> => {
  const a = await processes(pid)
  const from = performance.now()
  const seen: Proc[][] = []
  while (performance.now() - from < sec * 1000) {
    await wait(500)
    seen.push(await processes(pid))
  }
  const took = (performance.now() - from) / 1000
  const b = seen.at(-1)!
  const sum = (ps: Proc[]): number => ps.reduce((n, p) => n + p.mb, 0)
  const cpu = b.reduce((n, p) => n + p.cpu - (a.find((x) => x.pid === p.pid)?.cpu ?? p.cpu), 0)
  const peak = [...seen].sort((x, y) => sum(y) - sum(x))[0]!
  const mean = seen.reduce((n, ps) => n + sum(ps), 0) / seen.length
  console.log(`${name.padEnd(12)} ${String(Math.round(mean)).padStart(4)} MB, at most ${String(sum(peak)).padStart(4)}  ${((cpu / took / cpus().length) * 100).toFixed(1).padStart(4)}% cpu  ${peak.length} processes: ${peak.sort((x, y) => y.mb - x.mb).map((p) => `${p.kind.split('.')[0]}${priority(p.pid)} ${p.mb}`).join(', ')}`)
}

const connect = async (): Promise<(code: string) => Promise<unknown>> => {
  for (let i = 0; i < 200; i++, await wait(200)) {
    const pages = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/renderer/index.html') || p.url.endsWith('/renderer/index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    let id = 0
    const waiting = new Map<number, (m: { result: { result: { value?: unknown } } }) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m) }
    return async (expression) => (await new Promise<{ result: { result: { value?: unknown } } }>((ok) => {
      waiting.set(++id, ok)
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
    })).result.result.value
  }
  throw new Error('the app did not open')
}

const main = async (): Promise<void> => {
  if (findWindow(null, 'Zoomies Live')) throw new Error('Zoomies is live on this computer. Close that first.')
  mkdirSync(out, { recursive: true })
  const win = spawn('powershell', ['-NoProfile', '-Command', testWindow], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  await new Promise<void>((ok, fail) => {
    win.stdout.once('data', () => ok())
    win.once('exit', () => fail(new Error('the test window did not open')))
  })
  const packaged = process.env.CHECK_APP
  const app = spawn(packaged ?? join(__dirname, '../node_modules/electron/dist/electron.exe'),
    [...(packaged ? [] : [root]), `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${PORT}`],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: 'ignore' })
  try {
    const ui = await connect()
    const until = async (code: string, ms = 30000): Promise<void> => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await ui(code)) return
      throw new Error(`timed out: ${code}; the app says: ${String(await ui(`(document.querySelector('.streaming-now h2')?.innerText ?? 'start screen') + ' / ' + [...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' ')`))}`)
    }
    await until(`!!document.querySelector('.source-button')`)
    await ui(`(() => { for (const b of document.querySelectorAll('.dock-pair[data-on=true] > button')) b.click(); document.querySelector('.source-button').click() })()`)
    await until(`(() => { const t = [...document.querySelectorAll('.source-tile')].find((e) => e.title === '${TITLE}'); t?.click(); return !!t })()`)
    await wait(4000)
    await measure('start screen', app.pid!, 8)
    await ui(`document.querySelector('.stream-button').click()`)
    const asked = performance.now()
    await until(`document.body.innerText.includes('Ready for OBS')`)
    console.log(`             live after ${((performance.now() - asked) / 1000).toFixed(1)} s`)
    await wait(5000)
    await measure('live', app.pid!, 8)
    console.log(`             ${String(await ui(`document.querySelector('.streaming-now .hint .tabular')?.textContent`))}`)
    await ui(`document.querySelector('.streaming-now .close-stream').click()`)
    await until(`!!document.querySelector('.stream-button')`)
    await wait(4000)
    await measure('start again', app.pid!, 5)
  } finally {
    win.kill()
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    await wait(1500)
    try {
      rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      console.log(`could not delete ${out} yet`)
    }
  }
}
const limit = setTimeout(() => { console.error('gave up after 150 s'); process.exit(2) }, 150000)
void main().then(() => { clearTimeout(limit); process.exit(0) }, (e) => { console.error(e); process.exit(1) })
