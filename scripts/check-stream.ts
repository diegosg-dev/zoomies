/**
 * The window for OBS, on this computer. Shows it only a test window of its own,
 * with a separate profile, captures the result the way OBS does and measures it.
 *   npm run build && npx vite-node scripts/check-stream.ts [output folder]
 * CHECK_APP=<Zoomies.exe>: a packaged or installed app instead of out/.
 * Makes one real click on the test window, when the mouse is idle, and puts the pointer back.
 * Then twice holds Ctrl+Alt there, to turn the wheel and to click.
 */
import koffi from 'koffi'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { clockNow, startScreenVideo } from '../src/main/stream/streamVideo'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'

const u32 = koffi.load('user32.dll')
u32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr v)')(-4)
koffi.struct('PT', { x: 'long', y: 'long' })
const FindWindow = u32.func('intptr __stdcall FindWindowW(str16 cls, str16 title)')
const GetWindowThreadProcessId = u32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *pid)')
const ClientToScreen = u32.func('bool __stdcall ClientToScreen(intptr h, _Inout_ PT *p)')
const SetWindowPos = u32.func('bool __stdcall SetWindowPos(intptr h, intptr after, int x, int y, int w, int h2, uint32 flags)')
const IsWindowVisible = u32.func('bool __stdcall IsWindowVisible(intptr h)')
const GetCursorPos = u32.func('bool __stdcall GetCursorPos(_Out_ PT *p)')
const SetCursorPos = u32.func('bool __stdcall SetCursorPos(int x, int y)')
const WindowFromPoint = u32.func('intptr __stdcall WindowFromPoint(PT p)')
const GetAncestor = u32.func('intptr __stdcall GetAncestor(intptr h, uint32 f)')
const GetClassName = u32.func('int __stdcall GetClassNameW(intptr h, _Out_ uint16 *s, int n)')
const GetAsyncKeyState = u32.func('int16 __stdcall GetAsyncKeyState(int k)')
const keybdEvent = u32.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 f, uintptr e)')
const mouseEvent = u32.func('void __stdcall mouse_event(uint32 f, uint32 x, uint32 y, uint32 d, uintptr e)')

const SetThreadExecutionState = koffi.load('kernel32.dll').func('uint32 __stdcall SetThreadExecutionState(uint32 s)')

const out = resolve(process.argv[2] ?? join(tmpdir(), 'zoomies-stream-check'))
const root = resolve(__dirname, '..')
const TITLE = 'Zoomies stream check'
/** In front of other windows that are always on top, without taking the keyboard. */
const raise = (hwnd: bigint): void => void SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0013)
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
 protected override void OnMouseDown(MouseEventArgs e){Console.WriteLine("click");Console.Out.Flush();}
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
    raise(hwnd)
    await wait(50)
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

/** What became of the input while Ctrl+Alt was held; said when a check of it fails. */
const aimed: string[] = []
const holdKeys = (down: boolean): void => {
  const keys = [[0x11, 0x1d], [0xa4, 0x38]] as const
  for (const [vk, scan] of down ? keys : [...keys].reverse()) keybdEvent(vk, scan, down ? 0 : 2, 0)
}
const anyKeyDown = (): boolean => Array.from({ length: 254 }, (_, k) => k + 1).some((k) => ![3, 7].includes(k) && (GetAsyncKeyState(k) as number) < 0)

/** The same with a made-up mouse, when something covers the test window: real keys, but wheel and click are handed to the aiming window. */
const aimMadeUp = async (port: number, what: 'wheel' | 'click'): Promise<number | false | null> => {
  const page = await connect(port, 'aim')
  for (let i = 0; i < 40 && anyKeyDown(); i++) await wait(250)
  if (anyKeyDown()) return null
  try {
    holdKeys(true)
    let shown = false
    for (let n = 0; n < 60 && !shown; n++, await wait(25)) shown = (await page.run(`document.querySelector('.aim')?.dataset.shown === 'true'`)) === true
    if (!shown || !IsWindowVisible(find('Zoomies aiming'))) return false
    const [x, y] = (await page.run('[innerWidth * 0.5, innerHeight * 0.55]')) as [number, number]
    const t = clockNow()
    if (what === 'wheel') {
      for (let n = 0; n < 2; n++) {
        await page.mouse({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: -100 })
        await wait(120)
      }
    } else for (const type of ['mousePressed', 'mouseReleased']) await page.mouse({ type, x, y, button: 'left', buttons: 1, clickCount: 1 })
    await wait(150)
    return t
  } finally {
    holdKeys(false)
    await wait(300)
  }
}

