/**
 * The window for OBS, on this computer. Shows it only a test window of its own,
 * with a separate profile, captures the result the way OBS does and measures it.
 *   npm run build && npx vite-node scripts/check-stream.ts [output folder]
 * CHECK_APP=<Zoomies.exe>: a packaged or installed app instead of out/.
 * Makes one real click on the test window, when the mouse is idle, and puts the pointer back.
 */
import koffi from 'koffi'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { clockNow, startScreenVideo } from '../src/main/stream/streamVideo'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'

const u32 = koffi.load('user32.dll')
u32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr v)')(-4)
koffi.struct('PT', { x: 'long', y: 'long' })
const FindWindow = u32.func('intptr __stdcall FindWindowW(str16 cls, str16 title)')
const ClientToScreen = u32.func('bool __stdcall ClientToScreen(intptr h, _Inout_ PT *p)')
const GetCursorPos = u32.func('bool __stdcall GetCursorPos(_Out_ PT *p)')
const SetCursorPos = u32.func('bool __stdcall SetCursorPos(int x, int y)')
const WindowFromPoint = u32.func('intptr __stdcall WindowFromPoint(PT p)')
const GetAsyncKeyState = u32.func('int16 __stdcall GetAsyncKeyState(int k)')
const mouseEvent = u32.func('void __stdcall mouse_event(uint32 f, uint32 x, uint32 y, uint32 d, uintptr e)')

const out = resolve(process.argv[2] ?? join(tmpdir(), 'zoomies-stream-check'))
const root = resolve(__dirname, '..')
const TITLE = 'Zoomies stream check'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const find = (title: string): bigint => BigInt(FindWindow(null, title) as number | bigint)
const ffmpeg = resolveFfmpegPath()

// a red square to click on, and a corner that flips black/white every 0.5 s and says so
const pattern = `
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class D{[DllImport("user32.dll")]public static extern bool SetProcessDpiAwarenessContext(IntPtr v);}'
[void][D]::SetProcessDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;using System.Drawing;using System.Windows.Forms;
public class F:Form{ int n; protected override bool ShowWithoutActivation{get{return true;}}
 protected override CreateParams CreateParams{get{var c=base.CreateParams;c.ExStyle|=0x08000008;return c;}}
 public F(){Text="${TITLE}";FormBorderStyle=FormBorderStyle.FixedSingle;StartPosition=FormStartPosition.Manual;DoubleBuffered=true;AutoScaleMode=AutoScaleMode.None;
  Location=new Point(80,80);ClientSize=new Size(960,540);BackColor=Color.FromArgb(30,70,140);
  var t=new Timer();t.Interval=500;t.Tick+=(s,e)=>{n++;Invalidate(new Rectangle(0,0,120,120));Update();Console.WriteLine(n);Console.Out.Flush();};t.Start();}
 protected override void OnPaint(PaintEventArgs e){var g=e.Graphics;
  for(int x=0;x<960;x+=60)g.DrawLine(Pens.SteelBlue,x,0,x,540);for(int y=0;y<540;y+=60)g.DrawLine(Pens.SteelBlue,0,y,960,y);
  g.FillRectangle(n%2==0?Brushes.Black:Brushes.White,0,0,120,120);g.FillRectangle(Brushes.Red,700,390,40,40);
  g.DrawString("Zoomies 0123456789",new Font("Segoe UI",22),Brushes.White,420,250);}}
'@
[System.Windows.Forms.Application]::Run((New-Object F))`

const click = async (hwnd: bigint, x: number, y: number): Promise<number | null> => {
  const at = { x, y }
  ClientToScreen(hwnd, at)
  const free = (): boolean => BigInt(WindowFromPoint(at) as number | bigint) === hwnd
  for (let i = 0; i < 40; i++) {
    const a = { x: 0, y: 0 }
    const b = { x: 0, y: 0 }
    GetCursorPos(a)
    await wait(250)
    GetCursorPos(b)
    if (a.x !== b.x || a.y !== b.y || [1, 2, 4].some((k) => (GetAsyncKeyState(k) as number) < 0)) continue
    if (!free()) return null
    SetCursorPos(at.x, at.y)
    await wait(60)
    if (!free()) return null
    mouseEvent(1, 1, 0, 0, 0)
    await wait(60)
    const t = clockNow()
    mouseEvent(2, 0, 0, 0, 0)
    await wait(50)
    mouseEvent(4, 0, 0, 0, 0)
    await wait(1500)
    SetCursorPos(b.x, b.y)
    return t
  }
  return null
}

/** Runs code in the app's main window. */
const connect = async (port: number): Promise<(code: string) => Promise<unknown>> => {
  for (let i = 0; i < 100; i++, await wait(200)) {
    const pages = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/index.html') && !p.url.includes('/engine/'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    const waiting = new Map<number, (m: { result: { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m) }
    let id = 0
    return async (expression) => {
      const { result } = await new Promise<Parameters<Parameters<typeof waiting.set>[1]>[0]>((ok) => {
        waiting.set(++id, ok)
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }))
      })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed')
      return result.result.value
    }
  }
  throw new Error('the app did not open')
}

let failed = false
const check = (what: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
}

