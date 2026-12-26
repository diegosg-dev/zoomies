import { describe, expect, it } from 'vitest'
import type { RecordedEvent } from '../recording/types'
import { movingByItself } from './alive'
import type { ScreenLayout } from './layout'

const box = { x: 800, y: 200, w: 400, h: 400 }
const layout = (alive: ScreenLayout['alive']): ScreenLayout => ({ version: 1, looks: [], alive, moved: [] })
const steps = (at: number[], where = box): ScreenLayout => layout(at.map((t) => ({ start: t, end: t + 0.2, box: where })))

describe('movingByItself', () => {
  it('takes an animation in steps for one, with the rests in between', () => {
    expect(movingByItself(steps([10, 13, 16, 19]), [])).toEqual([{ start: 10, end: 19.2 }])
    expect(movingByItself(steps([10, 13]), [])).toEqual([])
    expect(movingByItself(steps([10, 20, 30]), [])).toEqual([])
  })
  it('leaves out what the user did', () => {
    const clicks = [10, 13, 16].map((t): RecordedEvent => ({ t: t - 0.1, type: 'click', x: 1, y: 1, button: 'left' }))
    expect(movingByItself(steps([10, 13, 16]), clicks)).toEqual([])
    const hover = [10, 13, 16].map((t): RecordedEvent => ({ t: t - 0.1, type: 'move', x: 900, y: 300 }))
    expect(movingByItself(steps([10, 13, 16]), hover)).toEqual([])
  })
  it('keeps an answer that is being written', () => {
    expect(movingByItself(layout([{ start: 5, end: 9, box }]), [])).toEqual([{ start: 5, end: 9 }])
  })
})
