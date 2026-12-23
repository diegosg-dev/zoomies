import { BrowserWindow, ipcMain, session, type DesktopCapturerSource, type Display } from 'electron'
import { join } from 'node:path'
import type { HudAction, HudState, LiveState } from '../shared/ipc'
import type { HeldZoom, LiveInput } from '../shared/planner/liveCamera'

/** Names of the small windows; the main window is called PunchIn. */
export const OWN_WINDOWS = ['PunchIn', 'PunchIn countdown', 'PunchIn recorder', 'PunchIn live view']

const HUD = { width: 412, height: 76 }

type Load = (win: BrowserWindow, page: 'hud' | 'countdown' | 'liveView') => Promise<void>

function overlayWindow(title: string, bounds: Electron.Rectangle, more: Electron.BrowserWindowConstructorOptions = {}): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    title,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // clicking it must not take the keyboard away from the program being recorded
    focusable: false,
    ...more,
    webPreferences: {
      ...more.webPreferences,
      preload: join(__dirname, '../preload/overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.setContentProtection(true) // visible to the user, not in the recording
  win.setAlwaysOnTop(true, 'screen-saver')
  win.on('page-title-updated', (e) => e.preventDefault())
  return win
}

/** The big numbers over the screen that is about to be recorded. */
export class Countdown {
  private win: BrowserWindow | null = null
  constructor(private readonly load: Load) {}

  async open(display: Display): Promise<void> {
    this.close()
    const win = overlayWindow('PunchIn countdown', display.bounds)
    this.win = win
    win.setIgnoreMouseEvents(true)
    await this.load(win, 'countdown')
    if (!win.isDestroyed()) win.showInactive()
  }

  /** 0 = off you go */
  show(n: number): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('countdown:count', n)
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }
}

/** The floating bar with time, microphone level and buttons. */
export class Hud {
  private win: BrowserWindow | null = null
  /** since when the pointer is on the bar; null when it is elsewhere */
  hoveredSince: number | null = null

  constructor(private readonly load: Load, onAction: (a: HudAction) => void) {
    const mine = (sender: Electron.WebContents): boolean => !!this.win && !this.win.isDestroyed() && sender === this.win.webContents
    ipcMain.on('hud:act', (e, action: HudAction) => {
      if (mine(e.sender)) onAction(action)
    })
    ipcMain.on('hud:hover', (e, inside: boolean) => {
      if (mine(e.sender)) this.hoveredSince = inside ? (this.hoveredSince ?? Date.now()) : null
    })
  }

  async open(display: Display, state: HudState): Promise<void> {
    this.close()
    const { x, y, width, height } = display.workArea
    const win = overlayWindow('PunchIn recorder', {
      x: Math.round(x + (width - HUD.width) / 2),
      y: Math.round(y + height - HUD.height - 20),
      ...HUD
    })
    this.win = win
    await this.load(win, 'hud')
    if (win.isDestroyed()) return
    this.update(state)
    win.showInactive()
  }

  update(state: HudState): void {
    this.send('hud:state', state)
  }

  level(value: number): void {
    this.send('hud:level', value)
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
    this.hoveredSince = null
  }

  private send(channel: string, value: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, value)
  }
}

interface LiveActions {
  onHold(zoom: HeldZoom | null): void
  onAutoZoom(on: boolean): void
}

/** What is being filmed, with its zooms, on a screen that is not. */
export class LiveView {
  private win: BrowserWindow | null = null
  /** where the user left the window, until the app is closed */
  private place: { display: number; bounds: Electron.Rectangle } | null = null
  private source: () => Promise<DesktopCapturerSource | null> = async () => null
  private state: LiveState | null = null
  hovered = false

  constructor(private readonly load: Load, actions: LiveActions) {
    const on = <T>(channel: string, act: (value: T) => void): void =>
      void ipcMain.on(channel, (e, value: T) => {
        if (this.win && !this.win.isDestroyed() && e.sender === this.win.webContents) act(value)
      })
    on<HeldZoom | null>('live:hold', (z) => {
      const part = (v: unknown): number => Math.min(1, Math.max(0, Number(v) || 0))
      actions.onHold(z ? { x: part(z.x), y: part(z.y), still: z.still === true } : null)
    })
    on<boolean>('live:auto', (v) => actions.onAutoZoom(v === true))
    on<boolean>('live:hover', (v) => (this.hovered = v === true))
    on('live:close', () => this.close())
  }

  async open(display: Display, source: () => Promise<DesktopCapturerSource | null>, state: LiveState): Promise<void> {
    this.close()
    this.source = source
    this.state = state
    const { x, y, width, height } = display.workArea
    const w = Math.round(Math.min(width * 0.7, (height * 0.75 - 92) * (16 / 9)))
    const h = Math.round((w * 9) / 16) + 92
    const bounds = this.place?.display === display.id
      ? this.place.bounds
      : { x: Math.round(x + (width - w) / 2), y: Math.round(y + (height - h) / 2), width: w, height: h }
    // its own session, because the engine's answers the same question with the sound of the computer
    const own = session.fromPartition('live-view')
    own.setDisplayMediaRequestHandler((_req, respond) => {
      this.source().then((s) => respond(s ? { video: s } : {}), () => respond({}))
    })
    const win = overlayWindow('PunchIn live view', bounds, {
      transparent: false, backgroundColor: '#191715', resizable: true, hasShadow: true, minWidth: 420, minHeight: 300, webPreferences: { session: own }
    })
    this.win = win
    const remember = (): void => void (this.place = { display: display.id, bounds: win.getBounds() })
    win.on('moved', remember)
    win.on('resized', remember)
    await this.load(win, 'liveView')
    if (win.isDestroyed()) return
    this.send('live:state', this.state)
    win.showInactive()
  }

  update(state: LiveState): void {
    this.state = state
    this.send('live:state', state)
  }

  input(e: LiveInput): void {
    this.send('live:input', e)
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
    this.hovered = false
  }

  private send(channel: string, value: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, value)
  }
}
