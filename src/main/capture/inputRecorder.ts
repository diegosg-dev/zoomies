import { appendFile } from 'node:fs/promises'
import type { CapturedEvent } from '../../shared/recorder/finalize'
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

/**
 * Records mouse activity of the whole desktop, and the fact that something was
 * typed. PRIVACY: the keyboard callback takes no argument, so which key was
 * pressed never enters PunchIn's code, let alone a file.
 */
export async function startInputRecording(
  logPath: string,
  where: () => InputArea,
  ignore: () => boolean,
  /** hears everything that is written down, at once */
  onEvent: (e: CapturedEvent) => void = () => undefined
): Promise<() => Promise<void>> {
  const { uIOhook } = await import('uiohook-napi')
  let pending: CapturedEvent[] = []
  let writing: Promise<void> = Promise.resolve()
  let lastMove = 0
  let lastTyping = 0

  const note = (e: CapturedEvent): void => {
    pending.push(e)
    onEvent(e)
  }
  const flush = (): Promise<void> => {
    const lines = pending.map((e) => JSON.stringify(e)).join('\n')
    pending = []
    if (lines.length > 0) writing = writing.then(() => appendFile(logPath, lines + '\n', 'utf8')).catch(() => undefined)
    return writing
  }
  /** desktop position -> video position, or null outside the captured area */
  const place = (e: { x: number; y: number }): { x: number; y: number } | null => {
    const { area, video } = where()
    const x = ((e.x - area.x) / area.w) * video.width
    const y = ((e.y - area.y) / area.h) * video.height
    if (x < 0 || y < 0 || x > video.width || y > video.height) return null
    return { x: Math.round(x), y: Math.round(y) }
  }

  type MouseEvent = { x: number; y: number; button: unknown }
  const onMove = (e: MouseEvent): void => {
    const at = Date.now()
    if (at - lastMove < MOVE_INTERVAL_MS) return
    const p = place(e)
    if (!p) return
    lastMove = at
    note({ at, type: 'move', ...p })
  }
  const onDown = (e: MouseEvent): void => {
    const button = BUTTONS[Number(e.button)]
    const p = place(e)
    if (!button || !p || ignore()) return
    const at = Date.now()
    // counted as a click at the moment of pressing, so dragging counts too
    note({ at, type: 'down', ...p, button })
    note({ at, type: 'click', ...p, button })
  }
  const onUp = (e: MouseEvent): void => {
    const button = BUTTONS[Number(e.button)]
    const p = place(e)
    if (button && p && !ignore()) note({ at: Date.now(), type: 'up', ...p, button })
  }
  const onWheel = (e: { x: number; y: number; rotation: number; direction: number }): void => {
    const p = place(e)
    if (!p || ignore()) return
    const horizontal = e.direction === 4
    note({ at: Date.now(), type: 'scroll', ...p, dx: horizontal ? e.rotation : 0, dy: horizontal ? 0 : e.rotation })
  }
  const onKey = (): void => {
    const at = Date.now()
    if (at - lastTyping < TYPING_INTERVAL_MS || ignore()) return
    lastTyping = at
    note({ at, type: 'typing' })
  }

  uIOhook.on('mousemove', onMove)
  uIOhook.on('mousedown', onDown)
  uIOhook.on('mouseup', onUp)
  uIOhook.on('wheel', onWheel)
  uIOhook.on('keydown', onKey)
  uIOhook.start()
  const timer = setInterval(() => void flush(), FLUSH_MS)

  return async () => {
    clearInterval(timer)
    uIOhook.stop()
    uIOhook.off('mousemove', onMove)
    uIOhook.off('mousedown', onDown)
    uIOhook.off('mouseup', onUp)
    uIOhook.off('wheel', onWheel)
    uIOhook.off('keydown', onKey)
    await flush()
  }
}
