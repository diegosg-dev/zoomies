import { describe, expect, it } from 'vitest'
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
