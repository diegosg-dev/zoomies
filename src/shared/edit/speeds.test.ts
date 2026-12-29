import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import { defaultProjectFile, type ProjectFile, type RecordedEvent } from '../recording/types'
import { sanitizeProject } from '../recording/project'
import { effectiveTimeline, nextStart } from './cuts'
import { rateFor, setSpeed, waitsIn } from './speeds'

const project = (p: Partial<ProjectFile> = {}): ProjectFile => ({ ...defaultProjectFile(), ...p })

describe('parts that go by faster', () => {
  it('make the video shorter, and every moment is found again', () => {
    const map = makeTimelineMap([{ start: 2, end: 4 }], 30, [{ start: 10, end: 18, rate: 8 }])
    expect(map.durationNew).toBeCloseTo(30 - 2 - 7, 6)
    expect(map.toNew(10)).toBeCloseTo(8, 6)
    expect(map.toNew(14)).toBeCloseTo(8.5, 6)
    expect(map.toNew(18)).toBeCloseTo(9, 6)
    for (let t = 0; t < map.durationNew; t += 0.13) expect(map.toNew(map.toOld(t))).toBeCloseTo(t, 6)
    expect(map.unheard).toEqual([{ start: 2, end: 4 }, { start: 10, end: 18 }])
  })

  it('hold together with a cut in the middle, and no jump where only the speed changes', () => {
    const map = makeTimelineMap([{ start: 12, end: 14 }], 30, [{ start: 10, end: 18, rate: 4 }])
    expect(map.durationNew).toBeCloseTo(10 + 1.5 + 12, 6)
    expect(nextStart(map, 5)).toBe(14)
    expect(nextStart(map, 15)).toBeNull()
  })

  it('keep the pauses in them', () => {
    const p = project({ speeds: [{ start: 10, end: 20, rate: 8 }] })
    const map = effectiveTimeline([{ start: 5, end: 7 }, { start: 11, end: 19 }], p, 30)!
    expect(map.cuts).toEqual([{ start: 5, end: 7 }])
    expect(map.durationNew).toBeCloseTo(8 + 1.25 + 10, 3)
  })

  it('replace each other where they overlap, and can be taken back in the middle', () => {
    let p = setSpeed(project(), { start: 10, end: 20 }, 4)
    p = setSpeed(p, { start: 15, end: 25 }, 8)
    expect(p.speeds).toEqual([{ start: 10, end: 15, rate: 4 }, { start: 15, end: 25, rate: 8 }])
    expect(setSpeed(p, { start: 12, end: 17 }, null).speeds).toEqual([{ start: 10, end: 12, rate: 4 }, { start: 17, end: 25, rate: 8 }])
  })

  it('are repaired when somebody wrote nonsense into the project', () => {
    const clean = sanitizeProject({ ...project(), speeds: [{ start: 1, end: 5, rate: 900 }, { start: 4, end: 9, rate: 2 }, { start: 9, end: 8, rate: 2 }, { start: 20, end: 30, rate: 1 }, { start: 20, end: 30, rate: 'x' }, null] })
    expect(clean.speeds).toEqual([{ start: 1, end: 4, rate: 16 }, { start: 4, end: 9, rate: 2 }])
    expect('speeds' in sanitizeProject({ ...project(), speeds: [] })).toBe(false)
  })
})

describe('waiting', () => {
  const at = (t: number, type: 'click' | 'typing' | 'move', x = 100): RecordedEvent => (type === 'typing' ? { t, type } : type === 'move' ? { t, type, x, y: 100 } : { t, type, x, y: 100, button: 'left' })
  it('is where nobody speaks, clicks or types, and the pointer rests', () => {
    const events = [at(5, 'click'), at(20, 'typing'), at(30, 'move', 110), at(30.2, 'move', 900), at(45, 'move', 902)]
    const waits = waitsIn(events, [{ start: 8, end: 10 }, { start: 25, end: 25.1 }], [], 60)
    expect(waits).toEqual([{ start: 0, end: 4.5 }, { start: 10.5, end: 19.5 }, { start: 20.5, end: 30 }, { start: 31, end: 60 }])
  })
  it('leaves out what is not in the video anyway, and what is short', () => {
    expect(waitsIn([], null, [{ start: 3, end: 20 }], 30)).toEqual([{ start: 20, end: 30 }])
    expect(waitsIn([at(3, 'click'), at(7, 'click')], null, [], 10)).toEqual([])
  })
  it('is over in about three seconds', () => {
    expect([4, 12, 25, 45, 600].map(rateFor)).toEqual([2, 4, 8, 16, 16])
  })
})
