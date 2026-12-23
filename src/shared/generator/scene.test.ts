import { describe, expect, it } from 'vitest'
import { validateEvents } from '../recording/events'
import { scriptScene } from './scene'

const spec = { screen: { width: 1920, height: 1080 }, durationSec: 12, seed: 5 }

describe('scriptScene', () => {
  it('is deterministic for a given seed', () => {
    expect(scriptScene(spec)).toEqual(scriptScene(spec))
    expect(scriptScene({ ...spec, seed: 6 })).not.toEqual(scriptScene(spec))
  })

  it('produces valid events with clicks, a scroll, typing markers and window bounds', () => {
    const { events, windows } = scriptScene(spec)
    expect(validateEvents(events, spec.durationSec)).toEqual([])
    expect(events.filter((e) => e.type === 'click').length).toBeGreaterThanOrEqual(3)
    expect(events.some((e) => e.type === 'scroll')).toBe(true)
    expect(events.some((e) => e.type === 'typing')).toBe(true)
    expect(events.some((e) => e.type === 'window')).toBe(true)
    expect(windows.length).toBeGreaterThanOrEqual(2)
  })
})
