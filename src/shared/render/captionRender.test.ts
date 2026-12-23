import { describe, expect, it } from 'vitest'
import type { CaptionOverlay } from '../captions/captions'
import { wrapCaptionWords } from '../captions/captions'
import type { CaptionWord } from '../recording/types'
import type { CameraPath } from '../planner/zoomPlanner'
import { cursorStateAt, defaultCursorOptions } from './cursor'
import { defaultRenderStyle, renderFrame, type FrameInput, type RenderOptions } from './frameRenderer'

const w = (text: string, startSec: number, endSec: number): CaptionWord => ({ text, startSec, endSec })

const screen = { width: 320, height: 180 }

/** flat mid-gray input so caption pixels are easy to reason about */
const grayInput = (): FrameInput => {
  const data = new Uint8Array(screen.width * screen.height * 4)
  for (let i = 0; i < screen.width * screen.height; i++) {
    data[i * 4] = 128
    data[i * 4 + 1] = 128
    data[i * 4 + 2] = 128
    data[i * 4 + 3] = 255
  }
  return { width: screen.width, height: screen.height, data }
}

const flatPath = (): CameraPath => ({
  version: 1,
  screen,
  durationSec: 6,
  keyframes: [
    { t: 0, cx: screen.width / 2, cy: screen.height / 2, zoom: 1 },
    { t: 6, cx: screen.width / 2, cy: screen.height / 2, zoom: 1 }
  ]
})

const opts = (): RenderOptions => ({
  screen,
  out: { width: screen.width, height: screen.height },
  style: { ...defaultRenderStyle(), backdrop: 'solid', paddingPx: 0, cornerRadiusPx: 0, shadowAlpha: 0 },
  spring: { amplitude: 0, decay: 1, freq: 1 }
})

const render = (caption: CaptionOverlay | null) => {
  const out = { width: screen.width, height: screen.height, data: new Uint8ClampedArray(screen.width * screen.height * 4) }
  renderFrame(grayInput(), flatPath(), 2, cursorStateAt([], 2, defaultCursorOptions()), opts(), out, caption)
  return out
}

const countColor = (out: { width: number; height: number; data: Uint8ClampedArray }, c: { r: number; g: number; b: number }): number => {
  let n = 0
  for (let i = 0; i < out.width * out.height; i++) {
    if (out.data[i * 4] === c.r && out.data[i * 4 + 1] === c.g && out.data[i * 4 + 2] === c.b) n++
  }
  return n
}

const overlay = (activeWord: { line: number; word: number } | null): CaptionOverlay => ({
  lines: wrapCaptionWords([w('hello', 1, 1.3), w('world', 1.4, 1.8)]),
  activeWord
})

describe('renderFrame captions', () => {
  it('draws nothing when the overlay is null or has no lines', () => {
    const plain = render(null)
    const empty = render({ lines: [], activeWord: null })
    expect(Buffer.compare(Buffer.from(plain.data), Buffer.from(empty.data))).toBe(0)
    // and the plain frame is the untouched gray input (identity at zoom 1)
    expect(plain.data[0]).toBe(128)
  })

  it('darkens a pill area behind the text', () => {
    const out = render(overlay(null))
    // inside the caption pill (bottom-center), below the glyph rows: the gray
    // input is darkened toward the pill background color
    const cx = Math.floor(screen.width / 2)
    const cy = 132
    const p = (cy * screen.width + cx) * 4
    expect(out.data[p]!).toBeLessThan(128)
    expect(out.data[p]!).toBeGreaterThan(0)
  })

  it('draws caption text pixels in the caption color', () => {
    const out = render(overlay(null))
    const style = defaultRenderStyle()
    expect(countColor(out, style.captionColor)).toBeGreaterThan(0)
  })

  it('highlights only the active word with the highlight color', () => {
    const withActive = render(overlay({ line: 0, word: 1 }))
    const without = render(overlay(null))
    const style = defaultRenderStyle()
    expect(countColor(withActive, style.captionHighlightColor)).toBeGreaterThan(0)
    expect(countColor(without, style.captionHighlightColor)).toBe(0)
    // the highlight replaces some normal-color pixels, it does not add a second text
    expect(countColor(withActive, style.captionColor)).toBeLessThan(countColor(without, style.captionColor))
  })

  it('scales the caption with the output resolution', () => {
    // same overlay at 2x output: strictly more caption-colored pixels
    const small = render(overlay(null))
    const big = { width: screen.width * 2, height: screen.height * 2, data: new Uint8ClampedArray(screen.width * 2 * screen.height * 2 * 4) }
    const bigOpts: RenderOptions = { ...opts(), out: { width: big.width, height: big.height } }
    renderFrame(grayInput(), flatPath(), 2, cursorStateAt([], 2, defaultCursorOptions()), bigOpts, big, overlay(null))
    const style = defaultRenderStyle()
    expect(countColor(big, style.captionColor)).toBeGreaterThan(countColor(small, style.captionColor) * 3)
  })
})
