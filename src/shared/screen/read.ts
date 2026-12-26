import { spawn } from 'node:child_process'
import type { RecordedEvent, ScreenSize } from '../recording/types'
import { LayoutReader, LOOK_WIDTH, LOOKS_PER_SEC, pageFinder, type ScreenLayout } from './layout'

/** Longer recordings are looked at only at their complete pictures, every two seconds, or stopping would take long. */
const LONG_SEC = 10 * 60
const COMPLETE_PER_SEC = 0.5

/** Goes through the video of the screen once, on this computer; takes about a fortieth of its length. */
export function readLayout(ffmpeg: string, video: string, screen: ScreenSize, durationSec: number, events: RecordedEvent[]): Promise<ScreenLayout> {
  const width = Math.min(LOOK_WIDTH, screen.width) & ~1
  const height = Math.round((screen.height * width) / screen.width) & ~1
  const size = width * height
  const long = durationSec > LONG_SEC
  const perSec = long ? COMPLETE_PER_SEC : LOOKS_PER_SEC
  const reader = new LayoutReader(screen, pageFinder(events, screen), perSec)
  const proc = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', ...(long ? ['-skip_frame', 'nokey'] : []), '-i', video,
    '-an', '-vf', `fps=${perSec}:round=up,scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-'
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  return new Promise((ok, fail) => {
    let said = ''
    let picture = Buffer.allocUnsafe(size)
    let filled = 0
    let before: Buffer | null = null
    proc.stderr.on('data', (d: Buffer) => (said = (said + String(d)).slice(-500)))
    proc.stdout.on('data', (d: Buffer) => {
      for (let at = 0; at < d.length; ) {
        const n = Math.min(size - filled, d.length - at)
        d.copy(picture, filled, at, at + n)
        filled += n
        at += n
        if (filled < size) continue
        const same = before?.equals(picture) === true
        reader.push({ width, height, data: picture }, same)
        if (!same) [before, picture] = [picture, Buffer.allocUnsafe(size)]
        filled = 0
      }
    })
    proc.on('error', fail)
    proc.on('close', (code) => (code === 0 ? ok(reader.done(durationSec)) : fail(new Error(said.trim() || `FFmpeg stopped with ${code}`))))
  })
}
