/** The part of a video element that is needed here. */
export type Clip = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'paused' | 'pause' | 'play' | 'playbackRate' | 'readyState' | 'seeking'>

/** closer than this to where it should be is good enough */
const CLOSE_SEC = 0.04
/** further off than this cannot be made up for by playing faster or slower */
const LOST_SEC = 0.5
/** the clip that waits behind a cut is meant for this moment */
const SAME_PLACE_SEC = 0.3
/** Playing faster or slower: seconds made up for in every second, at most, and in steps, as every change costs a little. */
const MOST = 0.5
const STEP = 0.1
/** After a jump there is time to play before the next one, or a busy computer would do nothing but jump. */
const REST_MS = 700
/** a jump is aimed this far ahead at most, for the time that it takes itself */
const AIM_SEC = 1

/**
 * A recorded video that is played with parts left out.
 *
 * Jumping within a video takes from a few milliseconds to seconds, depending on
 * how busy the computer is, and meanwhile the picture stands still. So a second
 * copy waits behind the next cut, and at the cut the two change places.
 */
export class CutVideo<T extends Clip> {
  private spare: T | null = null
  private opening = false
  /** where the next cut leads to, as far as is known */
  private next: number | null = null
  private closed = false
  /** where the spare one waits, or is on its way to */
  private waitsAt: number | null = null
  private jumpedAt = -Infinity
  private jumping = false
  private jumpSec = 0

  /** `open`: another copy of the same video, opened when there is a cut */
  constructor(public current: T, private readonly open: () => Promise<T>, private readonly now: () => number = () => performance.now()) {}

  /**
   * Call it for every picture while playing, and `prepare` after it.
   * `t`: the moment that should be shown; `pace`: how many times faster than recorded it goes by there.
   */
  steer(t: number, pace = 1): void {
    const want = Math.max(0, t)
    if (this.jumping && !this.current.seeking) {
      this.jumping = false
      this.jumpSec = Math.min(AIM_SEC, (this.now() - this.jumpedAt) / 1000)
    }
    if (want >= this.current.duration - 0.05) return this.rest()
    const away = Math.abs(want - this.current.currentTime)
    if (away > SAME_PLACE_SEC && this.spare && this.waitsAt !== null && want >= this.waitsAt - 0.02 && want - this.waitsAt < away) {
      // a cut; the spare one may still be on its way, and is there sooner than a new jump would be
      if (this.spare.seeking || this.spare.readyState < 2) return this.current.pause() // what was cut out must not be seen
      const before = this.current
      this.current = this.spare
      this.spare = before
      this.waitsAt = null
      this.jumping = false
      this.jumpedAt = -Infinity
      before.pause()
    }
    this.keepUp(want, pace)
  }

  /** Go there and stand still. */
  place(t: number): void {
    this.pause()
    this.current.currentTime = Math.min(Math.max(0, t), this.current.duration)
  }

  pause(): void {
    this.current.pause()
    if (this.current.playbackRate !== 1) this.current.playbackRate = 1
  }

  /** every copy there is, to let go of */
  close(): T[] {
    this.closed = true
    return this.spare ? [this.current, this.spare] : [this.current]
  }

  private keepUp(want: number, pace: number): void {
    const v = this.current
    const off = want - v.currentTime
    // at a higher speed, the same delay is more of the recording
    if (Math.abs(off) > LOST_SEC * pace) {
      if (!v.seeking && this.now() - this.jumpedAt > REST_MS) {
        this.jumpedAt = this.now()
        this.jumping = true
        v.currentTime = Math.min(want + this.jumpSec * pace, v.duration)
      }
    }
    const late = off / pace
    // a browser plays at most 16 times faster
    const rate = Math.min(16, pace * (Math.abs(late) < CLOSE_SEC ? 1 : 1 + Math.round(Math.max(-MOST, Math.min(MOST, late * 2)) / STEP) * STEP))
    if (Math.abs(rate - v.playbackRate) > STEP / 2) v.playbackRate = rate
    if (v.paused) void v.play().catch(() => undefined)
  }

  /**
   * Have a copy wait where the next cut leads to; null = no cut comes. Also worth calling before
   * playing: opening a video keeps the graphics chip busy, which would be seen then.
   */
  prepare(next: number | null): void {
    this.next = next
    if (next === null || this.waitsAt === next) return
    if (this.spare) {
      if (this.spare.seeking) return
      this.spare.pause()
      if (this.spare.playbackRate !== 1) this.spare.playbackRate = 1
      this.spare.currentTime = next
      this.waitsAt = next
    } else if (!this.opening) {
      this.opening = true
      this.open().then(
        (v) => {
          this.spare = v
          if (this.closed) this.dropped(v)
          else this.prepare(this.next)
        },
        () => undefined // it works with one, only less smoothly
      )
    }
  }

  /** opened too late to be needed */
  dropped: (v: T) => void = () => undefined

  /** past its end: hold the last picture instead of starting over */
  private rest(): void {
    const v = this.current
    if (!v.paused) v.pause()
    if (v.currentTime < v.duration - 0.12 && !v.seeking) v.currentTime = v.duration // a cut led here
  }
}