/** What is under the pointer: kind of window and the process it belongs to. */
const describe = (at: { x: number; y: number }): string => {
  const h = WindowFromPoint(at) as number | bigint
  const name = new Uint16Array(128)
  const pid = [0]
  const n = GetClassName(h, name, name.length) as number
  GetWindowThreadProcessId(h, pid)
  return `${String.fromCharCode(...name.subarray(0, n))} of process ${pid[0]}`
}

/** Notes in the aiming window which input arrives there, and which zoom the app answers with. */
const LISTEN = `(() => {
  window.seen = []
  if (window.listening) return
  window.listening = true
  for (const type of ['wheel', 'pointerdown', 'pointerup', 'pointercancel'])
    addEventListener(type, (e) => seen.push(type + (type === 'wheel' ? ' ' + e.deltaY : ' ' + e.button)), { capture: true, passive: true })
  aim.onState((s) => seen.push('app holds ' + (s.held ? s.held.zoom.toFixed(2) : 'nothing')))
})()`

/** Holds Ctrl+Alt over the test window and uses the mouse. Null when that was not possible; false when nothing came to take the mouse. */
const aim = async (port: number, name: string, hwnd: bigint, act: () => Promise<void>): Promise<number | false | null> => {
  // just beside the red square: close up the camera goes to the pointer, and all of the square has to be in the picture to be measured
  const at = { x: 780, y: 450 }
  ClientToScreen(hwnd, at)
  const under = (): bigint => {
    const h = BigInt(WindowFromPoint(at) as number | bigint)
    return h === 0n ? 0n : BigInt(GetAncestor(h, 2) as number | bigint)
  }
  for (let i = 0; i < 40; i++) {
    const a = { x: 0, y: 0 }
    const back = { x: 0, y: 0 }
    GetCursorPos(a)
    await wait(250)
    GetCursorPos(back)
    const busy = anyKeyDown()
    if (a.x !== back.x || a.y !== back.y || busy) continue
    raise(hwnd)
    await wait(50)
    if (under() !== hwnd) return null
    SetCursorPos(at.x, at.y)
    mouseEvent(1, 1, 0, 0, 0)
    let used = false
    try {
      holdKeys(true)
      // Aim creates its overlay window lazily after HELD_LOOKS, so poll find() inside the loop.
      let ours = 0n
      for (let n = 0; n < 80; n++) {
        ours = find('Zoomies aiming')
        if (ours !== 0n && under() === ours) break
        await wait(25)
      }
      if (ours === 0n || under() !== ours) return false
      const page = await connect(port, 'aim')
      await page.run(LISTEN)
      await wait(100)
      const on = describe(at)
      const t = clockNow()
      used = true
      await act()
      await wait(150)
      aimed.push(`${name}: on ${on}; arrived: ${String(await page.run(`seen.join(', ') || 'nothing'`))}`)
      return t
    } finally {
      holdKeys(false)
      // a zoom follows the pointer: it stays here until the zoom has been measured
      await wait(used ? 2300 : 300)
      SetCursorPos(back.x, back.y)
    }
  }
  return null
}

