import { describe, expect, it } from 'vitest'
import { WORD_TALL, WORD_WIDE, track } from './art'
import { saleOf, shop } from './config'
import { INSANE, planTake, summary } from './demo'
import { THROW, deskAt, dogAt, exampleRecording } from './desktop'
import { cameraAt, visibleRect } from './engine/planner/zoomPlanner'
import { dwell, portalScale, shotAt, spring } from './zoom'

describe('selling', () => {
  const ready = { ...shop, price: '$10', checkoutUrl: 'https://pay.example/zoomies' }
  it('needs both a price and a payment page', () => {
    expect(saleOf({ ...ready, price: null }).open).toBe(false)
    expect(saleOf({ ...ready, price: ' ' }).open).toBe(false)
    expect(saleOf({ ...ready, checkoutUrl: null }).open).toBe(false)
    expect(saleOf(ready)).toEqual({ open: true, price: '$10', url: 'https://pay.example/zoomies' })
  })
  it('refuses a payment page that is not https', () => {
    for (const checkoutUrl of ['http://pay.example', 'javascript:alert(1)', 'soon']) expect(saleOf({ ...ready, checkoutUrl }).open).toBe(false)
  })
})

describe('the endless zoom', () => {
  const portals = [{ x: 120, y: -80, r: 50 }, { x: -200, y: 40, r: 25 }]
  const reach = 900
  it('hands over from one scene to the next without a jump', () => {
    const s = portalScale(portals[0]!, reach)
    const before = shotAt(1 - 1e-6, portals, reach)
    const after = shotAt(1, portals, reach)
    expect(before.scene).toBe(0)
    expect(after.scene).toBe(1)
    // the end of scene 0, expressed in units of scene 1
    expect((before.cx - 120) / s).toBeCloseTo(after.cx, 1)
    expect((before.cy + 80) / s).toBeCloseTo(after.cy, 1)
    expect(before.k * s).toBeCloseTo(after.k, 3)
  })
  it('only ever moves forward with the scroll, and rests on every scene', () => {
    let last = -1
    for (let p = 0; p <= 5; p += 0.01) {
      const v = dwell(p, 5)
      expect(v).toBeGreaterThanOrEqual(last)
      last = v
    }
    for (const i of [0, 1, 2, 3, 4, 5]) expect(dwell(i, 5)).toBe(i)
    expect(dwell(2.1, 5)).toBe(2)
    expect(dwell(1.9, 5)).toBe(2)
  })
  it('the spring settles exactly on its target, also with slow frames', () => {
    for (const dt of [1 / 144, 1 / 60, 0.05]) {
      let [x, v] = [0, 0]
      for (let t = 0; t < 4; t += dt) [x, v] = spring(x, v, 3, dt)
      expect([x, v]).toEqual([3, 0])
    }
  })
})

describe('the pretend PC', () => {
  const click = (t: number, x: number, y: number) => ({ t, type: 'click', x, y, button: 'left' }) as const
  it('throws a ball and the dog runs there', () => {
    const events = [click(1, THROW.x + 200, THROW.y + 60)]
    expect(deskAt(events, 0.9).throws).toHaveLength(0)
    const d = deskAt(events, 5)
    expect(dogAt(d, 1.8).run).toBeGreaterThan(0)
    expect(dogAt(d, 5)).toMatchObject({ x: d.throws[0]!.to, run: 0 })
  })
  it('switches, paints, barks and leaves paw prints', () => {
    const d = deskAt([click(1, 1100, 250), click(2, 985, 490), click(3, 420, 800), click(4, 1500, 300)], 9)
    expect(d.on).toEqual([false, true, false])
    expect(d.paint.filter(Boolean)).toHaveLength(1)
    expect(d.barks).toEqual([3])
    expect(d.paws).toHaveLength(1)
  })
})

describe('the replay', () => {
  it('the example zooms, stays on the screen and ends on the whole picture', () => {
    const take = exampleRecording()
    for (const strength of [1, INSANE]) {
      for (const speed of ['calm', 'normal', 'quick', 'instant'] as const) {
        const { path, zooms, peak } = planTake(take, speed, strength)
        expect(zooms).toBeGreaterThan(0)
        expect(peak).toBeGreaterThan(1.4 * strength)
        for (let t = 0; t <= take.durationSec; t += 0.05) {
          const r = visibleRect(cameraAt(path, t), path.screen)
          expect(r.x).toBeGreaterThan(-0.01)
          expect(r.y).toBeGreaterThan(-0.01)
          expect(r.x + r.w).toBeLessThan(1600.01)
          expect(r.y + r.h).toBeLessThan(900.01)
        }
        expect(cameraAt(path, take.durationSec).zoom).toBeCloseTo(1, 2)
      }
    }
  })
  it('says what happened', () => {
    const plan = planTake(exampleRecording(), 'normal')
    expect(summary({ ...plan, clicks: 1, zooms: 1 })).toBe('1 click, 1 zoom, 0 edits by you.')
    expect(summary(planTake({ events: [], durationSec: 3 }, 'normal'))).toMatch(/No clicks/)
  })
})

it('the dog’s lap closes without a kink', () => {
  for (const word of [WORD_WIDE, WORD_TALL]) {
    const lap = track(word.lap, true)
    for (let s = 0; s < lap.length; s += 5) {
      const [a, b] = [lap.at(s), lap.at(s + 5)]
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(6)
      expect(Math.abs(Math.atan2(Math.sin(b.a - a.a), Math.cos(b.a - a.a)))).toBeLessThan(0.35)
    }
  }
})
