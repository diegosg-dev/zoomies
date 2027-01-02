import { describe, expect, it } from 'vitest'
import { nv12ToRgbaBt709 } from './livePicture'

function makeNv12(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const y = Math.min(235, Math.max(16, Math.round(16 + (0.2126 * r + 0.7152 * g + 0.0722 * b) * (219 / 255))))
  const u = Math.min(240, Math.max(16, Math.round(128 + (-0.114572 * r - 0.385428 * g + 0.5 * b) * (224 / 255))))
  const v = Math.min(240, Math.max(16, Math.round(128 + (0.5 * r - 0.454153 * g - 0.045847 * b) * (224 / 255))))
  const buf = new Uint8Array((width * height * 3) / 2)
  buf.fill(y, 0, width * height)
  for (let i = width * height; i < buf.length; i += 2) {
    buf[i] = u
    buf[i + 1] = v
  }
  return buf
}

describe('nv12ToRgbaBt709', () => {
  it.each([
    ['red', 255, 0, 0],
    ['lime', 0, 255, 0],
    ['blue', 0, 0, 255],
    ['yellow', 255, 255, 0],
    ['gray', 128, 128, 128]
  ])('converts %s accurately', (_name, r, g, b) => {
    const w = 16
    const h = 8
    const nv12 = makeNv12(w, h, r, g, b)
    const out = new Uint8ClampedArray(w * h * 4)
    nv12ToRgbaBt709(nv12, w, h, out)
    for (const px of [0, (h / 2) * w + 4, w * h - 1]) {
      expect(Math.abs(out[px * 4]! - r)).toBeLessThanOrEqual(3)
      expect(Math.abs(out[px * 4 + 1]! - g)).toBeLessThanOrEqual(3)
      expect(Math.abs(out[px * 4 + 2]! - b)).toBeLessThanOrEqual(3)
      expect(out[px * 4 + 3]).toBe(255)
    }
  })
})
