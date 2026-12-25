import { describe, expect, it } from 'vitest'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { changeCamera, resetCamera } from './cameraMoves'

const p = defaultProjectFile()

describe('the camera for a while', () => {
  it('keeps what was chosen there before and is not named', () => {
    const one = changeCamera(p, { start: 10, end: 20 }, { corner: 'bl' })
    expect(changeCamera(one, { start: 15, end: 30 }, { closer: 1.3 }).cameraMoves).toEqual([
      { start: 10, end: 15, corner: 'bl' }, { start: 15, end: 20, corner: 'bl', closer: 1.3 }, { start: 20, end: 30, closer: 1.3 }
    ])
  })
  it('joins equal neighbours, and goes when it says nothing', () => {
    const one = changeCamera(changeCamera(p, { start: 1, end: 5 }, { hidden: true }), { start: 5, end: 9 }, { hidden: true })
    expect(one.cameraMoves).toEqual([{ start: 1, end: 9, hidden: true }])
    expect(changeCamera(one, { start: 1, end: 9 }, { hidden: false }).cameraMoves).toEqual([])
    expect(resetCamera(one, { start: 3, end: 5 }).cameraMoves).toEqual([{ start: 1, end: 3, hidden: true }, { start: 5, end: 9, hidden: true }])
  })
  it('survives the check of project.json, and nonsense does not', () => {
    const moves = [{ start: 1, end: 4, corner: 'tl' as const, size: 1 }, { start: 5, end: 9, closer: 1.4, aim: { x: 0.3, y: 0.4 } }]
    expect(sanitizeProject({ ...p, cameraMoves: moves }).cameraMoves).toEqual(moves)
    expect(sanitizeProject({ ...p, cameraMoves: [{ start: 4, end: 1, corner: 'tl' }, { start: 1, end: 4, corner: 'middle' }, null] }).cameraMoves).toBeUndefined()
    expect(sanitizeProject({ ...p, cameraMoves: [{ start: 1, end: 4, closer: 99 }] }).cameraMoves).toEqual([{ start: 1, end: 4, closer: 3 }])
  })
})
