import { BrowserWindow, ipcMain, screen, type Display, type IpcMainEvent } from 'electron'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import type { CaptureSource } from '../../shared/capture/capture'
import type { AimAction, LiveState, StreamLook, StreamMessage, StreamStatus, ViewKey, ZoomKey } from '../../shared/ipc'
import { partsOf } from '../../shared/planner/frames'
import type { HeldZoom, LiveInput } from '../../shared/planner/liveCamera'
import type { CameraState } from '../../shared/planner/zoomPlanner'
import { ZoomSteering } from '../../shared/planner/steering'
import { nextView } from '../../shared/edit/views'
import type { SceneView, ScreenSize } from '../../shared/recording/types'
import type { StreamInput } from '../../shared/stream/director'
import { displayOf, resolveTarget, windowFinder } from '../capture/backend'
import { followWindows, watchInput, type InputArea } from '../capture/inputRecorder'
import { windowsApi } from '../capture/windowsApi'
import { clockNow, startScreenVideo, type ScreenVideo } from './streamVideo'

/** OBS finds the window by this title, so it must never change. */
export const STREAM_WINDOW = 'Zoomies Live'
const LOW_SPEC_RAM_GB = totalmem() / (1024 ** 3)
const LOW_SPEC_CORES = cpus().length
/** Wider sources are shrunk to this; lower-spec PCs cap at 1080p to save decoder/GPU RAM. */
const MAX_WIDTH = LOW_SPEC_RAM_GB <= 8.5 || LOW_SPEC_CORES <= 4 ? 1920 : 2560
const FPS = 60
const READY_TIMEOUT_MS = 10000
const CLOSE_TIMEOUT_MS = 150

interface Deps {
  load(win: BrowserWindow): Promise<void>
  ffmpeg(): string
  /** the keys that zoom */
  onZoomKey(cb: ((key: ZoomKey) => void) | null): void
  /** the keys that change between face and screen, with a webcam */
  onViewKey(cb: ((key: ViewKey) => void) | null): void
  /** every zoom by hand and every chosen view, for a recording that runs along */
  onZoom(zoom: HeldZoom | null): void
  onView(view: SceneView | null): void
  /** the see-through window for aiming, there while Ctrl and Alt are held */
  aim: { open(source: CaptureSource, s: LiveState): Promise<void>; update(s: LiveState): void; input(e: LiveInput): void; close(): void }
  onStatus(s: StreamStatus): void
}

/** Full HD if the display and PC can hold it, otherwise 720p. */
const pictureSize = (d: Display): ScreenSize => {
  if (LOW_SPEC_RAM_GB <= 4.5 || LOW_SPEC_CORES <= 2) return { width: 1280, height: 720 }
  const px = screen.dipToScreenRect(null, d.bounds)
  return px.width >= 1920 && px.height >= 1080 ? { width: 1920, height: 1080 } : { width: 1280, height: 720 }
}
const even = (n: number): number => Math.max(2, 2 * Math.floor(n / 2))

/**
 * A window with nothing but the finished picture, for OBS to capture. Unlike
 * the other windows of Zoomies it must not be hidden from capture.
 */
export class StreamWindow {
  private win: BrowserWindow | null = null
  private video: ScreenVideo | null = null
  private release: Array<() => void> = []
  private steering: ZoomSteering | null = null
  private tellView: ((view: SceneView) => void) | null = null
  /** what it shows, while it is open */
  source: CaptureSource | null = null
  status: StreamStatus = { phase: 'off' }

  constructor(private readonly deps: Deps) {
    ipcMain.on('stream:fps', (e, fps: number) => {
      if (this.owns(e) && this.status.phase === 'on') this.set({ ...this.status, fps: Number(fps) || 0 })
    })
    ipcMain.on('stream:no-camera', (e) => {
      if (!this.owns(e) || !this.active) return
      const { view: _, ...rest } = this.status
      this.tellView = null
      this.deps.onViewKey(null)
      this.set({ ...rest, noCamera: true })
    })
    ipcMain.on('stream:failed', (e, message: string) => {
      if (this.owns(e)) void this.stop(String(message))
    })
  }

  get active(): boolean {
    return this.status.phase !== 'off'
  }

  /** What the user did while holding Ctrl and Alt. */
  aimed(a: AimAction): void {
    this.steering?.aimed(a)
  }

  /** What the camera shows; null when the window is closed. */
  get camera(): CameraState | null {
    return this.steering?.shows ?? null
  }

