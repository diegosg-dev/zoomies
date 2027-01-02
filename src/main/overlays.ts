import { BrowserWindow, ipcMain, session, type DesktopCapturerSource, type Display } from 'electron'
import { join } from 'node:path'
import type { AimAction, HudAction, HudState, LiveState, PresenterSettings, TopicKey } from '../shared/ipc'
import { CLOSEST_ZOOM, type HeldZoom, type LiveInput } from '../shared/planner/liveCamera'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { topicLinks, topicSnippets } from '../shared/recorder/topics'
import { VIEWS, ZOOM_SPEEDS, type SceneView, type ZoomSpeed } from '../shared/recording/types'

/** Names of the small windows; the main window is called Zoomies. */
export const OWN_WINDOWS = ['Zoomies', 'Zoomies countdown', 'Zoomies recorder', 'Zoomies live view', 'Zoomies aiming', 'Zoomies Live']

/** `views`: with a webcam there are three buttons more */
const HUD = { width: 452, height: 76, views: 126, mostRoom: 480 }

type Load = (win: BrowserWindow, page: 'hud' | 'countdown' | 'liveView' | 'aim') => Promise<void>

// windows are not trusted blindly: whatever arrives becomes a sensible number
const part = (v: unknown): number => Math.min(1, Math.max(0, Number(v) || 0))
const turns = (v: unknown): number => Math.min(6, Math.max(-6, Number(v) || 0))
const heldZoom = (z: HeldZoom | null): HeldZoom | null =>
  z ? { x: part(z.x), y: part(z.y), still: z.still === true, zoom: Math.min(CLOSEST_ZOOM, Math.max(1, Number(z.zoom) || 1)) } : null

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
    const win = overlayWindow('Zoomies countdown', display.bounds)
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
  private latest: HudState | null = null
  private showTopics = true

  showCard(show: boolean): void {
    this.showTopics = show
    if (this.latest) this.update(this.latest)
  }

  /** since when the pointer is on the bar; null when it is elsewhere */
  hoveredSince: number | null = null
  /** those that are on it now, the only ones it may open */
  private links: string[] = []
  /** snippets on the current topic, the only ones it may copy */
  private snippets: string[] = []

  constructor(
    private readonly load: Load,
    onAction: (a: HudAction) => void,
    onLink: (url: string) => void,
    onCopy: (text: string) => void,
    onJump: (index: number) => void,
    onPoint: (topic: number, index: number) => void
  ) {
    const mine = (sender: Electron.WebContents): boolean => !!this.win && !this.win.isDestroyed() && sender === this.win.webContents
    ipcMain.on('hud:point', (e, topic: number, index: number) => {
      if (mine(e.sender)) onPoint(topic, index)
    })
    ipcMain.on('hud:act', (e, action: HudAction) => {
      if (mine(e.sender)) onAction(action)
    })
    ipcMain.on('hud:hover', (e, inside: boolean) => {
      if (mine(e.sender)) this.hoveredSince = inside ? (this.hoveredSince ?? Date.now()) : null
    })
    // the window is exactly as large as what is in it: around it, clicks belong to the program below
    ipcMain.on('hud:room', (e, height: unknown) => {
      if (!mine(e.sender)) return
      const { x, y, width, height: now } = this.win!.getBounds()
      const wanted = HUD.height + Math.min(HUD.mostRoom, Math.max(0, Math.ceil(Number(height) || 0)))
      if (wanted !== now) this.win!.setBounds({ x, y: y + now - wanted, width, height: wanted })
    })
    ipcMain.on('hud:link', (e, url: unknown) => {
      if (mine(e.sender) && this.links.includes(String(url))) onLink(String(url))
    })
    ipcMain.on('hud:copy', (e, text: unknown) => {
      if (mine(e.sender) && this.snippets.includes(String(text))) onCopy(String(text))
    })
    ipcMain.on('hud:jump', (e, index: unknown) => {
      const n = Number(index)
      if (mine(e.sender) && Number.isInteger(n) && n >= 0) onJump(n)
    })
  }

  async open(display: Display, state: HudState): Promise<void> {
    this.close()
    const { x, y, width, height } = display.workArea
    const size = { width: HUD.width + (state.view === undefined ? 0 : HUD.views), height: HUD.height }
    const win = overlayWindow('Zoomies recorder', {
      x: Math.round(x + (width - size.width) / 2),
      y: Math.round(y + height - size.height - 20),
      ...size
    })
    this.win = win
    await this.load(win, 'hud')
    if (win.isDestroyed()) return
    this.update(state)
    win.showInactive()
  }

  update(state: HudState): void {
    this.latest = state
    if (!this.showTopics) state = { ...state, topic: undefined }
    this.links = state.topic ? topicLinks(state.topic.now) : []
    this.snippets = state.topic ? topicSnippets(state.topic.now) : []
    this.send('hud:state', state)
  }

  level(value: number): void {
    this.send('hud:level', value)
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
    this.latest = null
    this.hoveredSince = null
  }

  private send(channel: string, value: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, value)
  }
}

