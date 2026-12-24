import { describe, expect, it } from 'vitest'
import { LiveFace, type FacePlace } from './face'

const screen = { width: 1920, height: 1080 }
const whole = { x: 0, y: 0, w: 1920, h: 1080 }
const make = (speed: 'normal' | 'instant' = 'normal'): LiveFace =>
  new LiveFace({ out: screen, screen, webcam: { width: 1920, height: 1080 }, paddingPx: 48, uiScale: 1, circle: false, speed })
const run = (f: LiveFace, from: number, to: number, view = whole, zoom = 1, pointer = { x: 960, y: 540 }): FacePlace => {
  let p!: FacePlace
  for (let i = Math.round(from * 60); i <= to * 60; i++) p = f.step(i / 60, view, zoom, pointer)
  return p
}

describe('LiveFace', () => {
  it('starts with the screen and the small camera at the bottom right', () => {
    const { layout, rect } = run(make(), 0, 1)
    expect(layout).toBeNull()
    expect(rect.x + rect.w).toBeCloseTo(0.97)
    expect(rect.y + rect.h).toBeCloseTo(0.97)
  })

  it('is halfway to another view at the moment it was asked for, and all of the way soon after', () => {
    const f = make()
    run(f, 0, 9)
    f.show('face', 10) // heard about a second before that moment is shown
    expect(run(f, 9, 9.5).layout).toBeNull()
    const half = run(f, 9.5, 10).layout!
    expect(half.covered).toBe(false)
    expect(half.small).toBeCloseTo(0.5, 1)
    expect(run(f, 10, 10.5).layout).toMatchObject({ covered: true })
    expect(run(f, 10.5, 600).layout).toMatchObject({ covered: true }) // and stays, however long
  })

  it('goes through all views and back without a jump, also when they follow each other quickly', () => {
    const f = make()
    for (const [view, t] of [['side', 2], ['face', 2.3], ['screen', 2.5], ['face', 6], ['side', 30], ['screen', 31]] as const) f.show(view, t)
    let before = f.step(0, whole, 1, { x: 0, y: 0 })
    let most = 0
    const place = (p: FacePlace): number[] => {
      const r = p.layout?.webcam ?? { x: 48 + p.rect.x * 1824, y: 27 + p.rect.y * 1026, w: p.rect.w * 1824, h: p.rect.h * 1026 }
      return [r.x + r.w / 2, r.y + r.h / 2, r.w, r.h]
    }
    for (let i = 1; i < 35 * 120; i++) {
      const now = f.step(i / 120, whole, 1, { x: 0, y: 0 })
      const [a, b] = [place(before), place(now)]
      most = Math.max(most, ...a.map((v, k) => Math.abs(v - b[k]!)))
      before = now
    }
    expect(before.layout).toBeNull()
    expect(most).toBeLessThan(60)
  })

  it('cuts from one view to the other when the camera speed is instant', () => {
    const f = make('instant')
    f.show('side', 3)
    expect(run(f, 0, 2.95).layout).toBeNull()
    expect(run(f, 3, 3.02).layout).toMatchObject({ still: true, covered: false })
  })

  it('makes room while zoomed in, and comes back', () => {
    const f = make()
    const home = run(f, 0, 1).rect
    const view = { x: 960, y: 540, w: 960, h: 540 }
    const away = run(f, 1, 4, view, 2, { x: 1800, y: 1000 }).rect // at work right where the camera was
    expect(away.x).toBeCloseTo(0.03)
    expect(away.y).toBeCloseTo(0.03)
    expect(away.w).toBeLessThan(home.w * 0.7)
    // the pointer moves about: still the same corner
    expect(run(f, 4, 7, view, 2, { x: 1000, y: 560 }).rect.x).toBeCloseTo(0.03)
    expect(run(f, 7, 10).rect.x).toBeCloseTo(home.x)
  })
})
