import type { Display } from 'electron'
import type { CaptureMarks, CaptureSettings, MarkedZoom } from '../shared/capture/capture'
import type { AimAction, HudAction, HudState, LiveState, ZoomKey } from '../shared/ipc'
import { BARELY_ZOOM, CLOSEST_ZOOM, LiveCamera, NORMAL_ZOOM, ZOOM_STEP, type HeldZoom, type LiveInput } from '../shared/planner/liveCamera'
import type { MotionSettings, ZoomSpeed } from '../shared/recording/types'
import type { RecorderSession } from '../shared/recorder/session'
import type { UiAction } from '../shared/recorder/uiState'

export type RecordingRequest = Omit<CaptureSettings, 'outDir'>

export interface ControllerDeps {
  session: RecorderSession
  countdown: { open(d: Display): Promise<void>; show(n: number): void; close(): void }
  hud: { open(d: Display, s: HudState): Promise<void>; update(s: HudState): void; close(): void; hoveredSince: number | null }
  /** the picture of the recording on another screen */
  live?: { open(filmed: Display, r: RecordingRequest, s: LiveState): Promise<void>; update(s: LiveState): void; input(e: LiveInput): void; close(): void }
  /** the keys that zoom while recording */
  onZoomKey?(cb: ((key: ZoomKey) => void) | null): void
  /** the see-through window for aiming, there while Ctrl and Alt are held */
  aim?: { open(r: RecordingRequest, s: LiveState): Promise<void>; update(s: LiveState): void; input(e: LiveInput): void; close(): void }
  displayOf(settings: RecordingRequest): Display
  countdownSec(): number
  /** Escape gives up while the numbers are showing */
  onEscape(cb: (() => void) | null): void
  /** tells the main window what happened */
  report(action: UiAction): void
  /** main window out of the way, or back */
  stepAside(): void
  comeBack(): void
  wait?(ms: number): Promise<void>
}

const CANCELLED = Symbol('cancelled')
/** how long the numbers take to fly away */
const LEAVE_MS = 180
/** changes that follow each other sooner are one movement: turning the wheel is not five zooms */
const SAME_GESTURE_MS = 700
/** ...but not for longer than this, or a slow way across the screen would become one step */
const LONGEST_GESTURE_MS = 1500

/**
 * One recording from the press of the button to the finished folder. The
 * capture starts together with the countdown, because devices need a second or
 * two to get going; the video begins when the countdown is over, so nothing the
 * user says first is lost.
 */
export class RecordingController {
  private request: RecordingRequest | null = null
  private state: HudState | null = null
  private pauses: Array<{ fromMs: number; toMs?: number }> = []
  private zooms: MarkedZoom[] = []
  private held: HeldZoom | null = null
  private autoZoom = true
  /** the user switched automatic zooms on again after zooming by hand, so they stay on */
  private autoWanted = false
  private motion: MotionSettings = {}
  /** knows where the picture is, the same as the windows that show it */
  private camera = new LiveCamera()
  /** last place of the pointer in the filmed area, as parts (0..1) of it */
  private pointer = { x: 0.5, y: 0.5 }
  private changedAt = -Infinity
  private cancel: (() => void) | null = null
  private busy = false

  constructor(private readonly deps: ControllerDeps) {}

  /** the user can stop now */
  get running(): boolean {
    return this.state !== null
  }

  /** from the press of the button until everything is saved */
  get active(): boolean {
    return this.busy || this.running
  }