/** height of the live view above and below its picture */
const LIVE_BARS = 130

interface LiveActions {
  onPoint(topic: number, index: number): void
  onPause(): void
  onHudTopics(show: boolean): void
  onConfigure(settings: PresenterSettings): void
  onHold(zoom: HeldZoom | null): void
  onZoomBy(steps: number, at: { x: number; y: number }): void
  onLevel(zoom: number): void
  onFollow(on: boolean): void
  onAutoZoom(on: boolean): void
  onSpeed(speed: ZoomSpeed): void
  onView(view: SceneView): void
  onTopicStep(key: TopicKey): void
  onTopicJump(index: number): void
  onTopicLink(url: string): void
  onTopicCopy(text: string): void
}

/** What is being filmed, with its zooms, on a screen that is not. */
export class LiveView {
  private win: BrowserWindow | null = null
  /** where the user left the window, until the app is closed */
  private place: { display: number; bounds: Electron.Rectangle } | null = null
  private source: () => Promise<DesktopCapturerSource | null> = async () => null
  private state: LiveState | null = null
  private links: string[] = []
  private snippets: string[] = []
  hovered = false

  /** whether a message came from this window */
  owns = (sender: Electron.WebContents): boolean => !!this.win && !this.win.isDestroyed() && sender === this.win.webContents

  constructor(private readonly load: Load, private readonly actions: LiveActions) {
    const on = <T>(channel: string, act: (value: T) => void): void =>
      void ipcMain.on(channel, (e, value: T) => {
        if (this.owns(e.sender)) act(value)
      })
    on<HeldZoom | null>('live:hold', (z) => actions.onHold(heldZoom(z)))
    on<{ steps: number; x: number; y: number }>('live:by', (v) => actions.onZoomBy(turns(v?.steps), { x: part(v?.x), y: part(v?.y) }))
    on<number>('live:level', (v) => actions.onLevel(Number(v) || 1))
    on<boolean>('live:follow', (v) => actions.onFollow(v === true))
    on<ZoomSpeed>('live:speed', (v) => {
      if (ZOOM_SPEEDS.includes(v)) actions.onSpeed(v)
    })
    on<SceneView>('live:view', (v) => {
      if (VIEWS.includes(v)) actions.onView(v)
    })
    on<boolean>('live:auto', (v) => actions.onAutoZoom(v === true))
    on<boolean>('live:hover', (v) => (this.hovered = v === true))
    on('live:close', () => this.close())
    on<{ topic: number; index: number }>('live:point', (v) => actions.onPoint(v?.topic, v?.index))
    on('live:pause', () => actions.onPause())
    on<boolean>('live:hudTopics', (v) => actions.onHudTopics(v !== false))
    on<PresenterSettings>('live:configure', (p) => actions.onConfigure(p))
    on<TopicKey>('live:topicStep', (k) => {
      if (k === 'next' || k === 'back') actions.onTopicStep(k)
    })
    on<number>('live:topicJump', (index) => {
      const n = Number(index)
      if (Number.isInteger(n) && n >= 0) actions.onTopicJump(n)
    })
    on<string>('live:topicLink', (url) => {
      if (this.links.includes(String(url))) actions.onTopicLink(String(url))
    })
    on<string>('live:topicCopy', (text) => {
      if (this.snippets.includes(String(text))) actions.onTopicCopy(String(text))
    })
  }

