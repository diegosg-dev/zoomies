import { describe, expect, it } from 'vitest'
import type { RecordedEvent, ScreenSize } from '../recording/types'
import type { CameraPath } from '../planner/zoomPlanner'
import { cursorStateAt, defaultCursorOptions } from './cursor'
import {
  defaultRenderStyle,
  renderFrame,
  type FrameInput,
  type RenderOptions,
  type RenderStyle
} from './frameRenderer'

const makeInput = (w: number, h: number): FrameInput => {
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      data[p] = (x * 30) % 256
      data[p + 1] = (y * 40) % 256
      data[p + 2] = 7
      data[p + 3] = 255
    }
  }
  return { width: w, height: h, data }
}

const px = (out: { width: number; data: Uint8Array | Uint8ClampedArray }, x: number, y: number): [number, number, number] => {
  const p = (y * out.width + x) * 4
  return [out.data[p]!, out.data[p + 1]!, out.data[p + 2]!]
}

const flatPath = (screen: ScreenSize, zoom: number, durationSec = 6): CameraPath => ({
  version: 1,
  screen,
  durationSec,
  keyframes: [
    { t: 0, cx: screen.width / 2, cy: screen.height / 2, zoom: 1 },
    { t: 0.5, cx: screen.width / 2, cy: screen.height / 2, zoom },
    { t: durationSec, cx: screen.width / 2, cy: screen.height / 2, zoom }
  ]
})

const style = (over: Partial<RenderStyle>): RenderStyle => ({
  ...defaultRenderStyle(),
  backdrop: 'solid',
  paddingPx: 0,
  cornerRadiusPx: 0,
  shadowBlurPx: 0,
  shadowOffsetYPx: 0,
  shadowAlpha: 0,
  ...over
})

const renderOpts = (screen: ScreenSize, st: RenderStyle): RenderOptions => ({
  screen,
  out: { width: screen.width, height: screen.height },
  style: st
})

