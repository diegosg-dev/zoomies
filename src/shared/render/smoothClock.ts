/** further off than this is a jump, not unevenness */
const JUMP_SEC = 0.1
/** share of the difference that is made up for at every screen refresh */
const PULL = 0.05

/**
 * The clock of the sound card moves in uneven steps, and pictures timed by it
 * shake. This one advances evenly with the screen and is only pulled towards
 * the sound, so both stay together.
 */
export class SmoothClock {
  private value: number | null = null
  private last = 0

  reset(): void {
    this.value = null
  }

  /** `sound`: time of the sound; `screen`: time of this screen refresh. Seconds. */
  tick(sound: number, screen: number): number {
    const next = this.value === null ? sound : this.value + Math.max(0, screen - this.last)
    this.last = screen
    const off = sound - next
    this.value = this.value === null || Math.abs(off) > JUMP_SEC ? sound : Math.max(this.value, next + off * PULL)
    return this.value
  }
}
