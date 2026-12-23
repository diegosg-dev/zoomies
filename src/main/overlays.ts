import { BrowserWindow, ipcMain, type Display } from 'electron'
import { join } from 'node:path'
import type { HudAction, HudState } from '../shared/ipc'

/** Names of the small windows; the main window is called PunchIn. */
export const OWN_WINDOWS = ['PunchIn', 'PunchIn countdown', 'PunchIn recorder']

const HUD = { width: 372, height: 76 }

type Load = (win: BrowserWindow, page: 'hud' | 'countdown') => Promise<void>

function overlayWindow(title: string, bounds: Electron.Rectangle): BrowserWindow {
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
    webPreferences: {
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
