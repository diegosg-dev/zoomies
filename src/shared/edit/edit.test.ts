import { describe, expect, it } from 'vitest'
import { defaultProjectFile, type ProjectFile } from '../recording/types'
import { sanitizeProject } from '../recording/project'
import { addCut, effectiveCuts, effectiveTimeline, mergeRanges, restoreRange } from './cuts'
import { record, redo, startHistory, undo } from './history'

const project = (p: Partial<ProjectFile> = {}): ProjectFile => ({ ...defaultProjectFile(), ...p })
const silences = [{ start: 2, end: 3 }, { start: 6, end: 8 }]

describe('effectiveCuts', () => {
  it('is the automatic silences for an untouched project, and nothing when they are off', () => {
    expect(effectiveCuts(silences, project(), 10)).toEqual(silences)
    expect(effectiveCuts(silences, project({ cutSilences: false }), 10)).toEqual([])
  })

  it('joins trimmed ends, manual cuts and silences where they overlap', () => {
    const p = project({ trim: { start: 1, end: 7 }, cuts: [{ start: 2.5, end: 4 }] })
    expect(effectiveCuts(silences, p, 10)).toEqual([{ start: 0, end: 1 }, { start: 2, end: 4 }, { start: 6, end: 10 }])
    expect(effectiveTimeline(silences, p, 10)!.durationNew).toBeCloseTo(3, 6)
  })

  it('never removes the whole video', () => {
    expect(effectiveCuts(silences, project({ cuts: [{ start: 0, end: 10 }] }), 10)).toEqual([])
    expect(effectiveCuts([], project({ trim: { start: 9.9, end: 10 } }), 10)).toEqual([])
  })

  it('brings back a silence or a manual cut, one at a time', () => {
    const cut = addCut(project(), { start: 4, end: 5 })
    expect(effectiveCuts(silences, cut, 10)).toHaveLength(3)
    const withSilence = restoreRange(cut, silences, { start: 2, end: 3 })
    expect(effectiveCuts(silences, withSilence, 10)).toEqual([{ start: 4, end: 5 }, { start: 6, end: 8 }])
    const withBoth = restoreRange(withSilence, silences, { start: 4, end: 5 })
    expect(effectiveCuts(silences, withBoth, 10)).toEqual([{ start: 6, end: 8 }])
    // cutting the restored silence by hand wins again
    expect(effectiveCuts(silences, addCut(withBoth, { start: 1.9, end: 3.1 }), 10)).toHaveLength(2)
  })

  it('brings back all of a cut that joins a pause and a part cut by hand', () => {
    const p = addCut(project(), { start: 2.8, end: 5.5 })
    const [joined] = effectiveCuts(silences, p, 10)
    expect(joined).toEqual({ start: 2, end: 5.5 })
    expect(effectiveCuts(silences, restoreRange(p, silences, joined!), 10)).toEqual([{ start: 6, end: 8 }])
  })

  it('cuts only the marked part when it touches a pause that was brought back', () => {
    const kept = restoreRange(project(), silences, { start: 2, end: 3 })
    expect(effectiveCuts(silences, addCut(kept, { start: 2.5, end: 4 }), 10)).toEqual([{ start: 2.5, end: 4 }, { start: 6, end: 8 }])
  })

  it('survives being saved', () => {
    const p = addCut(restoreRange(project({ trim: { start: 1, end: 9 } }), silences, { start: 2, end: 3 }), { start: 4, end: 5 })
    expect(effectiveCuts(silences, sanitizeProject(JSON.parse(JSON.stringify(p))), 10)).toEqual(effectiveCuts(silences, p, 10))
  })
})

describe('mergeRanges', () => {
  it('leaves separate ranges alone', () => {
    expect(mergeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }])).toEqual([{ start: 1, end: 2 }, { start: 3, end: 4 }])
  })
})

describe('history', () => {
  it('undoes and redoes, and a new change clears what could be redone', () => {
    let h = startHistory('a')
    h = record(h, 'b', null, 0)
    h = record(h, 'c', null, 1)
    h = undo(h)
    expect(h.present).toBe('b')
    expect(redo(h).present).toBe('c')
    h = record(h, 'd', null, 2)
    expect(redo(h).present).toBe('d')
    expect(undo(undo(undo(h))).present).toBe('a')
  })

  it('treats one drag of a slider as one step', () => {
    let h = startHistory(0)
    for (let i = 1; i <= 20; i++) h = record(h, i, 'padding', i * 16)
    expect(record(h, 21, 'padding', 5000, Infinity).past).toHaveLength(h.past.length) // unless it is meant to go on
    h = record(h, 21, 'padding', 5000) // much later: a new step
    expect(undo(h).present).toBe(20)
    expect(undo(undo(h)).present).toBe(0)
  })
})
