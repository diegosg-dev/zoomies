import { spawn, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { livePictureArgs } from './screenArgs'

/** The colour at a place (even numbers) in an NV12 picture, HD colours. */
function colorAt(d: Buffer, width: number, height: number, x: number, y: number): number[] {
  const at = width * height + (y >> 1) * width + x
  const l = 1.164 * (d[y * width + x]! - 16)
  const [u, v] = [d[at]! - 128, d[at + 1]! - 128]
  return [l + 1.793 * v, l - 0.213 * u - 0.533 * v, l + 2.112 * u].map((c) => Math.min(255, Math.max(0, c)))
}

describe('live pictures', () => {
  // The app's own command, with a painted picture instead of the screen. A filter that
  // does not know NV12 makes FFmpeg hand over another layout without a word: right in
  // brightness, wrong in colour, and exactly as many bytes.
  it.each([['red', 255, 0, 0], ['lime', 0, 255, 0], ['blue', 0, 0, 255], ['yellow', 255, 255, 0], ['gray', 128, 128, 128]])('show %s as it is', (name, ...rgb) => {
    const { width, height, args } = livePictureArgs({ platform: 'win32', fps: 60, area: { x: 0, y: 0, w: 322, h: 182 }, hwnd: '1' })!
    const painted = args.map((a) => a.replace(/gfxcapture=.*?,hwdownload,/, `color=${name}:s=${width}x${height}:d=0.1,`))
    expect(painted).not.toEqual(args)
    const { stdout, stderr } = spawnSync(resolveFfmpegPath(), painted, { maxBuffer: 1 << 26 })
    expect(String(stderr)).toBe('')
    expect(stdout.length).toBe((width * height * 3) / 2)
    // all over the picture: in the very middle the wrong layout happens to be right
    for (const y of [0, 40, 90, 140, height - 2]) {
      for (const x of [0, 80, 160, 240, width - 2]) {
        colorAt(stdout, width, height, x, y).forEach((c, i) => expect(Math.abs(c - rgb[i]!), `${x},${y}`).toBeLessThan(4))
      }
    }
  })

  // Windows hands over a picture only when something changes. A window that stands still gives
  // one, and that one has to be shown at once, not when the next comes.
  it('show a picture without waiting for the next one', async () => {
    const { width, height, args } = livePictureArgs({ platform: 'win32', fps: 60, area: { x: 0, y: 0, w: 322, h: 182 }, hwnd: '1' })!
    // the second picture comes a minute after the first
    const painted = args.map((a) => a.replace(/gfxcapture=.*?,hwdownload,/, `color=red:s=${width}x${height}:r=1/60,realtime=limit=100,`))
    expect(painted).not.toEqual(args)
    const proc = spawn(resolveFfmpegPath(), painted, { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      const bytes = await new Promise<number>((done) => {
        let n = 0
        const late = setTimeout(() => done(n), 10000)
        proc.stdout.on('data', (d: Buffer) => {
          n += d.length
          if (n >= (width * height * 3) / 2) {
            clearTimeout(late)
            done(n)
          }
        })
      })
      expect(bytes).toBe((width * height * 3) / 2)
    } finally {
      proc.kill()
    }
  }, 20000)
})
