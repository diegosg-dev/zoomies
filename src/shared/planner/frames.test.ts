import { describe, expect, it } from 'vitest'
import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'
import { portraitRect, followVertically } from './verticalPlanner'
import { buildCameraPath, cameraAt, defaultPlannerOptions, visibleRect } from './zoomPlanner'

const screen: ScreenSize = { width: 1920, height: 1080 }
const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
const move = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'move', x, y })
const window = (t: number, bounds: Rect, control?: Rect): RecordedEvent => ({ t, type: 'window', id: 'w1', bounds, ...(control ? { control } : {}) })
const path = (events: RecordedEvent[]) => buildCameraPath(events, defaultPlannerOptions(screen, 20))
const seen = (events: RecordedEvent[], t: number): Rect => visibleRect(cameraAt(path(events), t), screen)
const whole = (view: Rect, r: Rect): boolean =>
  view.x <= r.x + 0.5 && view.y <= r.y + 0.5 && view.x + view.w >= r.x + r.w - 0.5 && view.y + view.h >= r.y + r.h - 0.5

const dialog: Rect = { x: 700, y: 300, w: 860, h: 480 }

describe('zooms and the window that was clicked', () => {
  it('show all of a dialog instead of cutting through it', () => {
    const corner = click(6, 730, 330)
    expect(whole(seen([corner], 6), dialog)).toBe(false)
    expect(whole(seen([window(6, dialog), corner], 6), dialog)).toBe(true)
  })

  it('go less close for a larger one, but still zoom', () => {
    const large: Rect = { x: 300, y: 200, w: 1150, h: 600 }
    const events = [window(6, large), click(6, 340, 230)]
    expect(whole(seen(events, 6), large)).toBe(true)
    expect(cameraAt(path(events), 6).zoom).toBeGreaterThan(1.5)
  })

  it('stand still while the pointer works in it, right into its corners', () => {
    const events = [window(6, dialog), click(6, 730, 330), move(7, 1500, 740), move(8, 1540, 760), click(8.2, 1540, 760), move(9, 710, 760)]
    const p = path(events)
    const at = cameraAt(p, 6.2)
    for (let t = 6.2; t < 9; t += 0.1) expect(cameraAt(p, t).cx).toBeCloseTo(at.cx, 3)
    expect(whole(seen(events, 8.2), dialog)).toBe(true)
  })

  it('show all of the next window the pointer goes to', () => {
    const next: Rect = { x: 100, y: 620, w: 800, h: 420 }
    const events = [window(6, dialog), click(6, 1100, 500), move(7.4, 130, 1000), window(8, next), click(8, 130, 1000)]
    expect(whole(seen(events, 8.5), next)).toBe(true)
  })

  it('show the field when the window is too large, and the click when nothing is known of either', () => {
    const app: Rect = { x: 0, y: 0, w: 1920, h: 1040 }
    const field: Rect = { x: 400, y: 500, w: 900, h: 40 }
    expect(whole(seen([window(6, app, field), click(6, 420, 520)], 6), field)).toBe(true)
    expect(path([window(6, app), click(6, 420, 520)])).toEqual(path([click(6, 420, 520)]))
    // a window known from before, but the click is somewhere else
    expect(path([window(2, dialog), click(6, 200, 900)])).toEqual(path([click(6, 200, 900)]))
  })

  it('show a small dialog whole in a vertical video too', () => {
    const small: Rect = { x: 900, y: 400, w: 400, h: 260 }
    const vertical = (events: RecordedEvent[]): Rect => {
      const c = cameraAt(followVertically(path(events), events), 6.3)
      return portraitRect(c.cx, c.cy, c.zoom, screen)
    }
    const events = [move(1, 200, 500), move(5.5, 910, 420), click(6, 910, 420)]
    expect(whole(vertical(events), small)).toBe(false)
    expect(whole(vertical([...events.slice(0, 2), window(6, small), events[2]!]), small)).toBe(true)
  })
})