  async open(display: Display, source: () => Promise<DesktopCapturerSource | null>, state: LiveState): Promise<void> {
    this.close()
    this.source = source
    this.state = state
    const { x, y, width, height } = display.workArea
    const w = Math.round(Math.min(width * 0.7, (height * 0.75 - LIVE_BARS) * (16 / 9)))
    const h = Math.round((w * 9) / 16) + LIVE_BARS
    const bounds = this.place?.display === display.id
      ? this.place.bounds
      : { x: Math.round(x + (width - w) / 2), y: Math.round(y + (height - h) / 2), width: w, height: h }
    // its own session, because the engine's answers the same question with the sound of the computer
    const own = session.fromPartition('live-view')
    own.setDisplayMediaRequestHandler((_req, respond) => {
      this.source().then((s) => respond(s ? { video: s } : {}), () => respond({}))
    })
    const win = overlayWindow('Zoomies live view', bounds, {
      transparent: false, backgroundColor: '#191715', resizable: true, hasShadow: true, minWidth: 760, minHeight: 420, webPreferences: { session: own }
    })
    this.win = win
    const restore = (): void => {
      if (this.win === win) {
        this.hovered = false
        this.actions.onHudTopics(true)
      }
    }
    win.on('closed', restore)
    win.webContents.on('render-process-gone', restore)
    const remember = (): void => void (this.place = { display: display.id, bounds: win.getBounds() })
    win.on('moved', remember)
    win.on('resized', remember)
    await this.load(win, 'liveView')
    if (win.isDestroyed()) return
    this.update(this.state)
    win.showInactive()
  }

  update(state: LiveState): void {
    this.state = state
    this.links = state.hud?.topic ? topicLinks(state.hud.topic.now) : []
    this.snippets = state.hud?.topic ? topicSnippets(state.hud.topic.now) : []
    this.send('live:state', state)
  }

  input(e: LiveInput): void {
    this.send('live:input', e)
  }

  close(): void {
    const win = this.win
    this.win = null
    this.hovered = false
    if (win) {
      this.actions.onHudTopics(true)
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private send(channel: string, value: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, value)
  }
}

/** What the aiming window needs to know about keyboard and mouse. */
export interface AimKeys {
  aimKeysDown(): boolean
  mouseDown(): boolean
}

const LOOK_EVERY_MS = 40
/** held for this long: pressing Ctrl+Alt+Z is not aiming */
const HELD_LOOKS = 3
/** the page has to hear that the button was let go before the window disappears */
const RELEASED_LOOKS = 2
/** release the aiming renderer & fullscreen transparent GPU surface after this much idle time */
const AIM_IDLE_MS = 20_000

/**
 * While Ctrl and Alt are held, a see-through window lies over what is filmed.
 * It takes the wheel, clicks and dragging, so that they zoom the recording and
 * do nothing to the program below. The window is created lazily on first use
 * and destroyed after idle time so it costs zero renderer/GPU memory otherwise.
 */
export class Aim {
  private win: BrowserWindow | null = null
  private opening: Promise<BrowserWindow | null> | null = null
  private timer: NodeJS.Timeout | null = null
  private idle: NodeJS.Timeout | null = null
  private state: LiveState | null = null
  private sessionId = 0
  private lastDomWheelAt = 0
  /** the mouse belongs to the window right now */
  active = false