describe('renderFrame', () => {
  it('is the identity when zoom is 1 and there is no padding', () => {
    const screen = { width: 8, height: 6 }
    const input = makeInput(8, 6)
    const out = { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4) }
    const events: RecordedEvent[] = []
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt(events, 2, defaultCursorOptions()), renderOpts(screen, style({})), out)
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 8; x++) {
        expect(px(out, x, y)).toEqual(px({ width: 8, data: input.data }, x, y))
      }
    }
  })

  it('crops around the camera center when zoomed', () => {
    const screen = { width: 8, height: 6 }
    const input = makeInput(8, 6)
    const out = { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4) }
    // zoom 2 centered at (4,3): visible rect x=2..6, y=1.5..4.5
    renderFrame(input, flatPath(screen, 2), 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, style({})), out)
    // output pixel (ox,oy) has its middle at screen (2 + (ox+0.5)/2, 1.5 + (oy+0.5)/2);
    // the test picture is a ramp (30 per column, 40 per row), so the value there is exact
    for (const [ox, oy] of [[4, 3], [6, 3], [1, 2], [3, 4]] as const) {
      const [r, g] = px(out, ox, oy)
      expect(Math.abs(r - 30 * (2 + (ox + 0.5) / 2 - 0.5))).toBeLessThanOrEqual(2)
      expect(Math.abs(g - 40 * (1.5 + (oy + 0.5) / 2 - 0.5))).toBeLessThanOrEqual(2)
    }
  })

  it('fills the padding with the background color and rounds the corners', () => {
    const screen = { width: 10, height: 10 }
    const input = makeInput(10, 10)
    const out = { width: 10, height: 10, data: new Uint8ClampedArray(10 * 10 * 4) }
    const st = style({ background: { r: 50, g: 60, b: 70 }, paddingPx: 2, cornerRadiusPx: 2 })
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, st), out)
    expect(px(out, 0, 0)).toEqual([50, 60, 70]) // padding = background
    // rounded corner: the picture there is black, and at this tiny size the edge
    // pixel is a mix that must be mostly background
    expect(px(out, 2, 2)[1]).toBeGreaterThan(30)
    // content rect (2..8) shows the full 10px screen: the middle of out(5,5) is
    // screen (5.83, 5.83), and the picture is a ramp of 30 per column, 40 per row.
    // Shrinking averages neighbours, so allow half a picture pixel.
    expect(Math.abs(px(out, 5, 5)[0] - 30 * (5.833 - 0.5))).toBeLessThanOrEqual(15)
    expect(Math.abs(px(out, 5, 5)[1] - 40 * (5.833 - 0.5))).toBeLessThanOrEqual(20)
  })

  it('draws a shadow below the content area', () => {
    const screen = { width: 10, height: 10 }
    const input = makeInput(10, 10)
    const out = { width: 10, height: 10, data: new Uint8ClampedArray(10 * 10 * 4) }
    const st = style({
      background: { r: 50, g: 50, b: 50 },
      paddingPx: 2,
      shadowBlurPx: 2,
      shadowOffsetYPx: 2,
      shadowAlpha: 0.5
    })
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, st), out)
    const shadowPx = px(out, 5, 9)
    expect(shadowPx[0]).toBeLessThan(50) // darker than the background
  })

  it('draws the enlarged cursor at the mapped mouse position', () => {
    const screen = { width: 40, height: 40 }
    const input = makeInput(40, 40)
    const out = { width: 40, height: 40, data: new Uint8ClampedArray(40 * 40 * 4) }
    const st = style({ cursorScalePx: 12 })
    const cursor = cursorStateAt([{ t: 1, type: 'move', x: 20, y: 20 }], 2, defaultCursorOptions())
    renderFrame(input, flatPath(screen, 1), 2, cursor, renderOpts(screen, st), out)
    let white = 0
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        const [r, g, b] = px(out, x, y)
        if (r === 255 && g === 255 && b === 255) white++
      }
    }
    expect(white).toBeGreaterThan(4) // the arrow body is white
  })

  it('draws a soft radial glow at a recent click that fades with distance', () => {
    const screen = { width: 40, height: 40 }
    const input = makeInput(40, 40)
    const out = { width: 40, height: 40, data: new Uint8ClampedArray(40 * 40 * 4) }
    const st = style({ clickColor: { r: 0, g: 255, b: 0 }, clickEffectSec: 0.45 })
    const events: RecordedEvent[] = [{ t: 1, type: 'click', x: 20, y: 20, button: 'left' }]
    renderFrame(input, flatPath(screen, 1), 1.1, cursorStateAt(events, 1.1, defaultCursorOptions()), renderOpts(screen, st), out)
    const plain = { width: 40, data: input.data }
    const centerGain = px(out, 20, 20)[1]! - px(plain, 20, 20)[1]!
    const edgeGain = px(out, 34, 20)[1]! - px(plain, 34, 20)[1]!
    expect(centerGain).toBeGreaterThan(30) // strong at the click point
    expect(edgeGain).toBeGreaterThan(0) // still visible further out
    expect(centerGain).toBeGreaterThan(edgeGain) // and falls off with distance
  })

  it('maps a portrait view rect when viewAspect is set (vertical Shorts)', () => {
    const screen = { width: 40, height: 40 }
    // red channel encodes x position (x * 4) so the mapping is readable
    const data = new Uint8Array(40 * 40 * 4)
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        const p = (y * 40 + x) * 4
        data[p] = x * 4
        data[p + 1] = 0
        data[p + 2] = 0
        data[p + 3] = 255
      }
    }
    const input: FrameInput = { width: 40, height: 40, data }
    const out = { width: 20, height: 36, data: new Uint8ClampedArray(20 * 36 * 4) }
    const opts: RenderOptions = {
      screen,
      out: { width: 20, height: 36 },
      style: style({}),
      viewAspect: 9 / 16
    }
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt([], 2, defaultCursorOptions()), opts, out)
    // portrait vis at zoom 1: h=40, w=22.5, x=8.75 -> left output edge shows input x≈8.75 (red≈35), not x=0
    const left = px(out, 0, 18)[0]!
    expect(left).toBeGreaterThan(20)
    expect(left).toBeLessThan(60)
    const right = px(out, 19, 18)[0]!
    expect(right).toBeGreaterThan(100) // right edge shows input x≈30 (red≈120)
  })

  it('uses a blurred, darkened copy of the frame as the backdrop', () => {
    const screen = { width: 128, height: 128 }
    // left half black, right half white
    const data = new Uint8Array(128 * 128 * 4)
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const p = (y * 128 + x) * 4
        const v = x < 64 ? 0 : 255
        data[p] = v
        data[p + 1] = v
        data[p + 2] = v
        data[p + 3] = 255
      }
    }
    const input: FrameInput = { width: 128, height: 128, data }
    const out = { width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4) }
    const st = style({
      backdrop: 'blur',
      backdropDarken: 0.5,
      paddingPx: 8,
      background: { r: 200, g: 0, b: 0 } // would be obvious if a flat fill were used
    })
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, st), out)
    const leftPad = px(out, 4, 64)
    const rightPad = px(out, 123, 64)
    expect(leftPad[1]).toBeLessThan(40) // dark side stays dark
    expect(leftPad[0]).toBeLessThan(60) // not the flat red background
    expect(rightPad[1]).toBeGreaterThan(90) // bright side glows through (green proves blur, flat red has none)
    expect(rightPad[1]).toBeLessThan(170) // but darkened, never full brightness
  })

  it('maps a downscaled input frame correctly (live preview path)', () => {
    // 64x36 screen in four solid quadrants; camera zoomed 2x at (24,13) shows
    // vis = [8,4,32,18], straddling all four quadrants.
    const screen = { width: 64, height: 36 }
    const quadrant = (x: number, y: number): [number, number, number] =>
      x < 32 ? (y < 18 ? [255, 0, 0] : [0, 0, 255]) : y < 18 ? [0, 255, 0] : [255, 255, 0]
    const full = new Uint8Array(64 * 36 * 4)
    for (let y = 0; y < 36; y++) {
      for (let x = 0; x < 64; x++) {
        const [r, g, b] = quadrant(x, y)
        const p = (y * 64 + x) * 4
        full[p] = r
        full[p + 1] = g
        full[p + 2] = b
        full[p + 3] = 255
      }
    }
    // half-resolution copy: pixel (hx,hy) = full pixel (2hx,2hy); exact inside quadrants
    const half = new Uint8Array(32 * 18 * 4)
    for (let y = 0; y < 18; y++) {
      for (let x = 0; x < 32; x++) {
        const sp = (y * 2 * 64 + x * 2) * 4
        const p = (y * 32 + x) * 4
        half[p] = full[sp]!
        half[p + 1] = full[sp + 1]!
        half[p + 2] = full[sp + 2]!
        half[p + 3] = 255
      }
    }
    const path: CameraPath = {
      version: 1,
      screen,
      durationSec: 6,
      keyframes: [
        { t: 0, cx: 32, cy: 18, zoom: 1 },
        { t: 0.5, cx: 24, cy: 13, zoom: 2 },
        { t: 6, cx: 24, cy: 13, zoom: 2 }
      ]
    }
    const render = (input: FrameInput) => {
      const out = { width: 64, height: 36, data: new Uint8ClampedArray(64 * 36 * 4) }
      renderFrame(input, path, 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, style({})), out)
      return out
    }
    const fullOut = render({ width: 64, height: 36, data: full })
    const halfOut = render({ width: 32, height: 18, data: half })
    // output (ox,oy) shows screen (8 + ox/2, 4 + oy/2); vis covers screen
    // x 8..40, y 4..22, so all four quadrants are partially visible.
    // Sample deep inside each visible quadrant part.
    const samples: Array<[number, number, [number, number, number]]> = [
      [16, 10, [255, 0, 0]], // screen (16,9) top-left
      [56, 10, [0, 255, 0]], // screen (36,9) top-right
      [16, 34, [0, 0, 255]], // screen (16,21) bottom-left
      [56, 34, [255, 255, 0]] // screen (36,21) bottom-right
    ]
    for (const [ox, oy, expected] of samples) {
      expect(px(fullOut, ox, oy)).toEqual(expected)
      expect(px(halfOut, ox, oy)).toEqual(expected) // downscaled input maps identically
    }
  })
})

