import type { Rectangle } from 'electron'

/** Windows needs a few refreshes of the display until a window is really gone from what is captured. */
const SETTLE_MS = 100

/**
 * Keeps Zoomies' main window out of what is captured, but only for as long as something captures the
 * screen: Windows leaves such a window out of the user's own screenshots too.
 */
export class Shield {
  private holds = 0
  private on = false
  private settled: Promise<void> = Promise.resolve()

  constructor(
    private readonly apply: (on: boolean) => void,
    private readonly wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  ) {}

  /** The window is out at once, and `settled` once captures no longer show it. It stays out until every hold is released. */
  hold(): { settled: Promise<void>; release(): void } {
    this.holds++
    this.update()
    let held = true
    return {
      settled: this.settled,
      release: () => {
        if (!held) return
        held = false
        this.holds--
        this.update()
      }
    }
  }

  async during<T>(capture: () => Promise<T>): Promise<T> {
    const { settled, release } = this.hold()
    try {
      await settled
      return await capture()
    } finally {
      release()
    }
  }

  private update(): void {
    const on = this.holds > 0
    if (on === this.on) return
    this.on = on
    this.apply(on)
    if (on) this.settled = this.wait(SETTLE_MS)
  }
}

/** One hold that something switches on and off, as often as it likes. */
export function holdWhile(shield: Shield): (on: boolean) => void {
  let release: (() => void) | null = null
  return (on) => {
    if (on) release ??= shield.hold().release
    else {
      release?.()
      release = null
    }
  }
}

/** a maximized window reaches this far beyond its screen */
const EDGE = 16
/** Is part of the window on this screen? */
export const isOn = (window: Rectangle, display: Rectangle): boolean =>
  Math.min(window.x + window.width, display.x + display.width) - Math.max(window.x, display.x) > EDGE &&
  Math.min(window.y + window.height, display.y + display.height) - Math.max(window.y, display.y) > EDGE