  /** In at the pointer, or out again. */
  toggleZoom(): void {
    this.steering?.toggle()
  }

  /** What was chosen by hand; null when the window is closed. */
  get shown(): { zoom: HeldZoom | null; view: SceneView | null } | null {
    return this.active ? { zoom: this.steering?.held ?? null, view: this.status.view ?? null } : null
  }

  /** A press on one of the three views; the chosen one again = nothing chosen. */
  pressView(view: SceneView): void {
    this.setView(this.status.view === view ? null : view)
  }

  private setView(view: SceneView | null): void {
    if (!this.tellView || this.status.view === view) return
    this.tellView(view ?? 'screen')
    this.set({ ...this.status, view })
    this.deps.onView(view)
  }

  private owns(e: IpcMainEvent): boolean {
    return this.win !== null && !this.win.isDestroyed() && e.sender === this.win.webContents
  }

  private set(s: StreamStatus): void {
    this.status = s
    this.deps.onStatus(s)
  }

  async start(source: CaptureSource, look: StreamLook): Promise<void> {
    if (this.active) throw new Error('The window for OBS is already open.')
    this.source = source
    this.set({ phase: 'starting', ...(look.webcam === null ? {} : { view: null }) })
    try {
      await this.open(source, look)
    } catch (e) {
      await this.stop()
      throw e
    }
  }

