/**
 * When the first picture of a camera recording was taken.
 *
 * MediaRecorder's start event cannot say: Chromium sends it with the first data, after the encoder has started
 * and handed out its first picture. That is 0.15 to 0.4 s later, more on a busy computer or in the dark, and the
 * face was that much late against the voice. The file itself begins with the first picture that arrives after
 * `start()` (measured, 5 of 5), so that one is watched for, on a copy of the camera's track.
 */

/** a picture is never older than this when it arrives; if it seems so, its stamp is from another clock */
const MOST_LATE_MS = 1000

/**
 * `arrived`, `ticks`: the wall clock and the clock of the stamps at the moment it arrived, `stampMs`: its own stamp.
 * The stamp is when the camera handed it to Windows; without a usable one the arrival has to do.
 */
export function takenAt(arrived: number, ticks: number, stampMs: number): number {
  const late = ticks - stampMs
  return late >= 0 && late < MOST_LATE_MS ? arrived - late : arrived
}

interface PictureReader {
  read(): Promise<{ done: boolean; value?: { timestamp: number; close(): void } }>
  cancel(): Promise<void>
}
type Processor = new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: { getReader(): PictureReader } }

export interface FirstPicture {
  /** call it right before the recorder is started */
  begin(): void
  /** wall clock of the first picture after that; null if none came or this browser cannot tell */
  taken: Promise<number | null>
  stop(): void
}

/** Watches from now on, so that it is already running when the recorder starts. */
export function watchFirstPicture(track: MediaStreamTrack, wallClock: () => number, ticks: () => number): FirstPicture {
  const make = (globalThis as { MediaStreamTrackProcessor?: Processor }).MediaStreamTrackProcessor
  if (!make) return { begin: () => undefined, taken: Promise.resolve(null), stop: () => undefined }
  const copy = track.clone()
  const reader = new make({ track: copy, maxBufferSize: 1 }).readable.getReader()
  let from = Infinity
  let over = false
  const stop = (): void => {
    if (over) return
    over = true
    copy.stop()
    void reader.cancel().catch(() => undefined)
  }
  const taken = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done || !value) return null
      const now = wallClock()
      const at = takenAt(now, ticks(), value.timestamp / 1000)
      value.close()
      if (now >= from) return at
    }
  })().catch(() => null).finally(stop)
  return { begin: () => (from = wallClock()), taken, stop }
}
