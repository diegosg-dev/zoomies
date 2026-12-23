import type { Display } from 'electron'
import type { CaptureMarks, CaptureSettings, MarkedZoom } from '../shared/capture/capture'
import type { HudAction, HudState, LiveState } from '../shared/ipc'
import type { HeldZoom } from '../shared/planner/liveCamera'
import type { RecorderSession } from '../shared/recorder/session'
import type { UiAction } from '../shared/recorder/uiState'

export type RecordingRequest = Omit<CaptureSettings, 'outDir'>

export interface ControllerDeps {
  session: RecorderSession
  countdown: { open(d: Display): Promise<void>; show(n: number): void; close(): void }
  hud: { open(d: Display, s: HudState): Promise<void>; update(s: HudState): void; close(): void; hoveredSince: number | null }
  /** the picture of the recording on another screen */
  live?: { open(filmed: Display, r: RecordingRequest, s: LiveState): Promise<void>; update(s: LiveState): void; close(): void }
  /** the keys that zoom in and out while recording */
  onZoomKey?(cb: (() => void) | null): void
  /** last place of the pointer in the filmed area, as parts (0..1) of it */
  pointer?(): { x: number; y: number }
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
  private cancel: (() => void) | null = null
  private busy = false

  constructor(private readonly deps: ControllerDeps) {}

  /** the user can stop now */
  get running(): boolean {
    return this.state !== null
  }

  async start(request: RecordingRequest): Promise<void> {
    if (this.busy || this.running) return
    this.busy = true
    this.request = request
    this.zooms = []
    this.held = null
    this.autoZoom = request.autoZoom !== false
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
      const motion = request.motion && Object.keys(request.motion).length > 0 ? request.motion : null
      if (!this.autoZoom || motion) void this.note({ ...(this.autoZoom ? {} : { autoZoom: false }), ...(motion ? { motion } : {}) })
      deps.live?.update(this.liveState())
      deps.onZoomKey?.(() => this.toggleZoom())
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

  /** Zoom in on a place until told otherwise; null = back to the whole picture. */
  holdZoom(zoom: HeldZoom | null): void {
    if (!this.state || this.busy || (!zoom && !this.held)) return
    const now = Date.now()
    const open = this.zooms.at(-1)
    if (this.held && open) open.toMs = now
    if (zoom) this.zooms.push({ fromMs: now, x: zoom.x, y: zoom.y, ...(zoom.still ? { still: true } : {}) })
    this.held = zoom
    this.show({ ...this.state, zoomed: zoom !== null })
    void this.note({ zooms: this.zooms.map((z) => ({ ...z })) })
  }

  /** In at the pointer, or out again. */
  toggleZoom(): void {
    this.holdZoom(this.held ? null : { ...(this.deps.pointer?.() ?? { x: 0.5, y: 0.5 }), still: false })
  }

  /** Counts for the whole recording, whenever it is changed. */
  setAutoZoom(on: boolean): void {
    this.autoZoom = on
    if (this.request) this.request = { ...this.request, autoZoom: on } // also when starting over
    if (this.state) void this.note({ autoZoom: on })
    this.deps.live?.update(this.liveState())
  }

  private liveState(): LiveState {
    return { hud: this.state, autoZoom: this.autoZoom, held: this.held }
  }

  private show(state: HudState): void {
    this.state = state
    this.deps.hud.update(state)
    this.deps.live?.update(this.liveState())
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
    this.deps.onZoomKey?.(null)
    this.deps.countdown.close()
    this.deps.comeBack()
    this.deps.report(action)
  }
}
