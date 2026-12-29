import { describe, expect, it } from 'vitest'
import { partOf } from './source'
import { CAPTURE_ENCODERS, captureMethods, FIRST_FRAME, livePictureArgs, screenRecordArgs, statedStartMs, type ScreenTarget } from './screenArgs'

const monitor: ScreenTarget = {
  platform: 'win32', fps: 60, area: { x: -1920, y: 0, w: 1920, h: 1080 }, hmonitor: '65537', singleMonitor: false
}

describe('livePictureArgs', () => {
  it('shrinks to a size that arrives in time, in the shape of the source', () => {
    expect(livePictureArgs(monitor)).toMatchObject({ width: 1280, height: 720 })
    const wide = livePictureArgs({ ...monitor, area: { x: 0, y: 0, w: 2560, h: 1080 } })!
    expect(wide.width / wide.height).toBeCloseTo(2560 / 1080, 1)
    expect(wide.width * wide.height).toBeLessThan(1280 * 720 * 1.01)
    expect(livePictureArgs({ ...monitor, area: { x: 0, y: 0, w: 401, h: 301 } })).toMatchObject({ width: 400, height: 300 })
  })

  it('does not limit Windows to 60, which would lose a third of the pictures', () => {
    expect(livePictureArgs(monitor)!.args.join(' ')).toContain('max_framerate=120')
  })

  it('films the chosen window, and says so when there is no such way', () => {
    expect(livePictureArgs({ ...monitor, hwnd: '42' })!.args.join(' ')).toContain('hwnd=42')
    expect(livePictureArgs({ platform: 'linux', fps: 30, area: monitor.area, display: ':1' })).toBeNull()
  })

  it('supports lighter preview limits for the start screen', () => {
    const light = livePictureArgs(monitor, { maxPixels: 960 * 540, maxFps: 30 })!
    expect(light).toMatchObject({ width: 960, height: 540 })
    expect(light.args.join(' ')).toContain('max_framerate=30')
  })
})

describe('captureMethods', () => {
  it('never records the mouse pointer', () => {
    const all = [
      ...captureMethods(monitor),
      ...captureMethods({ ...monitor, singleMonitor: true }),
      ...captureMethods({ ...monitor, hwnd: '123' }),
      ...captureMethods({ platform: 'linux', fps: 30, area: monitor.area, display: ':1' })
    ]
    for (const m of all) expect([...m.input, m.filter].join(' ')).toMatch(/draw_mouse[= ]0|capture_cursor=0/)
  })

  it('never waits for the next change before it hands over a picture', () => {
    const gfx = captureMethods(monitor).find((m) => m.name === 'gfxcapture')!
    expect(gfx.filter).not.toMatch(/,fps=/)
  })

  it('takes every picture of a screen faster than 60 Hz, unless it is very large', () => {
    expect(captureMethods(monitor)[0]!.filter).toContain('max_framerate=120')
    expect(captureMethods({ ...monitor, area: { x: 0, y: 0, w: 3840, h: 2160 } })[0]!.filter).toContain('max_framerate=60')
  })

  it('uses "the first monitor" only when there is just one', () => {
    expect(captureMethods(monitor).map((m) => m.name)).toEqual(['gfxcapture', 'gdigrab'])
    expect(captureMethods({ ...monitor, singleMonitor: true }).map((m) => m.name)).toEqual(['gfxcapture', 'ddagrab', 'gdigrab'])
  })

  it('never falls back to filming the desktop when a window was chosen', () => {
    const m = captureMethods({ ...monitor, hwnd: '4242' })
    expect(m).toHaveLength(1)
    expect(m[0]!.filter).toContain('hwnd=4242')
    expect(m[0]!.filter).not.toContain('hmonitor')
  })

  it('passes the position of a monitor left of the main one', () => {
    const gdi = captureMethods(monitor).find((m) => m.name === 'gdigrab')!
    expect(gdi.input.join(' ')).toContain('-offset_x -1920')
  })
})

describe('only a part of a monitor', () => {
  const part: ScreenTarget = { ...monitor, singleMonitor: true, within: monitor.area, area: { x: -1420, y: 200, w: 960, h: 540 } }

  it('is cut out where the whole monitor is delivered, and asked for where that is possible', () => {
    const [gfx, dda, gdi] = captureMethods(part)
    for (const m of [gfx!, dda!]) expect(m.filter).toContain('hwdownload,format=bgra,crop=960:540:500:200')
    expect(gdi!.input.join(' ')).toContain('-offset_x -1420 -offset_y 200 -video_size 960x540')
    expect(gdi!.filter).not.toContain('crop')
    expect(captureMethods({ platform: 'linux', fps: 30, area: part.area, within: monitor.area, display: ':1' })[0]!.input.join(' ')).toContain('-video_size 960x540')
  })

  it('is cut out of the shrunk monitor for live pictures', () => {
    const live = livePictureArgs(part, { maxPixels: 480 * 270 })!
    expect(live).toMatchObject({ width: 480, height: 270 })
    expect(live.args.join(' ')).toContain('width=960:height=540:resize_mode=scale_aspect,hwdownload,format=bgra,crop=480:270:250:100,scale=')
    expect(livePictureArgs(monitor)!.args.join(' ')).not.toContain('crop=')
  })

  it('has whole, even pixels inside of the monitor, and is never tiny', () => {
    const whole = { x: -1920, y: 10, w: 1920, h: 1080 }
    expect(partOf(whole, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).toEqual({ x: -1440, y: 550, w: 960, h: 270 })
    expect(partOf(whole, { x: 0.99, y: 0.99, w: 0.01, h: 0.01 })).toEqual({ x: -160, y: 930, w: 160, h: 160 })
    expect(partOf(whole, { x: 0, y: 0, w: 1, h: 1 })).toEqual(whole)
    for (let i = 0; i < 50; i++) {
      const p = partOf({ x: 0, y: 0, w: 1366, h: 768 }, { x: i / 51, y: i / 77, w: 1 - i / 51, h: 0.013 * i })
      expect([p.x % 2, p.y % 2, p.w % 2, p.h % 2]).toEqual([0, 0, 0, 0])
      expect(p.x + p.w <= 1366 && p.y + p.h <= 768 && p.x >= 0 && p.y >= 0).toBe(true)
    }
    expect(() => partOf(whole, { x: NaN, y: 0, w: 1, h: 1 })).toThrow()
  })
})

describe('screenRecordArgs', () => {
  it('writes a crash-safe file and announces the first frame', () => {
    const args = screenRecordArgs(captureMethods(monitor)[0]!, CAPTURE_ENCODERS[3]!, 60, 'out.nut').join(' ')
    expect(args).toContain('-f nut')
    expect(args).toContain('showinfo')
    expect(args).toContain('libx264')
    expect(FIRST_FRAME.test('[Parsed_showinfo_6 @ 0x55] n:   0 pts:      0 pts_time:0')).toBe(true)
    expect(FIRST_FRAME.test('[Parsed_showinfo_6 @ 0x55] n:  10 pts:     10 pts_time:1')).toBe(false)
  })
})

describe('statedStartMs', () => {
  it('reads the time of day a grabbing device puts on its first frame', () => {
    expect(statedStartMs('  Duration: N/A, start: 1766506319.250000, bitrate: 884736 kb/s')).toBe(1766506319250)
  })
  it('ignores captures that count from zero', () => {
    expect(statedStartMs('  Duration: N/A, start: 0.000000, bitrate: N/A')).toBeNull()
  })
})
