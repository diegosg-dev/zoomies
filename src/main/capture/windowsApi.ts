import type { WindowPlace } from '../../shared/recorder/windowLog'
import type { Rect } from '../../shared/recording/types'

/**
 * The few Windows calls Electron does not offer: which monitor handle belongs
 * to a point, and where another program's window is. Loaded on demand, because
 * user32.dll exists on Windows only.
 */
interface Api {
  monitorAt(x: number, y: number): string
  windowArea(hwnd: string): Rect | null
  /** every window a user would call one, the front one first */
  windows(): Array<{ hwnd: string; title: string }>
  /**
   * Whether Ctrl and the left Alt are down right now. Only these two are ever
   * asked for. The right one is AltGr, which many keyboards need for @ and €.
   */
  aimKeysDown(): boolean
  /** give a window an exact size in real pixels, behind all others, without activating it */
  placeAtBack(hwnd: bigint, r: Rect): void
  /** the pointer is over a window of Zoomies */
  pointerOnUs(): boolean
  /** the window, dialog or menu at a place of the desktop, without its title; null over Zoomies itself and over the empty desktop */
  windowAt(x: number, y: number): WindowPlace | null
  /** the same for the one in front, which is where typing goes */
  windowInFront(): WindowPlace | null
  /** any of the three mouse buttons */
  mouseDown(): boolean
}

let api: Promise<Api> | null = null

/** Loaded once, also when several ask at the same moment: the types below may only be named once. */
export const windowsApi = (): Promise<Api> => (api ??= load())

