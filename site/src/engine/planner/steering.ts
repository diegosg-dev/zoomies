import type { AimAction, ZoomKey } from '../ipc'
import type { CameraState } from './zoomPlanner'
import { BARELY_ZOOM, CLOSEST_ZOOM, LiveCamera, NORMAL_ZOOM, ZOOM_STEP, type HeldZoom, type LiveInput } from './liveCamera'

/**
 * Zooming by hand while something is filmed: with keys, with the mouse while
 * Ctrl and Alt are held, or in the live view. Works out which zoom the user
 * means; `want` decides, and says so with `hold`.
 */
export class ZoomSteering {
  held: HeldZoom | null = null
  /** how often the user went back to the whole picture */
  outs = 0
  /** knows where the picture is, the same as the windows that show it */
  readonly camera = new LiveCamera()
  /** last place of the pointer in the filmed area, as parts (0..1) of it */
  private pointer = { x: 0.5, y: 0.5 }

  constructor(
    private readonly want: (zoom: HeldZoom | null) => void,
    private readonly now: () => number = () => Date.now() / 1000
  ) {}

  hold(zoom: HeldZoom | null): void {
    this.held = zoom
    if (!zoom) this.outs++
    this.camera.hold(zoom, this.now())
  }

  /** What is shown now, or will be in a moment. */
  get shows(): CameraState {
    return this.camera.aim(this.now())
  }

  /** What the user does in the filmed area. */
  input(e: LiveInput): void {
    if (e.type === 'move' || e.type === 'click') this.pointer = { x: e.x, y: e.y }
    this.camera.input(e, this.now())
  }

  /** In at the pointer, or out again: also out of a zoom that Zoomies made. */
  toggle(at: { x: number; y: number } = this.pointer): void {
    this.want(this.camera.zoomed(this.now()) ? null : { x: at.x, y: at.y, still: false, zoom: NORMAL_ZOOM })
  }

  /**
   * Closer (positive) or wider than now, starting at `at` when the whole
   * picture is shown. A zoom that stays where it is grows around `at`.
   */
  by(steps: number, at: { x: number; y: number } = this.pointer, still = false): void {
    const now = this.camera.aim(this.now())
    const zoom = Math.min(CLOSEST_ZOOM, now.zoom * ZOOM_STEP ** steps)
    if (zoom < BARELY_ZOOM) return this.want(null)
    if (Math.abs(zoom - now.zoom) < 1e-3) return
    if (now.zoom === 1) return this.want({ x: at.x, y: at.y, still, zoom })
    const stays = this.held?.still ?? still
    const part = stays ? now.zoom / zoom : 1
    this.want({ x: at.x + (now.cx - at.x) * part, y: at.y + (now.cy - at.y) * part, still: stays, zoom })
  }

  /** What the user did while holding Ctrl and Alt. */
  aimed(a: AimAction): void {
    if (a.kind === 'wheel') this.by(a.steps, a)
    else if (a.kind === 'click') this.toggle(a)
    else this.want(a.zoom)
  }

  /** Exactly this close, wherever the camera is; 1 = the whole picture. */
  level(level: number): void {
    const zoom = Math.min(CLOSEST_ZOOM, level)
    if (zoom < BARELY_ZOOM) return this.want(null)
    const now = this.camera.aim(this.now())
    this.want({ ...(now.zoom === 1 ? this.pointer : { x: now.cx, y: now.cy }), still: this.held?.still ?? false, zoom })
  }

  /** Whether a zoom goes after the pointer or stays where it is now. */
  follow(on: boolean): void {
    if (!this.held) return
    const { cx, cy } = this.camera.aim(this.now())
    this.want({ ...(on ? this.pointer : { x: cx, y: cy }), still: !on, zoom: this.held.zoom })
  }

  key(key: ZoomKey): void {
    if (key === 'toggle') this.toggle()
    else if (key === 'stay') {
      // stays here from now on, or follows the pointer again
      if (this.held) this.follow(this.held.still)
    } else this.by(key === 'closer' ? 1 : -1)
  }
}