describe('what the viewer sees around the video', () => {
  const flat = (w: number, h: number, v: number): FrameInput => {
    const data = new Uint8Array(w * h * 4).fill(v)
    for (let i = 3; i < data.length; i += 4) data[i] = 255
    return { width: w, height: h, data }
  }
  const draw = (screen: ScreenSize, st: RenderStyle, input: FrameInput) => {
    const out = { ...screen, data: new Uint8ClampedArray(screen.width * screen.height * 4) }
    renderFrame(input, flatPath(screen, 1), 2, cursorStateAt([], 2, defaultCursorOptions()), renderOpts(screen, st), out)
    return out
  }

  it('has a shadow on every side of the video, strongest below it', () => {
    const screen = { width: 320, height: 180 }
    const st = style({
      background: { r: 200, g: 200, b: 200 },
      paddingPx: 30,
      shadowAlpha: 0.6,
      shadowBlurPx: 8,
      shadowOffsetYPx: 6
    })
    const out = draw(screen, st, flat(320, 180, 255))
    // content: 120 high, 213 wide, so x 53..267 and y 30..150
    const left = px(out, 50, 90)[0]
    const right = px(out, 269, 90)[0]
    const above = px(out, 160, 27)[0]
    const below = px(out, 160, 153)[0]
    for (const v of [left, right, above, below]) expect(v).toBeLessThan(195)
    expect(below).toBeLessThan(above)
    expect(px(out, 4, 4)[0]).toBe(200) // and fades out before the edge of the canvas
  })

  it('rounds corners with smooth edges instead of a staircase', () => {
    const screen = { width: 160, height: 160 }
    const st = style({ background: { r: 0, g: 0, b: 0 }, paddingPx: 20, cornerRadiusPx: 30 })
    const out = draw(screen, st, flat(160, 160, 255))
    let partial = 0
    for (let y = 20; y < 50; y++) {
      for (let x = 20; x < 50; x++) {
        const v = px(out, x, y)[0]
        if (v > 20 && v < 235) partial++
      }
    }
    expect(partial).toBeGreaterThan(20)
    expect(px(out, 21, 21)).toEqual([0, 0, 0])
    expect(px(out, 80, 80)).toEqual([255, 255, 255])
  })

  it('never stretches the picture: a circle stays a circle with padding on', () => {
    const screen = { width: 320, height: 180 }
    const input = flat(320, 180, 0)
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 320; x++) {
        if (Math.hypot(x + 0.5 - 160, y + 0.5 - 90) < 60) input.data.fill(255, (y * 320 + x) * 4, (y * 320 + x) * 4 + 4)
      }
    }
    const out = draw(screen, style({ paddingPx: 24 }), input)
    let w = 0
    let h = 0
    for (let x = 0; x < 320; x++) if (px(out, x, 90)[0] > 127) w++
    for (let y = 0; y < 180; y++) if (px(out, 160, y)[0] > 127) h++
    expect(w).toBeGreaterThan(60)
    expect(Math.abs(w - h)).toBeLessThanOrEqual(1)
  })
})