async function load(): Promise<Api> {
  const { default: koffi } = await import('koffi')
  const user32 = koffi.load('user32.dll')
  const POINT = koffi.struct('POINT', { x: 'int32_t', y: 'int32_t' })
  const RECT = koffi.struct('RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' })
  const MonitorFromPoint = user32.func('MonitorFromPoint', 'intptr_t', [POINT, 'uint32_t'])
  const IsIconic = user32.func('IsIconic', 'bool', ['intptr_t'])
  const GetClientRect = user32.func('GetClientRect', 'bool', ['intptr_t', koffi.out(koffi.pointer(RECT))])
  const ClientToScreen = user32.func('ClientToScreen', 'bool', ['intptr_t', koffi.inout(koffi.pointer(POINT))])
  const GetAsyncKeyState = user32.func('GetAsyncKeyState', 'int16_t', ['int'])
  const SetWindowPos = user32.func('SetWindowPos', 'bool', ['intptr_t', 'intptr_t', 'int', 'int', 'int', 'int', 'uint32_t'])
  const GetCursorPos = user32.func('GetCursorPos', 'bool', [koffi.out(koffi.pointer(POINT))])
  const WindowFromPoint = user32.func('WindowFromPoint', 'intptr_t', [POINT])
  const GetWindowThreadProcessId = user32.func('GetWindowThreadProcessId', 'uint32_t', ['intptr_t', koffi.out(koffi.pointer('uint32_t'))])
  const IsWindowVisible = user32.func('IsWindowVisible', 'bool', ['intptr_t'])
  const GetTopWindow = user32.func('GetTopWindow', 'intptr_t', ['intptr_t'])
  const GetWindow = user32.func('GetWindow', 'intptr_t', ['intptr_t', 'uint32_t'])
  const GetWindowLong = user32.func('GetWindowLongW', 'int32_t', ['intptr_t', 'int'])
  const GetWindowText = user32.func('GetWindowTextW', 'int', ['intptr_t', koffi.out('uint16_t *'), 'int'])
  const GetClassName = user32.func('GetClassNameW', 'int', ['intptr_t', koffi.out('uint16_t *'), 'int'])
  const DwmGetWindowAttribute = koffi.load('dwmapi.dll').func('DwmGetWindowAttribute', 'int32_t', ['intptr_t', 'uint32_t', koffi.out(koffi.pointer('uint32_t')), 'uint32_t'])
  const GetAncestor = user32.func('GetAncestor', 'intptr_t', ['intptr_t', 'uint32_t'])
  const GetForegroundWindow = user32.func('GetForegroundWindow', 'intptr_t', [])
  const GetWindowRect = user32.func('GetWindowRect', 'bool', ['intptr_t', koffi.out(koffi.pointer(RECT))])
  const DwmGetWindowBounds = koffi.load('dwmapi.dll').func('DwmGetWindowAttribute', 'int32_t', ['intptr_t', 'uint32_t', koffi.out(koffi.pointer(RECT)), 'uint32_t'])
  const text = new Uint16Array(512)
  const read = (length: number): string => String.fromCharCode(...text.subarray(0, length))
  const NEXT = 2
  const OWNER = 4
  const EX_STYLE = -20
  const APP_WINDOW = 0x40000
  const CLOAKED = 14
  /** the desktop itself, and the inside of apps whose frame is a window of its own */
  const NOT_WINDOWS = ['Progman', 'WorkerW', 'Button', 'Windows.UI.Core.CoreWindow']
  const isWindow = (h: number | bigint): boolean => {
    if (!IsWindowVisible(h) || IsIconic(h)) return false
    if (Number(GetWindow(h, OWNER)) !== 0 && ((GetWindowLong(h, EX_STYLE) as number) & APP_WINDOW) === 0) return false
    // apps that sleep, and windows on another virtual desktop
    const hidden = [0]
    if (DwmGetWindowAttribute(h, CLOAKED, hidden, 4) === 0 && hidden[0] !== 0) return false
    return !NOT_WINDOWS.includes(read(GetClassName(h, text, text.length) as number))
  }
  const ROOT = 2
  /** what is seen of a window: GetWindowRect counts a wide invisible border as well */
  const SEEN_BOUNDS = 9
  const rect = (r: { left: number; top: number; right: number; bottom: number }): Rect | null =>
    r.right > r.left && r.bottom > r.top ? { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top } : null
  const place = (inner: number | bigint): WindowPlace | null => {
    if (Number(inner) === 0) return null
    const root = GetAncestor(inner, ROOT) as number | bigint
    const pid = [0]
    GetWindowThreadProcessId(root, pid)
    if (Number(root) === 0 || pid[0] === process.pid) return null
    if (['Progman', 'WorkerW'].includes(read(GetClassName(root, text, text.length) as number))) return null
    const r = { left: 0, top: 0, right: 0, bottom: 0 }
    if (DwmGetWindowBounds(root, SEEN_BOUNDS, r, 16) !== 0 && !GetWindowRect(root, r)) return null
    const area = rect(r)
    if (!area) return null
    const control = String(inner) !== String(root) && GetWindowRect(inner, r) ? rect(r) : null
    return { hwnd: String(root), area, ...(control ? { control } : {}) }
  }
  const NEAREST = 2
  const BOTTOM = 1
  const NO_ACTIVATE = 0x0010
  /** skips the step where Windows trims the size to fit above the taskbar */
  const NO_TRIMMING = 0x0400
  const CTRL = 0x11
  const LEFT_ALT = 0xa4
  const RIGHT_ALT = 0xa5
  const down = (key: number): boolean => (GetAsyncKeyState(key) as number) < 0
  return {
    placeAtBack: (hwnd, r) => void SetWindowPos(hwnd, BOTTOM, r.x, r.y, r.w, r.h, NO_ACTIVATE | NO_TRIMMING),
    pointerOnUs() {
      const at = { x: 0, y: 0 }
      const pid = [0]
      GetCursorPos(at)
      GetWindowThreadProcessId(WindowFromPoint(at), pid)
      return pid[0] === process.pid
    },
    windowAt: (x, y) => place(WindowFromPoint({ x, y }) as number | bigint),
    windowInFront: () => place(GetForegroundWindow() as number | bigint),
    mouseDown: () => [0x01, 0x02, 0x04].some(down),
    aimKeysDown: () => down(LEFT_ALT) && down(CTRL) && !down(RIGHT_ALT),
    monitorAt: (x, y) => String(MonitorFromPoint({ x, y }, NEAREST)),
    windows() {
      const out: Array<{ hwnd: string; title: string }> = []
      // windows can change places while they are counted, so there is an end to it
      let h = GetTopWindow(0) as number | bigint
      for (let i = 0; Number(h) !== 0 && i < 5000; i++, h = GetWindow(h, NEXT) as number | bigint) {
        if (!isWindow(h)) continue
        const title = read(GetWindowText(h, text, text.length) as number)
        if (title && !out.some((w) => w.hwnd === String(h))) out.push({ hwnd: String(h), title })
      }
      return out
    },
    // the part without title bar and borders, which is what gets captured
    windowArea(hwnd) {
      const h = BigInt(hwnd)
      const r = { left: 0, top: 0, right: 0, bottom: 0 }
      const origin = { x: 0, y: 0 }
      if (IsIconic(h) || !GetClientRect(h, r) || !ClientToScreen(h, origin)) return null
      return r.right > 0 && r.bottom > 0 ? { x: origin.x, y: origin.y, w: r.right, h: r.bottom } : null
    }
  }
}
