/**
 * What happens between the user's screen and the window for OBS. The camera,
 * the steering, the second of delay and the place of the face are the app's own.
 */
import { DESK, windowAt } from './desktop'
import { partsOf } from './engine/planner/frames'
import { ZoomSteering } from './engine/planner/steering'
import type { AimAction } from './engine/ipc'
import type { CameraState } from './engine/planner/zoomPlanner'
import type { RecordedEvent, SceneView } from './engine/recording/types'
import { STREAM_DELAY_SEC, StreamDirector, type StreamPicture } from './engine/stream/director'
import { LiveFace, type FacePlace } from './engine/stream/face'
import { WIDE } from './film'

export interface Spot {
  x: number
  y: number
}
export interface OnAir extends StreamPicture {
  /** the moment that is shown, a second ago */
  t: number
  zoom: number
  face: FacePlace
}

export class Live {
  /** seconds; stands still while nobody is looking */
  now = 0
  view: SceneView = 'screen'
  pointer: Spot = { x: 800, y: 560 }
  readonly clicks: RecordedEvent[] = []
  private readonly director = new StreamDirector(DESK, { auto: true, speed: 'normal' })
  private readonly face = new LiveFace({
    out: { width: WIDE.w, height: WIDE.h }, screen: DESK, webcam: { width: 1600, height: 900 }, paddingPx: 60, uiScale: 1, circle: false, speed: 'normal'
  })
  private readonly steering: ZoomSteering = new ZoomSteering((zoom) => {
    this.steering.hold(zoom)
    this.director.push([{ t: this.now, type: 'hold', zoom }])
  }, () => this.now)

  /** zoomed in by hand right now */
  get held(): boolean {
    return this.steering.held !== null
  }
  get still(): boolean {
    return this.steering.held?.still ?? false
  }
  /** what viewers are about to see, as parts of the screen */
  get aim(): CameraState {
    return this.steering.camera.aim(this.now)
  }

  move(p: Spot): void {
    this.pointer = p
    this.steering.input({ type: 'move', x: p.x / DESK.width, y: p.y / DESK.height })
    this.director.push([{ t: this.now, type: 'move', ...p }])
  }
  down(p: Spot): void {
    this.move(p)
    const window = windowAt(p)
    const areas = window ? [window] : []
    this.steering.input({ type: 'window', areas: partsOf(areas, DESK) })
    this.director.push([{ t: this.now, type: 'window', areas }])
    this.clicks.push({ t: this.now, type: 'click', ...p, button: 'left' })
    this.steering.input({ type: 'click', x: p.x / DESK.width, y: p.y / DESK.height })
    this.director.push([{ t: this.now, type: 'down', ...p, button: 'left' }])
  }
  up(p: Spot): void {
    this.director.push([{ t: this.now, type: 'up', ...p, button: 'left' }])
  }
  /** the mouse while Ctrl and Alt are held */
  steer(a: AimAction): void {
    this.steering.aimed(a)
  }
  /** a step closer or wider, around the pointer */
  closer(steps: number): void {
    this.steering.by(steps)
  }
  whole(): void {
    this.steering.level(1)
  }
  show(view: SceneView): void {
    this.view = view
    // changes are halfway at their moment, and that has to be still to come
    this.face.show(view, this.now)
  }

  step(dt: number): OnAir {
    this.now += dt
    const t = this.now - STREAM_DELAY_SEC
    const picture = this.director.step(t)
    const zoom = DESK.width / picture.view.w
    return { ...picture, t, zoom, face: this.face.step(t, picture.view, zoom, picture.cursor) }
  }
}
