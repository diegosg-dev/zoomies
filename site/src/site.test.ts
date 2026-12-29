import { describe, expect, it } from 'vitest'
import page from '../index.html?raw'
import { WORD_TALL, WORD_WIDE, track } from './art'
import {
  REPEATS, REQUESTS, SENTENCES, SILENCES, TAKE, UNTOUCHED, ZOOMS, bringBack, cutsOf, lengthOf, pathOf, shownFrom, toggleZoom, type Edits
} from './changes'
import { saleOf, shop } from './config'
import { INSANE, planTake, summary } from './demo'
import { installerFrom, isWindows } from './download'
import { THROW, deskAt, dogAt, exampleRecording, windowAt } from './desktop'
import { cameraAt, visibleRect } from './engine/planner/zoomPlanner'
import { CUES } from './live'
import { Live, type OnAir } from './onair'
import { isLikelyEmail } from './waitlistClient'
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

describe('the download', () => {
  it('is not in the page itself, which says launching soon until there is one', () => {
    expect(page).toContain('Launching soon')
    expect(page).not.toMatch(/href="[^"]*download/)
    for (const [tag] of page.matchAll(/<[^>]*data-out[^>]*>/g)) expect(tag).toContain(' hidden')
  })
  const yml = 'version: 0.21.0\nfiles:\n  - url: Zoomies-Setup-0.21.0.exe\n    sha512: abc==\n    size: 155944334\npath: Zoomies-Setup-0.21.0.exe\n'
  it('is described by latest.yml', () => {
    expect(installerFrom(yml)).toEqual({ version: '0.21.0', href: './download/Zoomies-Setup-0.21.0.exe', size: '149 MB' })
    expect(installerFrom(yml.replaceAll('\n', '\r\n'))?.version).toBe('0.21.0')
  })
  it('is not offered for anything else a server may answer', () => {
    for (const bad of ['', '<!doctype html>', 'version: 0.21.0\npath: https://evil.example/x.exe', yml.replace('path: Zoomies-Setup-0.21.0', 'path: Zoomies-Setup-0.20.0')]) expect(installerFrom(bad)).toBeNull()
  })
})