  constructor(private readonly load: Load, private readonly onAct: (a: AimAction) => void, private readonly camera: () => CameraState) {
    ipcMain.on('aim:act', (e, a: AimAction) => {
      if (!this.win || this.win.isDestroyed() || e.sender !== this.win.webContents || !this.active) return
      if (a?.kind === 'wheel') {
        this.lastDomWheelAt = Date.now()
        onAct({ kind: 'wheel', steps: turns(a.steps), x: part(a.x), y: part(a.y) })
      }
      else if (a?.kind === 'click') onAct({ kind: 'click', x: part(a.x), y: part(a.y) })
      else if (a?.kind === 'area') onAct({ kind: 'area', zoom: heldZoom(a.zoom) })
    })
  }

  /** Fallback for Windows setups where WM_MOUSEWHEEL does not route to the inactive Aim overlay. */
  wheelFallback(steps: number, x: number, y: number): void {
    if (!this.active) return
    const sid = this.sessionId
    const sentAt = Date.now()
    setTimeout(() => {
      if (!this.active || sid !== this.sessionId) return
      if (this.lastDomWheelAt >= sentAt - 30) return
      this.onAct({ kind: 'wheel', steps: turns(steps), x: part(x), y: part(y) })
    }, 35).unref()
  }

  private ensureWindow(bounds: Electron.Rectangle, sid: number): Promise<BrowserWindow | null> {
    if (this.win && !this.win.isDestroyed()) return Promise.resolve(this.win)
    if (this.opening) return this.opening
    const promise = (async () => {
      const win = overlayWindow('Zoomies aiming', bounds)
      this.win = win
      await this.load(win, 'aim')
      if (sid !== this.sessionId || win.isDestroyed()) {
        if (!win.isDestroyed()) win.destroy()
        if (this.win === win) this.win = null
        return null
      }
      if (this.state) this.send('live:state', this.state)
      return win
    })()
    this.opening = promise
    void promise.finally(() => {
      if (this.opening === promise) this.opening = null
    })
    return promise
  }

  private dropWindow(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  /** `area`: where the filmed picture is on the desktop right now; null = nowhere */
  async open(area: () => Electron.Rectangle | null, keys: AimKeys, state: LiveState): Promise<void> {
    this.close()
    const sid = ++this.sessionId
    this.state = state
    let held = 0
    let released = 0
    this.timer = setInterval(() => {
      const down = keys.aimKeysDown()
      if (!this.active) {
        // a drag that has already begun belongs to the program below
        held = down && !keys.mouseDown() ? held + 1 : 0
        const at = held >= HELD_LOOKS ? area() : null
        if (!at) return
        if (this.idle) {
          clearTimeout(this.idle)
          this.idle = null
        }
        this.active = true
        released = 0
        void this.ensureWindow(at, sid).then((win) => {
          if (!win || !this.active || sid !== this.sessionId || win.isDestroyed()) return
          win.setBounds(at)
          this.send('aim:shown', this.camera())
          win.showInactive()
          // Re-assert HWND_TOPMOST after showInactive so Aim climbs above other topmost windows.
          win.setAlwaysOnTop(true, 'screen-saver')
          win.moveTop()
        })
      } else {
        released = down || keys.mouseDown() ? 0 : released + 1
        if (released < RELEASED_LOOKS) return
        this.active = false
        held = 0
        this.send('aim:shown', null)
        if (this.win && !this.win.isDestroyed()) this.win.hide()
        if (this.idle) clearTimeout(this.idle)
        this.idle = setTimeout(() => {
          if (!this.active && sid === this.sessionId) this.dropWindow()
        }, AIM_IDLE_MS)
        this.idle.unref()
      }
    }, LOOK_EVERY_MS)
  }

  update(state: LiveState): void {
    this.state = state
    this.send('live:state', state)
  }

  input(e: LiveInput): void {
    this.send('live:input', e)
  }

  close(): void {
    this.sessionId++
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.active = false
    this.state = null
    this.opening = null
    this.dropWindow()
  }

  private send(channel: string, value: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, value)
  }
}
