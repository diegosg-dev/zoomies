import type { Rect } from '../../shared/recording/types'

/**
 * The few Windows calls Electron does not offer: which monitor handle belongs
 * to a point, and where another program's window is. Loaded on demand, because
 * user32.dll exists on Windows only.
 */
interface Api {
  monitorAt(x: number, y: number): string
  windowArea(hwnd: string): Rect | null
}

let api: Api | null = null

export async function windowsApi(): Promise<Api> {
  if (api) return api
  const { default: koffi } = await import('koffi')
  const user32 = koffi.load('user32.dll')
  const POINT = koffi.struct('POINT', { x: 'int32_t', y: 'int32_t' })
  const RECT = koffi.struct('RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' })
  const MonitorFromPoint = user32.func('MonitorFromPoint', 'intptr_t', [POINT, 'uint32_t'])
  const IsIconic = user32.func('IsIconic', 'bool', ['intptr_t'])
  const GetClientRect = user32.func('GetClientRect', 'bool', ['intptr_t', koffi.out(koffi.pointer(RECT))])
  const ClientToScreen = user32.func('ClientToScreen', 'bool', ['intptr_t', koffi.inout(koffi.pointer(POINT))])
  const NEAREST = 2
  api = {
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
  return api
}