const main = async (): Promise<void> => {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const flips: number[] = []
  const win = spawn('powershell', ['-NoProfile', '-Command', pattern], { stdio: ['ignore', 'pipe', 'inherit'] })
  win.stdout.on('data', () => flips.push(clockNow()))
  const port = 9333
  const packaged = process.env.CHECK_APP
  const app = spawn(packaged ?? join(root, 'node_modules/electron/dist/electron.exe'),
    [...(packaged ? [] : [root]), `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${port}`],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: 'ignore' })
  try {
    const ui = await connect(port)
    const until = async (code: string, ms = 15000): Promise<boolean> => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await ui(code)) return true
      return false
    }
    for (let i = 0; i < 80 && !find(TITLE); i++) await wait(100)
    const hwnd = find(TITLE)
    if (!hwnd) throw new Error('test window did not open')
    await until(`!!document.querySelector('.source-button')`)
    // no microphone and camera: only the picture is tested
    await ui(`(() => { for (const b of document.querySelectorAll('.dock-pair[data-on=true] > button')) b.click(); document.querySelector('.source-button').click() })()`)
    const picked = await until(`(() => { const t = [...document.querySelectorAll('.source-tile')].find((e) => e.title === '${TITLE}'); if (t) t.click(); return !!t })()`)
    if (!picked) throw new Error('the app does not list the test window')
    await wait(300)
    await ui(`document.querySelector('.stream-button').click()`)
    check('the window for OBS opens', await until(`document.body.innerText.includes('Ready for OBS')`), String(await ui(`[...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' ')`)))
    await wait(1500)
    const live = find('Zoomies Live')
    const times: number[] = []
    const chunks: Buffer[] = []
    const grab = await startScreenVideo({
      ffmpeg, target: { hwnd: String(live) }, size: { width: 1920, height: 1080 }, fps: 60,
      onPacket: (p, t) => void (p.kind === 'frame' && times.push(t)),
      onBytes: (b) => chunks.push(b)
    })
    await wait(2500)
    const clicked = await click(hwnd, 720, 410)
    await wait(1200)
    await ui(`document.body.dataset.fps = document.querySelector('.streaming-now .hint .tabular')?.textContent`)
    check('it runs smoothly', parseInt(String(await ui('document.body.dataset.fps'))) >= 55, String(await ui('document.body.dataset.fps')))
    await grab.stop()
    const file = join(out, 'live.flv')
    writeFileSync(file, Buffer.concat(chunks))
    const pictures = (filter: string): Buffer => spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', filter, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 }).stdout
    const gray = pictures('crop=60:60:90:90,scale=1:1:flags=area,format=gray')
    const off: number[] = []
    for (let i = 1; i < gray.length && i < times.length; i++) {
      if (clicked !== null && times[i]! > clicked + 0.2) break
      if (gray[i]! > 128 !== gray[i - 1]! > 128) off.push(Math.min(...flips.map((f) => Math.abs(times[i]! - f - 1))) * 1000)
    }
    check('the picture runs exactly 1 s late', off.length > 2 && off.slice(1).every((o) => o < 120), `off by ${off.map((o) => o.toFixed(0)).join(' ')} ms`)
    if (clicked === null) console.log('skip the zoom: the mouse was busy, or something covered the test window')
    else {
      // how much of the picture the red square takes: grows with the square of the zoom
      const shownAt = (when: number): number => Math.max(0, times.filter((x) => x <= when).length - 1)
      const w = 480
      const h = 270
      const rgb = pictures(`scale=${w}:${h},format=rgb24`)
      const red = (when: number): number => {
        const i = shownAt(when)
        let n = 0
        for (let k = i * w * h * 3; k < (i + 1) * w * h * 3; k += 3) if (rgb[k]! > 190 && rgb[k + 1]! < 70 && rgb[k + 2]! < 70) n++
        return n
      }
      const [before, then, after] = [red(clicked + 0.15), red(clicked + 1.02), red(clicked + 2)]
      const share = (Math.sqrt(then) - Math.sqrt(before)) / (Math.sqrt(after) - Math.sqrt(before))
      check('it has zoomed in when the click is seen', after > before * 2 && share > 0.7, `${Math.sqrt(after / before).toFixed(1)} times closer, ${(share * 100).toFixed(0)}% of the way at the click`)
      for (const [name, when] of [['before', clicked + 0.15], ['click', clicked + 1.02], ['after', clicked + 2]] as const)
        spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', `select=eq(n\\,${shownAt(when)})`, '-frames:v', '1', join(out, `${name}.png`)])
    }
    await ui(`document.querySelector('.streaming-now .record').click()`)
    check('closing it leads back to the start screen', (await until(`!!document.querySelector('.stream-button')`)) && find('Zoomies Live') === 0n)
    await wait(500)
    await ui(`document.querySelector('.stream-button').click()`)
    await until(`document.body.innerText.includes('Ready for OBS')`)
    void ui('window.close()').catch(() => undefined)
    for (let i = 0; i < 60 && app.exitCode === null; i++) await wait(100)
    check('closing Zoomies closes it too', app.exitCode !== null && find('Zoomies Live') === 0n)
  } finally {
    win.kill()
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    await wait(500)
    rmSync(join(out, 'profile'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
const limit = setTimeout(() => { console.error('gave up after 100 s'); process.exit(2) }, 100000)
void main().then(() => { clearTimeout(limit); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
