import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile, type ProjectFile, type RecordedEvent } from '../recording/types'
import { overviewOf } from './overview'

const click = (t: number, x: number, y: number): RecordedEvent[] => [{ t, type: 'click', x, y, button: 'left' }]
const meta = (project: Partial<ProjectFile> = {}, webcam = true): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-24T10:00:00Z', durationSec: 60, screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: webcam ? 'webcam.mp4' : null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [...click(20, 300, 200), { t: 22, type: 'typing' }, { t: 23, type: 'typing' }, { t: 30, type: 'typing' }, ...click(45.123456, 1500.4, 900)] },
  project: { ...defaultProjectFile(), ...project }
})
const silences = [{ start: 5, end: 8 }, { start: 50, end: 52 }]

describe('overviewOf', () => {
  it('tells what Zoomies does by itself and what was chosen', () => {
    const o = overviewOf(meta({ cuts: [{ start: 10, end: 12 }], keep: [{ start: 50, end: 51 }], autoViews: true, views: [{ start: 0, end: 4, view: 'side' }] }), silences)
    expect(o.cuts).toEqual([{ start: 5, end: 8, by: 'silence' }, { start: 10, end: 12, by: 'project.json' }])
    expect(o.finishedSec).toBeCloseTo(55)
    expect(o.zooms.map((z) => [z.id, z.by])).toEqual([['auto-0', 'Zoomies'], ['auto-1', 'Zoomies']])
    expect(o.views![0]).toEqual({ start: 0, end: 4, view: 'side', by: 'project.json' })
    expect(o.views!.slice(1).every((v) => v.by === 'Zoomies')).toBe(true)
    expect(o.clicks).toEqual([[20, 300, 200], [45.12, 1500, 900]])
    expect(o.typing).toEqual([{ start: 22, end: 23 }, { start: 30, end: 30 }])
    expect(o.speech).toBeNull()
    expect(overviewOf(meta({ mistakes: [12.345678] }), []).mistakes).toEqual([12.35])
    expect(overviewOf(meta({}, false), []).views).toBeNull()
  })

  it('lists zooms so that a copy of one can go into project.json', () => {
    const [first] = overviewOf(meta(), []).zooms
    const { by: _, ...copy } = first!
    const changed = sanitizeProject({ ...defaultProjectFile(), zooms: [{ ...copy, disabled: true }] })
    const after = overviewOf(meta(changed), []).zooms
    expect(after[0]).toEqual({ ...copy, disabled: true, by: 'project.json' })
    expect(after[1]!.disabled).toBeUndefined()
  })

  it('gives every word with its time', () => {
    const words = [{ text: 'Hello', startSec: 1, endSec: 1.4 }, { text: 'there', startSec: 1.5, endSec: 1.9 }]
    const o = overviewOf(meta({ captions: { enabled: true, segments: [{ id: 'cap-0', startSec: 0.9, endSec: 2.2, text: 'Hello there', words }] } }), [])
    expect(o.speech).toEqual({ sentences: [{ start: 0.9, end: 2.2, text: 'Hello there' }], words: [[1, 1.4, 'Hello'], [1.5, 1.9, 'there']] })
  })
})
