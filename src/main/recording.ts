import type { Display } from 'electron'
import type { CaptureMarks, CaptureSettings, MarkedZoom } from '../shared/capture/capture'
import type { AimAction, HudAction, HudState, LiveState, TopicKey, ViewKey, ZoomKey } from '../shared/ipc'
import type { HeldZoom, LiveInput } from '../shared/planner/liveCamera'
import { nextView } from '../shared/edit/views'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { ZoomSteering } from '../shared/planner/steering'
import { VIEWS, type MotionSettings, type SceneView, type ZoomSpeed } from '../shared/recording/types'
import { recordedSec } from '../shared/recorder/hudTime'
import type { RecorderSession } from '../shared/recorder/session'
import type { Topic } from '../shared/recorder/topics'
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
  /** the keys that change between face and screen, with a webcam */
  onViewKey?(cb: ((key: ViewKey) => void) | null): void
  /** what the user wants to talk about, and the keys that go through it */
  topics?(): Topic[]
  onTopicKey?(cb: ((key: TopicKey) => void) | null): void
  /** the key after a mistake */
  onMistakeKey?(cb: (() => void) | null): void
  /** the see-through window for aiming, there while Ctrl and Alt are held */
  aim?: { open(r: RecordingRequest, s: LiveState): Promise<void>; update(s: LiveState): void; input(e: LiveInput): void; close(): void }
  /**
   * What the window for OBS shows right now, null when it is closed. While it is open it leads:
   * keys and mouse steer it, and it passes on every zoom and view, so that both show the same.
   */
  leader?(): { zoom: HeldZoom | null; view: SceneView | null } | null
  displayOf(settings: RecordingRequest): Display
  countdownSec(): number
  /** a recording is complete, and nobody has seen it yet */
  finished?(dir: string): Promise<void>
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
/** pressed again sooner, it is the same mistake */
const SAME_MISTAKE_MS = 1000
/** how soon the recorder bar knows that an automatic zoom is over */
const LOOK_MS = 250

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
  private autoZoom = true
  /** the user switched automatic zooms on again after zooming by hand, so they stay on */
  private autoWanted = false
  private motion: MotionSettings = {}
  private views: NonNullable<CaptureMarks['views']> = []
  private checked = new Map<number, Set<number>>()
  private topics: Topic[] = []
  private talked: NonNullable<CaptureMarks['topics']> = []
  private visitedTopics = new Set<number>()
  private mistakes: number[] = []
  private steering = new ZoomSteering((zoom) => this.holdZoom(zoom))
  private changedAt = -Infinity
  private cancel: (() => void) | null = null
  /** looks whether an automatic zoom is over */
  private looking: NodeJS.Timeout | null = null
  private busy = false
  private cameraReady = false
  private runId = 0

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
    const run = ++this.runId
    this.cameraReady = false
    this.request = request
    this.zooms = []
    this.views = []
    this.autoZoom = request.autoZoom !== false
    // live, automatic zooms go on after a zoom by hand; the recording shows what the viewers saw
    this.autoWanted = this.deps.leader?.() != null
    this.motion = request.motion ?? {}
    this.changedAt = -Infinity
    this.steering = new ZoomSteering((zoom) => this.holdZoom(zoom))
    this.steering.camera.auto = this.autoZoom
    const { deps } = this
    const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const seconds = deps.countdownSec()
    const display = deps.displayOf(request)
    const cancelled = new Promise<typeof CANCELLED>((res) => (this.cancel = () => res(CANCELLED)))
    deps.report({ type: 'reset' }) // an earlier error is over
    deps.report({ type: 'begin', from: seconds })
    deps.stepAside()
    const capture = deps.session.start(request)
    capture.then(
      () => {
        if (this.runId === run && request.webcam) {
          this.cameraReady = true
          this.tell()
        }
      },
      () => undefined // handled below, after the numbers are gone
    )
    // only a help: a recording does not wait for it or fail with it
    if (request.source.kind !== 'camera') void deps.live?.open(display, request, this.liveState()).catch((e) => console.error('live view:', e))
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
        this.runId++
        this.cameraReady = false
        this.tell()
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
      this.state = { startedAtMs: now, pausedMs: 0, pausedSinceMs: null, mic: request.mic, finishing: false, zoomed: false, ...(request.source.kind === 'camera' ? { cameraOnly: true } : request.webcam ? { view: null } : {}) }
      this.topics = deps.topics?.() ?? []
      this.checked.clear()
      this.talked = []
      this.visitedTopics = new Set()
      this.mistakes = []
      deps.onMistakeKey?.(() => this.mistake())
      if (this.topics.length > 0) {
        this.goToTopic(0, now)
        deps.onTopicKey?.((key) => this.stepTopic(key))
      }
      const motion = Object.keys(this.motion).length > 0 ? this.motion : null
      if (!this.autoZoom || motion) void this.note({ ...(this.autoZoom ? {} : { autoZoom: false }), ...(motion ? { motion } : {}) })
      if (request.webcam && request.autoViews !== false) void this.note({ autoViews: true })
      this.tell()
      if (!deps.leader?.()) this.takeControls(request)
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
    // whatever was already chosen live counts from the first picture
    const led = deps.leader?.()
    if (!led || !this.state) return
    const from = this.state.startedAtMs
    if (led.zoom) this.holdZoom(led.zoom, from)
    if (led.view) this.setView(led.view, from)
  }

  /** The window for OBS was closed: from now on keys and mouse steer the recording. */
  leaderGone(): void {
    if (this.state && this.request && !this.state.finishing) this.takeControls(this.request)
  }

  private takeControls(request: RecordingRequest): void {
    if (request.source.kind === 'camera') return // there is nothing to zoom into and nothing to change to
    this.deps.onZoomKey?.((key) => this.steering.key(key))
    if (request.webcam) this.deps.onViewKey?.((key) => this.stepView(key))
    void this.deps.aim?.open(request, this.liveState()).catch((e) => console.error('aiming:', e))
  }

  act(action: HudAction): void {
    if (!this.state || this.busy) return
    if (action === 'stop') void this.stop(this.deps.hud.hoveredSince ?? undefined)
    else if (action === 'pause') void this.togglePause()
    else if (action === 'zoom') this.toggleZoom()
    else if (action === 'restart' || action === 'discard') void this.throwAway(action === 'restart')
    else if (action === 'mistake') this.mistakeOnBar()
    else if (action === 'next' || action === 'back') this.stepTopic(action)
    // the chosen one again: Zoomies decides from here on
    else if (VIEWS.includes(action)) this.setView(this.state.view === action ? null : action)
  }

  /** What the camera shows. */
  get camera(): CameraState {
    return this.steering.shows
  }

  /** What the user does in the filmed area. */
  input(e: LiveInput): void {
    this.steering.input(e)
    this.deps.live?.input(e)
    this.deps.aim?.input(e)
    this.tellZoomed()
  }

  /** The button in the recorder bar leads out of every zoom, also of one that Zoomies made. */
  private tellZoomed(): void {
    if (this.looking) clearTimeout(this.looking)
    this.looking = null
    if (!this.state || this.state.finishing) return
    const zoomed = this.steering.camera.zoomed(Date.now() / 1000)
    if (zoomed !== this.state.zoomed) this.show({ ...this.state, zoomed })
    if (zoomed && !this.steering.held) this.looking = setTimeout(() => this.tellZoomed(), LOOK_MS)
  }

  /** Zoom in on a place until told otherwise; null = back to the whole picture. */
  holdZoom(zoom: HeldZoom | null, now = Date.now()): void {
    if (!this.state || this.busy || this.state.cameraOnly) return
    const { held, camera } = this.steering
    if (!zoom && !camera.zoomed(now / 1000)) return
    const open = this.zooms.at(-1)
    const oneMovement = held !== null && open !== undefined && now - this.changedAt < SAME_GESTURE_MS && now - open.fromMs < LONGEST_GESTURE_MS
    if (zoom) {
      const mark = { x: zoom.x, y: zoom.y, scale: zoom.zoom, ...(zoom.still ? { still: true } : {}) }
      if (oneMovement) this.zooms[this.zooms.length - 1] = { fromMs: open.fromMs, ...mark }
      else {
        if (held && open) open.toMs = now
        this.zooms.push({ fromMs: now, ...mark })
      }
    } else if (held && open) open.toMs = now
    this.changedAt = now
    // whoever zooms by hand is in charge from then on
    const takesOver = this.autoZoom && !this.autoWanted
    if (takesOver) camera.auto = this.autoZoom = false
    this.steering.hold(zoom)
    this.show({ ...this.state, zoomed: zoom !== null })
    void this.note({ zooms: this.zooms.map((z) => ({ ...z })), ...(takesOver ? { autoUntilMs: now } : {}) })
  }

  /** Who fills the picture from now on: the face, both, or the screen; null = Zoomies decides. */
  setView(view: SceneView | null, now = Date.now()): void {
    if (!this.state || this.busy || this.state.view === undefined || this.state.view === view) return
    this.views.push({ atMs: now, view })
    this.show({ ...this.state, view })
    void this.note({ views: this.views.map((v) => ({ ...v })) })
  }

  private goToTopic(index: number, now: number): void {
    const topic = this.topics[index]!
    this.talked.push({ atMs: now, title: topic.title })
    this.visitedTopics.add(index)
    this.show({
      ...this.state!,
      checkedPoints: [...(this.checked.get(index + 1) ?? [])],
      topic: {
        number: index + 1,
        count: this.topics.length,
        now: topic,
        next: this.topics[index + 1]?.title ?? null,
        all: this.topics.map((t) => t.title),
        visited: [...this.visitedTopics],
        sinceSec: recordedSec(this.state!, now)
      }
    })
    void this.note({ topics: this.talked.map((t) => ({ ...t })) })
  }

  /** Both windows share the checklist. Ignore clicks from a topic we just left. */
  togglePoint(number: number, index: number): void {
    const topic = this.state?.topic
    if (!this.state || !topic || topic.number !== number || this.state.finishing) return
    if (!Number.isInteger(index) || index < 0 || index >= topic.now.notes.length) return
    const points = this.checked.get(number) ?? new Set<number>()
    if (!points.delete(index)) points.add(index)
    this.checked.set(number, points)
    this.show({ ...this.state, checkedPoints: [...points] })
  }

  /** Jump straight to any topic by 0-based index. */
  jumpTopic(index: number): void {
    if (!this.state?.topic || this.busy) return
    if (!Number.isInteger(index) || index < 0 || index >= this.topics.length) return
    if (index === this.state.topic.number - 1) return
    this.goToTopic(index, Date.now())
  }

  /** On to the next topic, or one back. */
  private stepTopic(key: TopicKey): void {
    if (!this.state?.topic || this.busy) return
    const index = this.state.topic.number - 1 + (key === 'next' ? 1 : -1)
    if (index >= 0 && index < this.topics.length) this.goToTopic(index, Date.now())
  }

  /** That went wrong: what was said last is left out, and the user says it again. */
  mistake(now = Date.now()): void {
    if (!this.state || this.busy || this.state.pausedSinceMs !== null) return
    if (now - (this.mistakes.at(-1) ?? -Infinity) < SAME_MISTAKE_MS) return
    this.mistakes.push(now)
    this.show({ ...this.state, mistakes: this.mistakes.length })
    void this.note({ mistakes: [...this.mistakes] })
  }

  /** Pressed in the bar: going there is not part of the attempt. The pointer may stay there for the next one. */
  private mistakeOnBar(): void {
    const { hoveredSince } = this.deps.hud
    this.mistake(hoveredSince !== null && hoveredSince > (this.mistakes.at(-1) ?? 0) ? hoveredSince : undefined)
  }

  private stepView(towards: ViewKey): void {
    this.setView(nextView(this.state?.view ?? null, towards))
  }

  /** In at the pointer, or out again, also out of a zoom that Zoomies made. */
  toggleZoom(): void {
    this.steering.toggle()
  }

  /** Closer (positive) or wider than now. */
  zoomBy(steps: number, at?: { x: number; y: number }, still?: boolean): void {
    this.steering.by(steps, at, still)
  }

  /** What the user did while holding Ctrl and Alt. */
  aimed(a: AimAction): void {
    this.steering.aimed(a)
  }

  /** Exactly this close, wherever the camera is; 1 = the whole picture. */
  setLevel(level: number): void {
    this.steering.level(level)
  }

  /** Whether a zoom goes after the pointer or stays where it is now. */
  setFollow(on: boolean): void {
    this.steering.follow(on)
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
    this.steering.camera.auto = on
    this.tell()
    this.tellZoomed()
  }

  private liveState(): LiveState {
    const webcam = this.request?.webcam
      ? { id: this.request.webcamId ?? null, ...(this.request.webcamLabel ? { label: this.request.webcamLabel } : {}), ready: this.cameraReady }
      : undefined
    return { hud: this.state, autoZoom: this.autoZoom, held: this.steering.held, outs: this.steering.outs, speed: this.motion.speed ?? 'normal', ...(webcam ? { webcam } : {}) }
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
      await deps.finished?.(dir).catch((e) => console.error('finishing touches:', e)) // the recording is fine without them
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
    this.runId++
    this.cameraReady = false
    this.tell()
    const { deps, request } = this
    deps.hud.close()
    deps.onZoomKey?.(null)
    deps.onViewKey?.(null)
    deps.onTopicKey?.(null)
    deps.onMistakeKey?.(null)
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
    this.runId++
    this.cameraReady = false
    this.state = null
    this.deps.hud.close()
    this.deps.live?.close()
    this.deps.aim?.close()
    this.deps.onZoomKey?.(null)
    this.deps.onViewKey?.(null)
    this.deps.onTopicKey?.(null)
    this.deps.onMistakeKey?.(null)
    this.deps.countdown.close()
    this.deps.comeBack()
    this.deps.report(action)
  }
}
