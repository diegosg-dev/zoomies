import type { Rect } from '../../shared/recording/types'

/**
 * The few Windows calls Electron does not offer: which monitor handle belongs
 * to a point, and where another program's window is. Loaded on demand, because
 * user32.dll exists on Windows only.
 */
interface Api {
  monitorAt(x: number, y: number): string
  windowArea(hwnd: string): Rect | null
  /**
   * Whether Ctrl and the left Alt are down right now. Only these two are ever
   * asked for. The right one is AltGr, which many keyboards need for @ and €.
   */
  aimKeysDown(): boolean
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
  const NEAREST = 2
  const CTRL = 0x11
  const LEFT_ALT = 0xa4
  const RIGHT_ALT = 0xa5
  const down = (key: number): boolean => (GetAsyncKeyState(key) as number) < 0
  return {
    mouseDown: () => [0x01, 0x02, 0x04].some(down),
    aimKeysDown: () => down(LEFT_ALT) && down(CTRL) && !down(RIGHT_ALT),
    monitorAt: (x, y) => String(MonitorFromPoint({ x, y }, NEAREST)),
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
