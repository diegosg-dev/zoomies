import { describe, expect, it } from 'vitest'
import { bufferPicture, createRasterizer } from './frameRenderer'
import type { SceneFrame } from './scene'
import { defaultRenderStyle } from './style'
import { looksSame } from './unchanged'

// the way without a graphics card; the other one needs a browser
const W = 320
const H = 180
const data = new Uint8Array(W * H * 4)
for (let i = 0; i < W * H; i++) data.set(i % W < W / 2 ? [40, 40, 40, 255] : [200, 200, 200, 255], i * 4)
const picture = bufferPicture({ width: W, height: H, data })
const whole = { x: 0, y: 0, w: W, h: H }

const frame = (more: Partial<SceneFrame> = {}): SceneFrame => ({
  out: { width: W, height: H }, screen: { width: W, height: H }, view: whole, uiScale: 1, t: 1, picture, cursor: null, caption: null, webcam: null,
  style: { ...defaultRenderStyle(), backdrop: 'solid', paddingPx: 0, cornerRadiusPx: 0, shadowAlpha: 0 }, ...more
})
const draw = createRasterizer(W, H)
const row = (f: SceneFrame, y = 90): number[] => {
  const px = draw(f)
  return Array.from({ length: W }, (_, x) => px[(y * W + x) * 4]!)
}

describe('motion blur', () => {
  it('turns an edge into a ramp as wide as the way, and leaves the rest alone', () => {
    const r = row(frame({ motion: { from: { ...whole, x: -10 }, to: { ...whole, x: 10 } } }))
    expect(r[140]).toBe(40)
    expect(r[180]).toBe(200)
    const ramp = r.filter((v) => v > 45 && v < 195).length
    expect(ramp).toBeGreaterThan(12)
    expect(ramp).toBeLessThan(24)
    for (let x = 145; x < 175; x++) expect(r[x + 1]).toBeGreaterThanOrEqual(r[x]!)
    expect(Math.abs(r[160]! - 120)).toBeLessThan(20)
  })

  it('changes nothing when nothing moves', () => {
    expect(row(frame({ motion: { from: whole, to: whole } }))).toEqual(row(frame()))
  })

  it('keeps a fast pointer visible, without holes', () => {
    const cursor = { x: 80, y: 80, visible: true, clicks: [] }
    const still = row(frame({ cursor }), 100)
    const fast = row(frame({ cursor, trail: { from: { x: 60, y: 80 }, to: { x: 100, y: 80 } } }), 100)
    const seen = (r: number[]): number => r.filter((v, x) => x < 150 && Math.abs(v - 40) > 12).length
    expect(seen(fast)).toBeGreaterThan(seen(still) + 10)
    // nowhere much lighter or darker than its neighbour, as separate copies would be
    for (let x = 85; x < 95; x++) expect(Math.abs(fast[x + 1]! - fast[x]!)).toBeLessThan(40)
  })

  it('counts as a different picture as soon as the blur does', () => {
    const a = frame()
    expect(looksSame(a, frame({ motion: { from: whole, to: whole } }))).toBe(true)
    expect(looksSame(a, frame({ motion: { from: whole, to: { ...whole, x: 1 } } }))).toBe(false)
    const glass = { x: 50, y: 50, zoom: 2, open: 1 }
    expect(looksSame(a, frame({ glass }))).toBe(false)
    expect(looksSame(frame({ glass }), frame({ glass }))).toBe(true)
    expect(looksSame(frame({ glass }), frame({ glass: { ...glass, x: 51 } }))).toBe(false)
  })
})

describe('the magnifying glass', () => {
  it('shows its spot larger and leaves the picture around it as it was', () => {
    const plain = row(frame())
    const r = row(frame({ glass: { x: 150, y: 90, zoom: 2, open: 1 } }))
    // the edge is 10 pixels beside the spot and so 20 beside the middle of the glass
    expect(plain[165]).toBe(200)
    expect(r[165]).toBeLessThan(60)
    expect(r[175]).toBeGreaterThan(180)
    expect(r.slice(0, 80)).toEqual(plain.slice(0, 80))
    expect(r.slice(230)).toEqual(plain.slice(230))
  })
})