it('knows where the installer is of use', () => {
  expect(isWindows('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0')).toBe(true)
  for (const other of ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'Mozilla/5.0 (Linux; Android 15)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)']) expect(isWindows(other)).toBe(false)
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

describe('changing the video', () => {
  const [coffee, closer, upright] = REQUESTS
  const said = (e: Edits): string => SENTENCES.flat().filter((w) => !cutsOf(e).some((c) => c.start < w.end && c.end > w.start)).map((w) => w.text).join(' ')
  it('cuts pauses and the slip by itself, and nothing the mouse shows', () => {
    expect(SILENCES.length).toBeGreaterThan(1)
    expect(REPEATS).toHaveLength(1)
    expect(said(UNTOUCHED)).toBe('This button throws the ball. Good dog. Yes please, two sugars. And this one makes him longer. Much longer.')
    for (const e of TAKE.events) expect(e.t > 0 && shownFrom(UNTOUCHED, e.t) !== e.t).toBe(false)
  })
  it('takes the coffee out, and nothing else', () => {
    expect(said(coffee!.apply(UNTOUCHED))).toBe('This button throws the ball. Good dog. And this one makes him longer. Much longer.')
    expect(lengthOf(coffee!.apply(UNTOUCHED))).toBeLessThan(lengthOf(UNTOUCHED))
  })
  it('makes only the asked zoom stronger', () => {
    const [a, b] = [pathOf(UNTOUCHED), pathOf(closer!.apply(UNTOUCHED))]
    const [first, last] = [ZOOMS[0]!, ZOOMS.at(-1)!]
    expect(ZOOMS.length).toBeGreaterThan(1)
    expect(cameraAt(b, last.actionT0 + 0.4).zoom).toBeGreaterThan(cameraAt(a, last.actionT0 + 0.4).zoom * 1.25)
    expect(cameraAt(b, first.actionT0).zoom).toBeCloseTo(cameraAt(a, first.actionT0).zoom, 2)
    // and all three switches are in the picture, as the page says
    const r = visibleRect(cameraAt(b, last.actionT0 + 0.4), b.screen)
    expect([r.x < 820, r.y < 158, r.x + r.w > 1210, r.y + r.h > 338]).toEqual([true, true, true, true])
  })
  it('shows in its edits exactly what it does', () => {
    const args = (r: typeof coffee): unknown => r!.after.find((s) => s.tool === 'edit')!.args
    expect(args(coffee)).toEqual({ cut: coffee!.apply(UNTOUCHED).cuts })
    const done = closer!.apply(UNTOUCHED)
    expect(args(closer)).toEqual({ change_zooms: Object.entries(done.scale).map(([i, scale]) => ({ id: `auto-${i}`, scale })) })
    expect(args(upright)).toEqual({ look: { aspect: '9:16' } })
  })
  it('brings a cut back whole, and switches zooms off and on', () => {
    const e = coffee!.apply(UNTOUCHED)
    const slip = cutsOf(e).find((c) => c.why === 'said twice')!
    const back = bringBack(e, slip)
    expect(said(back)).toMatch(/^This button throws the… No, wait. This button throws the ball/)
    expect(cutsOf(back)).toHaveLength(cutsOf(e).length - 1)
    expect(shownFrom(back, 1)).toBe(1)
    expect(said(bringBack(e, cutsOf(e).find((c) => c.why === 'your wish')!))).toContain('two sugars')
    const off = toggleZoom(UNTOUCHED, 0)
    expect(cameraAt(pathOf(off), ZOOMS[0]!.actionT0).zoom).toBeCloseTo(1, 1)
    expect(toggleZoom(off, 0)).toEqual(UNTOUCHED)
  })
})

describe('live', () => {
  const run = (l: Live, sec: number): OnAir => {
    let p = l.step(0)
    for (let i = 0; i < sec * 60; i++) p = l.step(1 / 60)
    return p
  }
  it('is zoomed in when the click is seen, a second after it happened', () => {
    const l = new Live()
    run(l, 2)
    l.down({ x: 330, y: 410 })
    l.up({ x: 330, y: 410 })
    expect(run(l, 0.2).zoom).toBeCloseTo(1, 1)
    expect(run(l, 0.8).zoom).toBeGreaterThan(1.6)
    expect(run(l, 9).zoom).toBeCloseTo(1, 1)
  })
  it('shows all of the window that was clicked', () => {
    const l = new Live()
    run(l, 2)
    l.down({ x: 1420, y: 640 })
    l.up({ x: 1420, y: 640 })
    const { view } = run(l, 3)
    const w = windowAt({ x: 1420, y: 640 })!
    expect([view.x <= w.x, view.y <= w.y, view.x + view.w >= w.x + w.w, view.y + view.h >= w.y + w.h]).toEqual([true, true, true, true])
  })
  it('shows the area that was drawn until it is let go', () => {
    const l = new Live()
    run(l, 2)
    l.steer({ kind: 'area', zoom: { x: 0.75, y: 0.6, still: true, zoom: 2.5 } })
    const p = run(l, 8)
    expect(p.zoom).toBeCloseTo(2.5, 1)
    expect(p.view.x + p.view.w / 2).toBeCloseTo(1200, -1)
    l.whole()
    expect(run(l, 4).zoom).toBeCloseTo(1, 1)
  })
  it('changes between screen, both and face', () => {
    const l = new Live()
    expect(run(l, 2).face.layout).toBeNull()
    l.show('side')
    expect(run(l, 3).face.layout).toMatchObject({ covered: false, still: true })
    l.show('face')
    expect(run(l, 3).face.layout).toMatchObject({ covered: true })
    l.show('screen')
    expect(run(l, 3).face.layout).toBeNull()
  })
  it('the example goes in order', () => {
    for (let i = 1; i < CUES.length; i++) expect(CUES[i]!.t).toBeGreaterThanOrEqual(CUES[i - 1]!.t)
  })
})

describe('waitlist client validation', () => {
  it('checks email format cleanly', () => {
    expect(isLikelyEmail('Diego@Example.com')).toBe(true)
    expect(isLikelyEmail('bad-email')).toBe(false)
    expect(isLikelyEmail('a@b..c')).toBe(false)
  })
})
