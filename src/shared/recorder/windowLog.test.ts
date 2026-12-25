import { describe, expect, it } from 'vitest'
import { dropHiddenActions, eventsOnVideoClock } from './finalize'
import { defaultProjectFile } from '../recording/types'
import { WindowLog } from './windowLog'

// a screen to the right of another one, filmed at half its size
const where = { area: { x: 2000, y: 0, w: 2000, h: 1000 }, video: { width: 1000, height: 500 } }

describe('WindowLog', () => {
  it('writes places in pixels of the video, and only when they change', () => {
    const log = new WindowLog()
    const w = { hwnd: '4711', area: { x: 2200, y: 100, w: 800, h: 600 } }
    expect(log.see(5, w, where)).toEqual({ at: 5, type: 'window', id: 'w1', bounds: { x: 100, y: 50, w: 400, h: 300 } })
    expect(log.see(6, w, where)).toBeNull()
    expect(log.see(7, { ...w, control: { x: 2220, y: 120, w: 100, h: 20 } }, where)).toMatchObject({ id: 'w1', control: { x: 110, y: 60, w: 50, h: 10 } })
    expect(log.see(8, { ...w, hwnd: '9' }, where)).toMatchObject({ id: 'w2' })
    expect(log.see(9, w, where)).toMatchObject({ id: 'w1' })
  })
  it('keeps only what is in the picture', () => {
    const log = new WindowLog()
    expect(log.see(1, { hwnd: '1', area: { x: 100, y: 100, w: 500, h: 500 } }, where)).toBeNull()
    expect(log.see(1, null, where)).toBeNull()
    expect(log.see(1, { hwnd: '1', area: { x: 1800, y: -20, w: 400, h: 420 } }, where)).toMatchObject({ bounds: { x: 0, y: 0, w: 100, h: 200 } })
  })
})

describe('windows in a finished recording', () => {
  const bounds = { x: 0, y: 0, w: 10, h: 10 }
  it('are known from the start, and through a pause', () => {
    const events = eventsOnVideoClock([{ at: 100, type: 'window', id: 'w1', bounds }, { at: 500, type: 'window', id: 'w2', bounds }, { at: 3000, type: 'window', id: 'w3', bounds }], 1000, 10)
    expect(events).toEqual([{ t: 0, type: 'window', id: 'w2', bounds }, { t: 2, type: 'window', id: 'w3', bounds }])
    expect(dropHiddenActions(events, { ...defaultProjectFile(), cuts: [{ start: 1, end: 3 }] })).toHaveLength(2)
  })
})
