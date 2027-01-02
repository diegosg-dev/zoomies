import { appendFile } from 'node:fs/promises'
import type { CapturedEvent } from '../../shared/recorder/finalize'
import { WindowLog, type WindowPlace } from '../../shared/recorder/windowLog'
import type { MouseButton, Rect } from '../../shared/recording/types'

/** Where the captured area is right now, and how big its picture is in the video. */
export interface InputArea {
  area: Rect
  video: { width: number; height: number }
}

const BUTTONS: Record<number, MouseButton> = { 1: 'left', 2: 'right', 3: 'middle' }
const MOVE_INTERVAL_MS = 8
const TYPING_INTERVAL_MS = 250
const FLUSH_MS = 500
/** A click can open a dialog or a menu, which takes a moment. */
const OPENED_AFTER_MS = [250, 900]

/** Asks the system which window is where; only on Windows. */
export interface WindowFinder {
  windowAt(x: number, y: number): WindowPlace | null
  windowInFront(): WindowPlace | null
}

/** Notes the window under every press, and what opened because of it. `press` belongs into `watchInput`. */
export function followWindows(windows: WindowFinder, where: () => InputArea, onEvent: (e: CapturedEvent) => void): { press(at: number, x: number, y: number): void; stop(): void } {
  const log = new WindowLog()
  let later: NodeJS.Timeout[] = []
  const see = (at: number, find: () => WindowPlace | null): void => {
    try {
      const e = log.see(at, find(), where())
      if (e) onEvent(e)
    } catch {
      // a window that closes at this moment; the zoom goes to the click instead
    }
  }
  const stop = (): void => later.forEach(clearTimeout)
  return {
    press(at, x, y) {
      see(at, () => windows.windowAt(x, y))
      stop()
      later = OPENED_AFTER_MS.map((ms) => setTimeout(() => see(Date.now(), () => windows.windowInFront()), ms))
    },
    stop
  }
}

/** The recording and the window for OBS can listen at the same time; the hook runs while anybody does. */
let listeners = 0

/**
 * Hears mouse activity of the whole desktop, and the fact that something was
 * typed. PRIVACY: the keyboard callback takes no argument, so which key was
 * pressed never enters Zoomies' code, let alone a file.
 */
export async function watchInput(
  where: () => InputArea,
  ignore: () => boolean,
  onEvent: (e: CapturedEvent) => void,
  /** the pointer left the captured area */
  onLeave: (at: number) => void = () => undefined,
  /** the pointer was pressed at this place of the desktop; heard before the click itself */
  onPress: (at: number, x: number, y: number) => void = () => undefined,
  /** vertical wheel over Zoomies' own overlay (e.g. Aim when Windows routes WM_MOUSEWHEEL elsewhere) */
  onIgnoredWheel?: (e: { x: number; y: number; dy: number }) => void
): Promise<() => void> {
  const { uIOhook } = await import('uiohook-napi')
  let lastMove = 0
  let lastTyping = 0

  /** desktop position -> video position, or null outside the captured area */
  const place = (e: { x: number; y: number }): { x: number; y: number } | null => {
    const { area, video } = where()
    const x = ((e.x - area.x) / area.w) * video.width
    const y = ((e.y - area.y) / area.h) * video.height
    if (x < 0 || y < 0 || x > video.width || y > video.height) return null
    return { x: Math.round(x), y: Math.round(y) }
  }

  let inside = false

  type MouseEvent = { x: number; y: number; button: unknown }
  const onMove = (e: MouseEvent): void => {
    const at = Date.now()
    if (at - lastMove < MOVE_INTERVAL_MS) return
    const p = place(e)
    if (!p) {
      if (inside) onLeave(at)
      inside = false
      return
    }
    inside = true
    lastMove = at
    onEvent({ at, type: 'move', x: p.x, y: p.y })
  }
  const onDown = (e: MouseEvent): void => {
    const button = BUTTONS[Number(e.button)]
    const p = place(e)
    if (!button || !p || ignore()) return
    const at = Date.now()
    onPress(at, e.x, e.y)
    // counted as a click at the moment of pressing, so dragging counts too
    onEvent({ at, type: 'down', x: p.x, y: p.y, button })
    onEvent({ at, type: 'click', x: p.x, y: p.y, button })
  }
  const onUp = (e: MouseEvent): void => {
    const button = BUTTONS[Number(e.button)]
    const p = place(e)
    if (button && p && !ignore()) onEvent({ at: Date.now(), type: 'up', x: p.x, y: p.y, button })
  }
  const onWheel = (e: { x: number; y: number; rotation: number; direction: number }): void => {
    const p = place(e)
    if (!p) return
    const horizontal = e.direction === 4
    if (ignore()) {
      if (!horizontal && e.rotation !== 0) onIgnoredWheel?.({ x: p.x, y: p.y, dy: e.rotation })
      return
    }
    onEvent({ at: Date.now(), type: 'scroll', x: p.x, y: p.y, dx: horizontal ? e.rotation : 0, dy: horizontal ? 0 : e.rotation })
  }
  const onKey = (): void => {
    const at = Date.now()
    if (at - lastTyping < TYPING_INTERVAL_MS || ignore()) return
    lastTyping = at
    onEvent({ at, type: 'typing' })
  }

  uIOhook.on('mousemove', onMove)
  uIOhook.on('mousedown', onDown)
  uIOhook.on('mouseup', onUp)
  uIOhook.on('wheel', onWheel)
  uIOhook.on('keydown', onKey)
  if (listeners++ === 0) uIOhook.start()

  let over = false
  return () => {
    if (over) return
    over = true
    if (--listeners === 0) uIOhook.stop()
    uIOhook.off('mousemove', onMove)
    uIOhook.off('mousedown', onDown)
    uIOhook.off('mouseup', onUp)
    uIOhook.off('wheel', onWheel)
    uIOhook.off('keydown', onKey)
  }
}

/** Writes all of that into a file while it happens, so that a crash loses next to nothing. */
export async function startInputRecording(
  logPath: string,
  where: () => InputArea,
  ignore: () => boolean,
  /** hears everything that is written down, at once */
  onEvent: (e: CapturedEvent) => void = () => undefined,
  /** also write down where the windows are that the user works in; see WindowLog for what is left out */
  windows: WindowFinder | null = null
): Promise<() => Promise<void>> {
  let pending: CapturedEvent[] = []
  let writing: Promise<void> = Promise.resolve()
  const flush = (): Promise<void> => {
    if (pending.length === 0) return writing
    let lines = ''
    for (let i = 0; i < pending.length; i++) lines += JSON.stringify(pending[i]) + '\n'
    pending.length = 0
    writing = writing.then(() => appendFile(logPath, lines, 'utf8')).catch(() => undefined)
    return writing
  }
  const note = (e: CapturedEvent): void => {
    pending.push(e)
    onEvent(e)
  }
  const follow = windows && followWindows(windows, where, note)
  const stop = await watchInput(where, ignore, note, undefined, follow?.press)
  const timer = setInterval(() => void flush(), FLUSH_MS)
  return async () => {
    clearInterval(timer)
    follow?.stop()
    stop()
    await flush()
  }
}