  private async open(source: CaptureSource, look: StreamLook): Promise<void> {
    const { target } = await resolveTarget(source)
    const api = await windowsApi()
    // on a display that is not being shown, if there is one, so the picture cannot contain itself
    const shown = source.kind === 'screen' ? displayOf(source).id : null
    const display = screen.getAllDisplays().find((d) => d.id !== shown) ?? screen.getPrimaryDisplay()
    const picture = pictureSize(display)
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: Math.round(picture.width / display.scaleFactor),
      height: Math.round(picture.height / display.scaleFactor),
      useContentSize: true,
      show: false,
      frame: false,
      thickFrame: false,
      roundedCorners: false,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: STREAM_WINDOW,
      backgroundColor: '#100f0e',
      webPreferences: {
        preload: join(__dirname, '../preload/stream.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    this.win = win
    win.setMenu(null)
    win.on('page-title-updated', (e) => e.preventDefault())
    win.on('closed', () => {
      if (this.win === win) void this.stop()
    })
    const here = (): void => {
      if (this.win !== win || win.isDestroyed()) throw new Error('The window for OBS was closed.')
    }

    let timer: NodeJS.Timeout | undefined
    const ready = new Promise<void>((ok, fail) => {
      const heard = (e: IpcMainEvent): void => {
        if (this.owns(e)) ok()
      }
      ipcMain.on('stream:ready', heard)
      this.release.push(() => ipcMain.off('stream:ready', heard))
      timer = setTimeout(() => fail(new Error('The window for OBS did not open.')), READY_TIMEOUT_MS)
    }).finally(() => clearTimeout(timer))
    await Promise.all([this.deps.load(win), ready])
    here()
    win.showInactive()
    const at = screen.dipToScreenRect(null, display.bounds)
    api.placeAtBack(win.getNativeWindowHandle().readBigUInt64LE(), { x: at.x, y: at.y, w: picture.width, h: picture.height })

    let { area } = target
    const shrink = Math.min(1, MAX_WIDTH / area.w)
    const size: ScreenSize = { width: even(area.w * shrink), height: even(area.h * shrink) }
    const send = (m: StreamMessage): void => {
      if (!win.isDestroyed()) win.webContents.send('stream:message', m)
    }
    send({ type: 'init', now: clockNow(), screen: size, picture, look })

    const tell = (e: StreamInput): void => send({ type: 'input', now: clockNow(), event: e })
    // Works on the clock of the user: the picture follows a moment later. Unlike in a
    // recording, automatic zooms go on after a zoom by hand; there is no editor to add them.
    const steering = new ZoomSteering((zoom) => {
      if (!zoom && !steering.camera.zoomed(clockNow())) return
      steering.hold(zoom)
      tell({ t: clockNow(), type: 'hold', zoom })
      this.deps.onZoom(zoom)
      this.deps.aim.update(liveState())
    })
    steering.camera.auto = look.autoZoom
    this.steering = steering
    const liveState = (): LiveState => ({ hud: null, autoZoom: look.autoZoom, held: steering.held, outs: steering.outs, speed: look.motion.speed ?? 'normal' })
    const steer = (e: LiveInput): void => {
      steering.input(e)
      this.deps.aim.input(e)
    }
    const pressed = new Set<string>()
    const where = (): InputArea => ({ area, video: size })
    const windows = followWindows(await windowFinder(target.hwnd), where, (e) => {
      if (e.type !== 'window') return
      const areas = [e.bounds, ...(e.control ? [e.control] : [])]
      steer({ type: 'window', areas: partsOf(areas, size) })
      tell({ t: e.at / 1000, type: 'window', areas })
    })
    this.release.push(windows.stop)
    const stopInput = await watchInput(where, api.pointerOnUs, (e) => {
      const t = e.at / 1000
      // which window has the keyboard does not matter: a click on another program is
      // heard before that program comes to the front, and would be lost
      if (e.type === 'down') pressed.add(e.button)
      else if (e.type === 'up') pressed.delete(e.button)
      if (e.type === 'move' || e.type === 'down' || e.type === 'up') {
        // a drag keeps the zoom for as long as it lasts
        if (pressed.size > 0) steer({ type: 'active' })
        steer({ type: e.type === 'down' ? 'click' : 'move', x: e.x / size.width, y: e.y / size.height })
      } else if (e.type === 'typing') steer({ type: 'active' })
      else if (e.type === 'scroll') steer({ type: 'scroll' })

      if (e.type === 'move') tell({ t, type: 'move', x: e.x, y: e.y })
      else if (e.type === 'down' || e.type === 'up') tell({ t, type: e.type, x: e.x, y: e.y, button: e.button })
      else if (e.type === 'typing' || e.type === 'scroll') tell({ t, type: e.type })
    }, (at) => tell({ t: at / 1000, type: 'leave' }), windows.press)
    this.release.push(stopInput)
    here()
    if (target.hwnd) {
      // a window can be moved while it is shown
      const follow = setInterval(() => (area = api.windowArea(target.hwnd!) ?? area), 100)
      this.release.push(() => clearInterval(follow))
    }
    this.deps.onZoomKey((key) => steering.key(key))
    this.release.push(() => this.deps.onZoomKey(null))
    if (this.status.view !== undefined) {
      this.tellView = (view) => send({ type: 'view', now: clockNow(), t: clockNow(), view })
      this.deps.onViewKey((key) => this.setView(nextView(this.status.view ?? null, key)))
      this.release.push(() => this.deps.onViewKey(null))
    }
    // only a help: the stream does not fail with it
    await this.deps.aim.open(source, liveState()).catch((e) => console.error('aiming:', e))
    this.release.push(() => this.deps.aim.close())
    here()

    const video = await startScreenVideo({
      ffmpeg: this.deps.ffmpeg(),
      target: target.hwnd ? { hwnd: target.hwnd } : { hmonitor: target.hmonitor! },
      size,
      fps: FPS,
      passing: true,
      onPacket: (packet, t) => send({ type: 'packet', now: clockNow(), t, packet }),
      onEnded: (reason) => {
        console.error('stream:', reason)
        void this.stop('What you were showing was closed.')
      }
    })
    if (this.win !== win) {
      await video.stop()
      here()
    }
    this.video = video
    this.set({ ...this.status, phase: 'on', sameScreen: source.kind === 'screen' && display.id === shown })
  }

  async stop(error?: string): Promise<void> {
    const { win, video, release } = this
    this.win = null
    this.video = null
    this.steering = null
    this.tellView = null
    this.source = null
    this.release = []
    for (const r of release) r()
    if (win && !win.isDestroyed()) {
      // Ask the stream renderer to close its VideoDecoder, VideoFrames and WebGL context
      // before destroying the window so GPU memory is released back to the OS immediately.
      await new Promise<void>((done) => {
        const timer = setTimeout(finish, CLOSE_TIMEOUT_MS)
        const onClosed = (e: IpcMainEvent): void => {
          if (!win.isDestroyed() && e.sender === win.webContents) finish()
        }
        function finish(): void {
          clearTimeout(timer)
          ipcMain.off('stream:closed', onClosed)
          done()
        }
        ipcMain.on('stream:closed', onClosed)
        try {
          win.webContents.send('stream:message', { type: 'close', now: clockNow() })
        } catch {
          finish()
        }
      })
      if (!win.isDestroyed()) win.destroy()
    }
    if (this.active || error) this.set({ phase: 'off', ...(error ? { error } : {}) })
    await video?.stop()
  }
}