  async start(request: RecordingRequest): Promise<void> {
    if (this.busy || this.running) return
    this.busy = true
    this.request = request
    this.zooms = []
    this.held = null
    this.autoZoom = request.autoZoom !== false
    this.autoWanted = false
    this.motion = request.motion ?? {}
    this.changedAt = -Infinity
    this.camera = new LiveCamera()
    this.camera.auto = this.autoZoom
    const { deps } = this
    const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const seconds = deps.countdownSec()
    const display = deps.displayOf(request)
    const cancelled = new Promise<typeof CANCELLED>((res) => (this.cancel = () => res(CANCELLED)))
    deps.report({ type: 'reset' }) // an earlier error is over
    deps.report({ type: 'begin', from: seconds })
    deps.stepAside()
    const capture = deps.session.start(request)
    capture.catch(() => undefined) // handled below, after the numbers are gone
    // only a help: a recording does not wait for it or fail with it
    void deps.live?.open(display, request, this.liveState()).catch((e) => console.error('live view:', e))
    try {
      const count = async (): Promise<void> => {
        if (seconds === 0) return
        deps.onEscape(() => this.cancel?.())
        await deps.countdown.open(display)
        for (let n = seconds; n > 0; n--) {
          deps.countdown.show(n)
          await wait(1000)
          deps.report({ type: 'tick' })
        }
      }
      // whichever fails first ends the countdown
      const outcome = await Promise.race([cancelled, Promise.all([count(), capture])])
      if (outcome === CANCELLED) {
        await capture.catch(() => undefined)
        await deps.session.discard()
        this.end({ type: 'reset' })
        return
      }
      const dir = await capture
      if (seconds > 0) {
        deps.countdown.show(0)
        await wait(LEAVE_MS)
      }
      const now = Date.now()
      if (seconds > 0) await deps.session.mark({ beginAtMs: now })
      this.pauses = []
      this.state = { startedAtMs: now, pausedMs: 0, pausedSinceMs: null, mic: request.mic, finishing: false, zoomed: false }
      const motion = Object.keys(this.motion).length > 0 ? this.motion : null
      if (!this.autoZoom || motion) void this.note({ ...(this.autoZoom ? {} : { autoZoom: false }), ...(motion ? { motion } : {}) })
      this.tell()
      deps.onZoomKey?.((key) => this.zoomKey(key))
      void deps.aim?.open(request, this.liveState()).catch((e) => console.error('aiming:', e))
      deps.report({ type: 'started', dir })
      await deps.hud.open(display, this.state).catch((e) => console.error('recorder bar:', e))
    } catch (e) {
      await capture.then(() => deps.session.discard()).catch(() => undefined)
      this.end({ type: 'fail', message: e instanceof Error ? e.message : String(e) })
    } finally {
      deps.onEscape(null)
      deps.countdown.close()
      this.cancel = null
      this.busy = false
    }
  }

  act(action: HudAction): void {
    if (!this.state || this.busy) return
    if (action === 'stop') void this.stop(this.deps.hud.hoveredSince ?? undefined)
    else if (action === 'pause') void this.togglePause()
    else if (action === 'zoom') this.toggleZoom()
    else void this.throwAway(action === 'restart')
  }

  /** What the user does in the filmed area. */
  input(e: LiveInput): void {
    if (e.type !== 'active') this.pointer = { x: e.x, y: e.y }
    this.camera.input(e, Date.now() / 1000)
    this.deps.live?.input(e)
    this.deps.aim?.input(e)
  }

  /** Zoom in on a place until told otherwise; null = back to the whole picture. */
  holdZoom(zoom: HeldZoom | null): void {
    if (!this.state || this.busy) return
    const now = Date.now()
    if (!zoom && !this.camera.zoomed(now / 1000)) return
    const open = this.zooms.at(-1)
    const oneMovement = this.held !== null && open !== undefined && now - this.changedAt < SAME_GESTURE_MS && now - open.fromMs < LONGEST_GESTURE_MS
    if (zoom) {
      const mark = { x: zoom.x, y: zoom.y, scale: zoom.zoom, ...(zoom.still ? { still: true } : {}) }
      if (oneMovement) this.zooms[this.zooms.length - 1] = { fromMs: open.fromMs, ...mark }
      else {
        if (this.held && open) open.toMs = now
        this.zooms.push({ fromMs: now, ...mark })
      }
    } else if (this.held && open) open.toMs = now
    this.changedAt = now
    this.held = zoom
    // whoever zooms by hand is in charge from then on
    const takesOver = this.autoZoom && !this.autoWanted
    if (takesOver) this.camera.auto = this.autoZoom = false
    this.camera.hold(zoom)
    this.show({ ...this.state, zoomed: zoom !== null })
    void this.note({ zooms: this.zooms.map((z) => ({ ...z })), ...(takesOver ? { autoUntilMs: now } : {}) })
  }

  /** In at the pointer, or out again. */
  toggleZoom(): void {
    this.holdZoom(this.held ? null : { ...this.pointer, still: false, zoom: NORMAL_ZOOM })
  }

  /**
   * Closer (positive) or wider than now, starting at `at` when the whole
   * picture is shown. A zoom that stays where it is grows around `at`.
   */
  zoomBy(steps: number, at: { x: number; y: number } = this.pointer, still = false): void {
    if (!this.state) return
    const now = this.camera.aim(Date.now() / 1000)
    const zoom = Math.min(CLOSEST_ZOOM, now.zoom * ZOOM_STEP ** steps)
    if (zoom < BARELY_ZOOM) return this.holdZoom(null)
    if (Math.abs(zoom - now.zoom) < 1e-3) return
    if (now.zoom === 1) return this.holdZoom({ x: at.x, y: at.y, still, zoom })
    const stays = this.held?.still ?? still
    const part = stays ? now.zoom / zoom : 1
    this.holdZoom({ x: at.x + (now.cx - at.x) * part, y: at.y + (now.cy - at.y) * part, still: stays, zoom })
  }

