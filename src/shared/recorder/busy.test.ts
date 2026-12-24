import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { busyFrom } from './busy'

/** a picture full of detail that stands still, recorded like the screen is: equal pictures are left out */
const record = (filter: string): string =>
  execFileSync(resolveFfmpegPath(), [
    '-loglevel', 'error', '-f', 'lavfi', '-i', `mandelbrot=s=640x360:r=30,trim=end_frame=1,loop=-1:1,setpts=N/30/TB,${filter}`, '-t', '7',
    '-vf', 'format=yuv420p,mpdecimate=hi=0:lo=0:frac=0:max=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '16', '-bf', '0',
    '-force_key_frames', 'expr:gte(t,n_forced*2)', '-fps_mode', 'vfr', '-f', 'framecrc', 'pipe:1'
  ], { encoding: 'utf8' })
/** FFmpeg's list of 30 pictures per second with these sizes; a complete one every two seconds */
const list = (sec: number, size: (n: number) => number): string =>
  ['#tb 0: 1/30', ...Array.from({ length: sec * 30 }, (_, n) => `0, ${n}, ${n}, 1, ${n % 60 === 0 ? 400_000 : size(n)}, 0x0${n % 60 === 0 ? '' : ', F=0x0'}`)].join('\n')

describe('busyFrom', () => {
  it('does not mind a blinking caret, complete pictures or an empty list', () => {
    expect(busyFrom(record("drawbox=x=100:y=100:w=1:h=8:c=white:t=fill:enable='lt(mod(t,1),0.5)'"), 640 * 360)).toEqual([])
    expect(busyFrom('', 640 * 360)).toEqual([])
  }, 60000)

  it('does not take the correction after each complete picture for movement', () => {
    expect(busyFrom(list(8, (n) => (n % 60 === 1 ? 110_000 : 30)), 1920 * 1080)).toEqual([])
    expect(busyFrom(list(8, (n) => (n >= 60 && n < 150 ? 4000 : 30)), 1920 * 1080)).toEqual([{ start: 2, end: 5 }])
  })

  it('finds the seconds in which the picture changes, whatever the cause', () => {
    const [busy, ...more] = busyFrom(record("scroll=vertical=0.01:enable='between(t,2,4.99)'"), 640 * 360)
    expect(more).toEqual([])
    expect(busy!.start).toBe(2)
    expect(busy!.end).toBeGreaterThanOrEqual(5) // and perhaps the moment after it, while the picture gets sharp again
    expect(busy!.end).toBeLessThanOrEqual(6)
  }, 60000)
})
