import { describe, expect, it } from 'vitest'
import type { CameraPath } from '../planner/zoomPlanner'
import type { ScreenSize } from '../recording/types'
import { cursorStateAt, defaultCursorOptions } from './cursor'
import { defaultRenderStyle, renderFrame, type FrameInput, type RenderOptions, type WebcamOverlay } from './frameRenderer'

const screen: ScreenSize = { width: 320, height: 180 }

const solidInput = (r: number, g: number, b: number, w = screen.width, h = screen.height): FrameInput => {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r
    data[i * 4 + 1] = g
    data[i * 4 + 2] = b
    data[i * 4 + 3] = 255
  }
  return { width: w, height: h, data }
}

const flatPath = (): CameraPath => ({
  version: 1,
  screen,
  durationSec: 6,
  keyframes: [
    { t: 0, cx: 160, cy: 90, zoom: 1 },
    { t: 6, cx: 160, cy: 90, zoom: 1 }
  ]
})

const opts = (): RenderOptions => ({
  screen,
  out: { width: screen.width, height: screen.height },
  style: { ...defaultRenderStyle(), backdrop: 'solid', paddingPx: 0, cornerRadiusPx: 0, shadowAlpha: 0 },
  spring: { amplitude: 0, decay: 1, freq: 1 }
})

const px = (out: { width: number; data: Uint8ClampedArray }, x: number, y: number): [number, number, number] => {
  const p = (y * out.width + x) * 4
  return [out.data[p]!, out.data[p + 1]!, out.data[p + 2]!]
}

const render = (webcam: WebcamOverlay | null) => {
  const out = { width: screen.width, height: screen.height, data: new Uint8ClampedArray(screen.width * screen.height * 4) }
  renderFrame(solidInput(128, 128, 128), flatPath(), 2, cursorStateAt([], 2, defaultCursorOptions()), opts(), out, null, webcam)
  return out
}

// bubble rect in content fractions: right-bottom area, 64x27 px at this size
const RECT = { x: 0.7, y: 0.7, w: 0.2, h: 0.15 }
const redWebcam = (): WebcamOverlay => ({ input: solidInput(255, 0, 0, 64, 48), rect: RECT })

describe('renderFrame webcam bubble', () => {
  it('draws nothing without an overlay', () => {
    const out = render(null)
    expect(px(out, 300, 170)).toEqual([128, 128, 128])
  })

  it('draws the webcam frame inside the bubble rect', () => {
    const out = render(redWebcam())
    // center of the bubble: bx = 0.7*320 = 224, by = 0.7*180 = 126, 64x27
    expect(px(out, 256, 139)).toEqual([255, 0, 0])
    // outside the bubble stays the gray screen
    expect(px(out, 100, 139)).toEqual([128, 128, 128])
    expect(px(out, 256, 60)).toEqual([128, 128, 128])
  })

  it('respects the rounded corners', () => {
    const out = render(redWebcam())
    // the very corner of the bubble bbox is outside the rounded rect
    expect(px(out, 225, 127)).toEqual([128, 128, 128])
    // but a pixel well inside is webcam red
    expect(px(out, 256, 139)).toEqual([255, 0, 0])
  })

  it('draws a light border ring around the bubble', () => {
    const out = render(redWebcam())
    const style = defaultRenderStyle()
    // top edge middle of the bubble, inside the 2px border ring:
    // gray blended toward the border color, not pure webcam red
    const edge = px(out, 256, 127)
    expect(edge[0]).toBeGreaterThan(128) // lightened toward white border
    expect(edge[1]).toBeGreaterThan(0) // not pure red (green channel lifted)
    expect(style.webcamBorderAlpha).toBeGreaterThan(0)
  })

  it('scales the bubble with the output resolution', () => {
    const big = { width: 640, height: 360, data: new Uint8ClampedArray(640 * 360 * 4) }
    const bigOpts: RenderOptions = { ...opts(), out: { width: 640, height: 360 } }
    renderFrame(solidInput(128, 128, 128), flatPath(), 2, cursorStateAt([], 2, defaultCursorOptions()), bigOpts, big, null, redWebcam())
    // same fraction rect at 2x: center of the bubble is at (512, 278)
    expect(px(big, 512, 278)).toEqual([255, 0, 0])
    expect(px(big, 200, 278)).toEqual([128, 128, 128])
  })
})