  /** What the user did while holding Ctrl and Alt. */
  aimed(a: AimAction): void {
    if (a.kind === 'wheel') this.zoomBy(a.steps, a)
    else if (a.kind === 'click') this.holdZoom(this.held ? null : { x: a.x, y: a.y, still: false, zoom: NORMAL_ZOOM })
    else this.holdZoom(a.zoom)
  }

  /** Exactly this close, wherever the camera is; 1 = the whole picture. */
  setLevel(level: number): void {
    const zoom = Math.min(CLOSEST_ZOOM, level)
    if (!this.state || zoom < BARELY_ZOOM) return this.holdZoom(null)
    const now = this.camera.aim(Date.now() / 1000)
    this.holdZoom({ ...(now.zoom === 1 ? this.pointer : { x: now.cx, y: now.cy }), still: this.held?.still ?? false, zoom })
  }

  /** Whether a zoom goes after the pointer or stays where it is now. */
  setFollow(on: boolean): void {
    if (!this.held) return
    const { cx, cy } = this.camera.aim(Date.now() / 1000)
    this.holdZoom({ ...(on ? this.pointer : { x: cx, y: cy }), still: !on, zoom: this.held.zoom })
  }

  private zoomKey(key: ZoomKey): void {
    if (key === 'toggle') this.toggleZoom()
    else if (key === 'stay') {
      // stays here from now on, or follows the pointer again
      if (this.held) this.setFollow(this.held.still)
    } else this.zoomBy(key === 'closer' ? 1 : -1)
  }

  /** Counts for the whole recording, whenever it is changed. */
  setSpeed(speed: ZoomSpeed): void {
    this.motion = { ...this.motion, speed }
    if (this.request) this.request = { ...this.request, motion: this.motion } // also when starting over
    if (this.state) void this.note({ motion: this.motion })
    this.tell()
  }

  /** Counts for the whole recording, whenever it is changed. */
  setAutoZoom(on: boolean): void {
    this.autoZoom = on
    this.autoWanted = on
    if (this.request) this.request = { ...this.request, autoZoom: on } // also when starting over
    if (this.state) void this.note({ autoZoom: on, autoUntilMs: undefined })
    this.camera.auto = on
    this.tell()
  }

  private liveState(): LiveState {
    return { hud: this.state, autoZoom: this.autoZoom, held: this.held, speed: this.motion.speed ?? 'normal' }
  }

  private show(state: HudState): void {
    this.state = state
    this.deps.hud.update(state)
    this.tell()
  }

  private tell(): void {
    const state = this.liveState()
    this.deps.live?.update(state)
    this.deps.aim?.update(state)
  }

  private async note(marks: CaptureMarks): Promise<void> {
    await this.deps.session.mark(marks).catch((e) => console.error('noting something for the recording:', e))
  }

  /** `endAtMs`: the video ends there, e.g. where the user went for the stop button */
  async stop(endAtMs?: number): Promise<void> {
    if (!this.state || this.busy) return
    this.busy = true
    const { deps } = this
    this.show({ ...this.state, finishing: true })
    deps.report({ type: 'stopRequested' })
    try {
      const dir = deps.session.activeDir!
      await deps.session.stop(endAtMs)
      this.end({ type: 'stopped', dir })
    } catch (e) {
      this.end({ type: 'fail', message: e instanceof Error ? e.message : String(e) })
    } finally {
      this.busy = false
    }
  }

  private async togglePause(): Promise<void> {
    const s = this.state!
    // going for the button belongs to the pause, coming back from it too
    const now = Date.now()
    if (s.pausedSinceMs === null) {
      const from = Math.max(s.startedAtMs, this.deps.hud.hoveredSince ?? now)
      this.pauses.push({ fromMs: from })
      this.show({ ...s, pausedSinceMs: from })
    } else {
      this.pauses[this.pauses.length - 1]!.toMs = now
      this.show({ ...s, pausedSinceMs: null, pausedMs: s.pausedMs + now - s.pausedSinceMs })
    }
    await this.note({ pauses: this.pauses.map((p) => ({ ...p })) })
  }

  private async throwAway(again: boolean): Promise<void> {
    this.busy = true
    const { deps, request } = this
    deps.hud.close()
    deps.onZoomKey?.(null)
    deps.aim?.close()
    try {
      await deps.session.discard()
    } catch (e) {
      console.error('discarding a recording:', e)
    }
    this.busy = false
    if (again && request) {
      this.state = null
      deps.report({ type: 'reset' })
      await this.start(request)
    } else this.end({ type: 'reset' })
  }

  private end(action: UiAction): void {
    this.state = null
    this.deps.hud.close()
    this.deps.live?.close()
    this.deps.aim?.close()
    this.deps.onZoomKey?.(null)
    this.deps.countdown.close()
    this.deps.comeBack()
    this.deps.report(action)
  }
}
