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
import { partFor } from '../../shared/planner/webcamBubble'
import { defaultProjectFile, type Rect, type SceneView, type ScreenSize } from '../../shared/recording/types'
import { contentRect } from '../../shared/render/scene'
import { uiScaleFor } from '../../shared/render/scenePlan'
import { defaultRenderStyle, styleFromProject } from '../../shared/render/style'
import { STREAM_DELAY_SEC, StreamDirector, type StreamInput, type StreamPicture } from '../../shared/stream/director'
import { LiveFace } from '../../shared/stream/face'
import { displayOf, resolveTarget, windowFinder } from '../capture/backend'
import { followWindows, watchInput, type InputArea } from '../capture/inputRecorder'
import { windowsApi } from '../capture/windowsApi'
import { buildNativeLiveStyle, createNativeHelper, disposeNativeHelper, findNativeHelper, type NativeHelperClient, type NativeLiveHandle, type NativePoseClick, type NativePoseCursor, type NativePoseWebcam } from '../nativeHelper'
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
const PRESS_SEC = 0.22
const POINTER_SHARE = 0.5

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
  aim: { open(source: CaptureSource, s: LiveState): Promise<void>; update(s: LiveState): void; input(e: LiveInput): void; wheel?(steps: number, x: number, y: number): void; close(): void }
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
  private nativeClient: NativeHelperClient | null = null
  private nativeLive: NativeLiveHandle | null = null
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
    if (process.platform === 'win32' && process.env.ZOOMIES_NATIVE_LIVE !== '0' && findNativeHelper()) {
      try {
        await this.openNative(source, look)
        return
      } catch (e) {
        console.warn('native live window unavailable, falling back to Chromium stream window:', e)
        for (const r of this.release) r()
        this.release = []
        this.steering = null
        this.tellView = null
        if (this.nativeLive) {
          const h = this.nativeLive
          this.nativeLive = null
          await h.stop().catch(() => undefined)
        }
        if (this.nativeClient) {
          this.nativeClient.dispose()
          this.nativeClient = null
        }
      }
    }
    await this.openChromium(source, look)
  }

  /** Phase 2: Native Win32/D3D11 OBS window driven by TypeScript StreamDirector + LiveFace (~350 MB less RAM). */
  private async openNative(source: CaptureSource, look: StreamLook): Promise<void> {
    // Release the idle start-screen preview helper while Live runs so only one helper process exists.
    disposeNativeHelper()
    const helper = createNativeHelper()
    if (!helper) throw new Error('native helper absent')
    this.nativeClient = helper
    const { target } = await resolveTarget(source)
    const api = await windowsApi()
    const shown = source.kind === 'screen' ? displayOf(source).id : null
    const display = screen.getAllDisplays().find((d) => d.id !== shown) ?? screen.getPrimaryDisplay()
    const picture = pictureSize(display)
    const at = screen.dipToScreenRect(null, display.bounds)

    const { area } = target
    const shrink = Math.min(1, MAX_WIDTH / area.w)
    const size: ScreenSize = { width: even(area.w * shrink), height: even(area.h * shrink) }
    const crop = target.within
      ? {
          x: (target.area.x - target.within.x) / target.within.w,
          y: (target.area.y - target.within.y) / target.within.h,
          w: target.area.w / target.within.w,
          h: target.area.h / target.within.h
        }
      : undefined
    const style = { ...defaultRenderStyle(), ...styleFromProject(defaultProjectFile()) }
    const uiScale = uiScaleFor(picture, { width: picture.width, height: 1080 }, false)
    const blur = look.motion.blur !== 0
    const speed = look.motion.speed ?? 'normal'
    const director = new StreamDirector(size, { auto: look.autoZoom, speed })
    let face: LiveFace | null = null
    let webcamSize: ScreenSize | null = null
    let earlyView: { view: SceneView; t: number } | null = null
    let before: StreamPicture | null = null

    const handle = await helper.startLive(
      {
        title: STREAM_WINDOW,
        x: Math.round(at.x),
        y: Math.round(at.y),
        width: picture.width,
        height: picture.height,
        captureWidth: size.width,
        captureHeight: size.height,
        fps: FPS,
        delayMs: Math.round(STREAM_DELAY_SEC * 1000),
        ...(target.hwnd ? { hwnd: target.hwnd } : {}),
        ...(target.hmonitor ? { hmonitor: target.hmonitor } : {}),
        ...(crop ? { crop } : {}),
        webcam: look.webcam,
        style: buildNativeLiveStyle(style, uiScale)
      },
      {
        onFps: (fps) => {
          if (this.nativeLive === handle && this.status.phase === 'on') this.set({ ...this.status, fps })
        },
        onWebcamSize: (w, h) => {
          if (this.nativeLive !== handle) return
          webcamSize = { width: w, height: h }
          face = new LiveFace({
            out: picture,
            screen: size,
            webcam: webcamSize,
            paddingPx: style.paddingPx,
            uiScale,
            circle: style.webcamCircle,
            speed
          })
          if (earlyView) face.show(earlyView.view, earlyView.t)
        },
        onNoCamera: () => {
          if (this.nativeLive !== handle || !this.active) return
          const { view: _, ...rest } = this.status
          this.tellView = null
          this.deps.onViewKey(null)
          this.set({ ...rest, noCamera: true })
        },
        onFailed: (message) => {
          if (this.nativeLive === handle) void this.stop(message)
        }
      }
    )
    this.nativeLive = handle

    const tell = (e: StreamInput): void => director.push([e])
    await this.bindControls(source, look, target, api, size, tell, (view) => {
      const t = clockNow()
      if (face) face.show(view, t)
      else earlyView = { view, t }
    })

    const poseTimer = setInterval(() => {
      if (this.nativeLive !== handle) return
      const t = clockNow() - STREAM_DELAY_SEC
      const now = director.step(t)
      const last = before ?? now
      before = now
      const place = face?.step(t, now.view, size.width / now.view.w, now.cursor) ?? null
      const layout = place?.layout ?? null
      const covered = layout?.covered === true
      const frame = layout?.frame ?? contentRect(picture, now.view.w / now.view.h, style.paddingPx * uiScale)
      const c = !layout || covered ? frame : layout.screen
      const radius = style.cornerRadiusPx * uiScale
      const from = blur ? last.view : now.view
      const to = now.view

      let webcam: NativePoseWebcam | null = null
      if (place && webcamSize && place.rect.w > 0 && place.rect.h > 0) {
        const camRect = covered
          ? frame
          : (layout?.webcam ?? { x: c.x + place.rect.x * c.w, y: c.y + place.rect.y * c.h, w: place.rect.w * c.w, h: place.rect.h * c.h })
        const small = layout?.small ?? 1
        const own = style.webcamCircle ? Math.min(camRect.w, camRect.h) / 2 : style.webcamCornerRadiusPx * uiScale
        const camRadius = covered ? radius : own * small + style.cornerRadiusPx * uiScale * (1 - small)
        const seen = partFor(webcamSize, camRect.w, camRect.h)
        webcam = {
          rect: camRect,
          uv: { x: seen.x / webcamSize.width, y: seen.y / webcamSize.height, w: seen.w / webcamSize.width, h: seen.h / webcamSize.height },
          radius: camRadius,
          borderPx: covered || small <= 0 ? 0 : style.webcamBorderPx * uiScale,
          borderAlpha: style.webcamBorderAlpha * small,
          shadowAlpha: covered ? 0 : small > 0 ? 0.64 * small : 1,
          mirror: style.webcamMirror
        }
      }

      const clicks: NativePoseClick[] = []
      let cursor: NativePoseCursor | null = null
      if (!covered) {
        const toX = (x: number): number => c.x + ((x - now.view.x) / now.view.w) * c.w
        const toY = (y: number): number => c.y + ((y - now.view.y) / now.view.h) * c.h
        const grow = Math.sqrt(Math.max(1, size.height / now.view.h))
        if (style.clickEffectSec > 0) {
          for (const cl of now.cursor.clicks) {
            const age = t - cl.t
            if (age < 0 || age >= style.clickEffectSec) continue
            const p = age / style.clickEffectSec
            clicks.push({
              x: toX(cl.x),
              y: toY(cl.y),
              radius: (12 + 34 * (1 - (1 - p) * (1 - p))) * uiScale * grow,
              alpha: (1 - p) * (1 - p) * 0.55
            })
            if (clicks.length >= 4) break
          }
        }
        if (now.cursor.visible) {
          const seen = (v: Rect, p: { x: number; y: number }): [number, number] => [
            c.x + ((p.x - v.x) / v.w) * c.w,
            c.y + ((p.y - v.y) / v.h) * c.h
          ]
          const m = seen(now.view, now.cursor)
          const short = (p: [number, number]): [number, number] => [
            m[0] + (p[0] - m[0]) * POINTER_SHARE,
            m[1] + (p[1] - m[1]) * POINTER_SHARE
          ]
          const trailOn = blur && last.cursor.visible
          const a = trailOn ? short(seen(from, last.cursor)) : m
          const b = trailOn ? short(seen(to, now.cursor)) : m
          const latestClick = now.cursor.clicks[now.cursor.clicks.length - 1]
          const age = latestClick ? t - latestClick.t : Infinity
          const press = age >= 0 && age < PRESS_SEC ? Math.sin((age / PRESS_SEC) * Math.PI) * 0.16 : 0
          cursor = {
            visible: true,
            a,
            m,
            b,
            size: style.cursorScalePx * uiScale * grow * (1 - press)
          }
        }
      }

      handle.sendPose({
        delaySec: STREAM_DELAY_SEC,
        content: c,
        radius,
        covered,
        view: now.view,
        opens: from,
        closes: to,
        screenWidth: size.width,
        screenHeight: size.height,
        clicks,
        cursor,
        webcam
      })
    }, Math.max(8, Math.round(1000 / FPS)))
    this.release.push(() => clearInterval(poseTimer))

    this.set({ ...this.status, phase: 'on', sameScreen: source.kind === 'screen' && display.id === shown })
  }

  private async bindControls(
    source: CaptureSource,
    look: StreamLook,
    target: Awaited<ReturnType<typeof resolveTarget>>['target'],
    api: Awaited<ReturnType<typeof windowsApi>>,
    size: ScreenSize,
    tell: (e: StreamInput) => void,
    onViewChosen: (view: SceneView) => void
  ): Promise<void> {
    let { area } = target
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
      if (e.type === 'down') pressed.add(e.button)
      else if (e.type === 'up') pressed.delete(e.button)
      if (e.type === 'move' || e.type === 'down' || e.type === 'up') {
        if (pressed.size > 0) steer({ type: 'active' })
        steer({ type: e.type === 'down' ? 'click' : 'move', x: e.x / size.width, y: e.y / size.height })
      } else if (e.type === 'typing') steer({ type: 'active' })
      else if (e.type === 'scroll') steer({ type: 'scroll' })

      if (e.type === 'move') tell({ t, type: 'move', x: e.x, y: e.y })
      else if (e.type === 'down' || e.type === 'up') tell({ t, type: e.type, x: e.x, y: e.y, button: e.button })
      else if (e.type === 'typing' || e.type === 'scroll') tell({ t, type: e.type })
    }, (at) => tell({ t: at / 1000, type: 'leave' }), windows.press, (w) => {
      this.deps.aim.wheel?.(-w.dy, w.x / size.width, w.y / size.height)
    })
    this.release.push(stopInput)
    if (target.hwnd) {
      const follow = setInterval(() => (area = api.windowArea(target.hwnd!) ?? area), 100)
      this.release.push(() => clearInterval(follow))
    }
    this.deps.onZoomKey((key) => steering.key(key))
    this.release.push(() => this.deps.onZoomKey(null))
    if (this.status.view !== undefined) {
      this.tellView = onViewChosen
      this.deps.onViewKey((key) => this.setView(nextView(this.status.view ?? null, key)))
      this.release.push(() => this.deps.onViewKey(null))
    }
    await this.deps.aim.open(source, liveState()).catch((e) => console.error('aiming:', e))
    this.release.push(() => this.deps.aim.close())
  }

  private async openChromium(source: CaptureSource, look: StreamLook): Promise<void> {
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

    const { area } = target
    const shrink = Math.min(1, MAX_WIDTH / area.w)
    const size: ScreenSize = { width: even(area.w * shrink), height: even(area.h * shrink) }
    const send = (m: StreamMessage): void => {
      if (!win.isDestroyed()) win.webContents.send('stream:message', m)
    }
    send({ type: 'init', now: clockNow(), screen: size, picture, look })

    const tell = (e: StreamInput): void => send({ type: 'input', now: clockNow(), event: e })
    await this.bindControls(source, look, target, api, size, tell, (view) => send({ type: 'view', now: clockNow(), t: clockNow(), view }))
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
    const { win, nativeLive, nativeClient, video, release } = this
    this.win = null
    this.nativeLive = null
    this.nativeClient = null
    this.video = null
    this.steering = null
    this.tellView = null
    this.source = null
    this.release = []
    for (const r of release) r()
    if (nativeLive) await nativeLive.stop().catch(() => undefined)
    nativeClient?.dispose()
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