type Reply = { result: { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }
interface Page { run(code: string): Promise<unknown>; mouse(params: object): Promise<unknown> }
/** Talks to a page of the app: its main window, or the window for aiming. */
const connect = async (port: number, name = 'renderer'): Promise<Page> => {
  for (let i = 0; i < 100; i++, await wait(200)) {
    const pages = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith(`/${name}/index.html`))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    const waiting = new Map<number, (m: Reply) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m) }
    let id = 0
    const call = (method: string, params: object): Promise<Reply> => new Promise((ok) => {
      waiting.set(++id, ok)
      ws.send(JSON.stringify({ id, method, params }))
    })
    return {
      mouse: (params) => call('Input.dispatchMouseEvent', params),
      async run(expression) {
        const { result } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'failed')
        return result.result?.value
      }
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
  // The windows are found by their titles: with another Zoomies live, this would film
  // what its user is showing, and take the mouse away from them.
  if (find('Zoomies Live') || find('Zoomies aiming')) throw new Error('Zoomies is live on this computer. Close that first.')
  // with the display asleep Windows draws no windows, and there would be nothing to see
  SetThreadExecutionState(0x80000003)
  mouseEvent(1, 1, 0, 0, 0)
  mouseEvent(1, -1 >>> 0, 0, 0, 0)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const flips: number[] = []
  const win = spawn('powershell', ['-NoProfile', '-Command', pattern], { stdio: ['ignore', 'pipe', 'inherit'] })
  let clicksBelow = 0
  win.stdout.on('data', (d) => {
    const said = String(d)
    clicksBelow += said.split('click').length - 1
    if (/\d/.test(said)) flips.push(clockNow())
  })
  // a busy computer can need half a minute for this; the app is only started after it
  for (let i = 0; i < 600 && flips.length === 0; i++) await wait(100)
  if (!find(TITLE)) {
    win.kill()
    throw new Error('test window did not open')
  }
  const port = 9333
  const packaged = process.env.CHECK_APP
  const app = spawn(packaged ?? join(root, 'node_modules/electron/dist/electron.exe'),
    [...(packaged ? [] : [root]), `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${port}`],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: 'ignore' })
  try {
    const ui = (await connect(port)).run
    const until = async (code: string, ms = 30000): Promise<boolean> => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await ui(code)) return true
      return false
    }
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
    const owner = [0]
    GetWindowThreadProcessId(live, owner)
    // without blocking: the times of the flips are taken while this runs
    const isOwn = async (pid: number): Promise<boolean> => {
      if (pid === app.pid) return true
      const ppid = await new Promise<string>((done) => execFile('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`], (_e, stdout) => done(String(stdout))))
      return Number(ppid.trim()) === app.pid
    }
    if (!(await isOwn(owner[0]!))) throw new Error('that is the window of another Zoomies')
    const times: number[] = []
    const chunks: Buffer[] = []
    const shownFps = `document.querySelector('.streaming-now .hint .tabular')?.textContent`
    // the measuring itself can start slowly on a busy computer, which says nothing about Zoomies
    const patiently = async (start: () => ReturnType<typeof startScreenVideo>): ReturnType<typeof startScreenVideo> => {
      for (let i = 1; ; i++) {
        try {
          return await start()
        } catch (e) {
          console.log(`measuring did not start (try ${i}); Zoomies shows ${String(await ui(shownFps))}`)
          if (i === 3) throw e
        }
      }
    }
    const grab = await patiently(() => startScreenVideo({
      ffmpeg, target: { hwnd: String(live) }, size: { width: 1920, height: 1080 }, fps: 60, passing: true, // in software: the graphics chip is slow to start on a busy computer
      onPacket: (p, t) => void (p.kind === 'frame' && times.push(t)),
      onBytes: (b) => chunks.push(b)
    }))
    await wait(2500)
    const clicked = await click(hwnd, 720, 410)
    await wait(1200)
    const madeUp = clicked === null
    const wheeled = madeUp ? await aimMadeUp(port, 'wheel') : await aim(port, 'wheel', hwnd, async () => {
      for (let i = 0; i < 2; i++) {
        mouseEvent(0x0800, 0, 0, 120, 0)
        await wait(120)
      }
    })
    if (wheeled) await wait(madeUp ? 2500 : 300)
    const clickedBack = madeUp ? await aimMadeUp(port, 'click') : await aim(port, 'click', hwnd, async () => {
      mouseEvent(2, 0, 0, 0, 0)
      await wait(50)
      mouseEvent(4, 0, 0, 0, 0)
    })
    if (clickedBack) await wait(2500)
    const passed = clicksBelow
    await ui(`document.body.dataset.fps = document.querySelector('.streaming-now .hint .tabular')?.textContent`)
    check('it runs smoothly', parseInt(String(await ui('document.body.dataset.fps'))) >= 55, String(await ui('document.body.dataset.fps')))
    await grab.stop()
    const file = join(out, 'live.flv')
    writeFileSync(file, Buffer.concat(chunks))
    const pictures = (filter: string): Buffer => spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', filter, '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 29 }).stdout
    const gray = pictures('crop=60:60:90:90,scale=1:1:flags=area,format=gray')
    const off: number[] = []
    for (let i = 1; i < gray.length && i < times.length; i++) {
      if (clicked !== null && times[i]! > clicked + 0.2) break
      if (gray[i]! > 128 !== gray[i - 1]! > 128) off.push(Math.min(...flips.map((f) => Math.abs(times[i]! - f - 1))) * 1000)
    }
    check('the picture runs exactly 1 s late', off.length > 2 && off.slice(1).every((o) => o < 120), `off by ${off.map((o) => o.toFixed(0)).join(' ')} ms`)
    // how much of the picture the red square takes: grows with the square of the zoom
    const shownAt = (when: number): number => Math.max(0, times.filter((x) => x <= when).length - 1)
    const w = 320
    const h = 180
    const rgb = pictures(`scale=${w}:${h},format=rgb24`)
    const red = (when: number): number => {
      const i = shownAt(when)
      let n = 0
      for (let k = i * w * h * 3; k < (i + 1) * w * h * 3; k += 3) if (rgb[k]! > 190 && rgb[k + 1]! < 70 && rgb[k + 2]! < 70) n++
      return n
    }
    const keep: [string, number][] = []
    if (clicked === null) console.log('skip the zoom on a click: the mouse was busy, or something covered the test window')
    else {
      const [before, then, after] = [red(clicked + 0.15), red(clicked + 1.02), red(clicked + 2)]
      const share = (Math.sqrt(then) - Math.sqrt(before)) / (Math.sqrt(after) - Math.sqrt(before))
      check('it has zoomed in when the click is seen', after > before * 2 && share > 0.7, `${Math.sqrt(after / before).toFixed(1)} times closer, ${(share * 100).toFixed(0)}% of the way at the click`)
      keep.push(['before', clicked + 0.15], ['click', clicked + 1.02], ['after', clicked + 2])
    }
    const how = madeUp ? 'Ctrl+Alt and a made-up' : 'Ctrl+Alt and the'
    if (wheeled === null || clickedBack === null) console.log('skip Ctrl+Alt: mouse or keyboard was busy, or something covered the test window')
    else if (wheeled === false || clickedBack === false) check('holding Ctrl+Alt gives the mouse to the zoom', false)
    else {
      const [first, closer, whole] = [red(wheeled + 0.1), red(wheeled + 2.4), red(clickedBack + 2.5)]
      const square = (w * (40 / 960)) ** 2 * 0.83
      check(`${how} wheel zoom closer`, closer > first * 1.6, `${Math.sqrt(closer / first).toFixed(1)} times`)
      check(`${how} click show the whole picture again`, whole > square * 0.5 && whole < square * 1.3 && whole < closer / 1.6, `${Math.sqrt(closer / whole).toFixed(1)} times wider`)
      if (!(closer > first * 1.6 && whole < closer / 1.6)) {
        console.log(`     the app is process ${app.pid}`)
        for (const line of aimed) console.log(`     ${line}`)
        const sizes = Array.from({ length: 16 }, (_, k) => red(wheeled + k / 2))
        console.log(`     red square every 0.5 s from the wheel on: ${sizes.join(' ')} (whole picture: ${square.toFixed(0)}); last picture ${(times.at(-1)! - wheeled).toFixed(1)} s after it`)
      }
      if (!madeUp) check('the program below gets none of it', passed === 1, `${passed} click in all`)
      keep.push(['wheel', wheeled + 2.4], ['back', clickedBack + 2.5])
    }
    for (const [name, when] of keep)
      spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-fps_mode', 'passthrough', '-vf', `select=eq(n\\,${shownAt(when)})`, '-frames:v', '1', join(out, `${name}.png`)])
    await ui(`document.querySelector('.close-stream').click()`)
    check('closing it leads back to the start screen', (await until(`!!document.querySelector('.stream-button')`)) && find('Zoomies Live') === 0n)
    await wait(500)
    await ui(`document.querySelector('.stream-button').click()`)
    await until(`document.body.innerText.includes('Ready for OBS')`)
    void ui('window.close()').catch(() => undefined)
    for (let i = 0; i < 60 && app.exitCode === null; i++) await wait(100)
    check('closing Zoomies closes it too', app.exitCode !== null && find('Zoomies Live') === 0n)
  } catch (e) {
    failed = true
    console.error(e) // before cleaning up, which can fail as well
  } finally {
    win.kill()
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    for (let i = 0; i < 100 && app.exitCode === null && app.signalCode === null; i++) {
      if (i === 20) app.kill()
      await wait(100)
    }
    await wait(500)
    try {
      rmSync(join(out, 'profile'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      console.log(`could not delete ${join(out, 'profile')} yet`)
    }
  }
}
const limit = setTimeout(() => { console.error('gave up after 170 s'); process.exit(2) }, 170000)
void main().then(() => { clearTimeout(limit); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
