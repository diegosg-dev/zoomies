import { describe, expect, it } from 'vitest'
import { effectiveCuts } from '../edit/cuts'
import { effectiveZoomSegments, zoomBlocks } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile, type ProjectFile, type RecordedEvent } from '../recording/types'
import { applyEdit, EditRefused, type EditRequest } from './apply'
import { problemsOf } from './schema'
import { toolOf } from './tools'

const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
const meta = (project: Partial<ProjectFile> = {}, webcam = true): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-24T10:00:00Z', durationSec: 60, screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: webcam ? 'webcam.mp4' : null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [click(20, 300, 200), click(45, 1500, 900)] },
  project: { ...defaultProjectFile(), ...project }
})
const silences = [{ start: 5, end: 8 }, { start: 50, end: 52 }]
const words = [{ text: 'Hello', startSec: 1, endSec: 1.4 }, { text: 'their', startSec: 1.5, endSec: 1.9 }]
const captions = { enabled: true, segments: [{ id: 'cap-0', startSec: 0.9, endSec: 2.2, text: 'Hello their', words }] }

/** the way an AI program's wish really goes: checked by the schema first */
const edit = (ask: EditRequest, of = meta()) => {
  expect(problemsOf(toolOf('edit')!.inputSchema, ask)).toEqual([])
  return applyEdit(of, silences, ask)
}
const refused = (ask: EditRequest, of = meta()): string => {
  try {
    edit(ask, of)
  } catch (e) {
    if (e instanceof EditRefused) return e.message
    throw e
  }
  throw new Error('it was accepted')
}
const cutsOf = (p: ProjectFile) => effectiveCuts(silences, p, 60)

describe('applyEdit', () => {
  it('cuts, trims, and brings back what was cut by hand or for silence', () => {
    const { project, summary } = edit({ cut: [{ start: 10, end: 20 }], trim: { start: 1, end: 58 } })
    expect(cutsOf(project)).toEqual([{ start: 0, end: 1 }, { start: 5, end: 8 }, { start: 10, end: 20 }, { start: 50, end: 52 }, { start: 58, end: 60 }])
    expect(summary).toBe('1 part cut out, beginning and end')
    const back = edit({ restore: [{ start: 12, end: 14 }, { start: 6, end: 7 }] }, meta(project)).project
    expect(cutsOf(back)).toEqual([{ start: 0, end: 1 }, { start: 10, end: 12 }, { start: 14, end: 20 }, { start: 50, end: 52 }, { start: 58, end: 60 }])
  })

  it('adds, changes and removes zooms the way the camera then moves', () => {
    const { project } = edit({
      add_zooms: [{ start: 30, end: 36, x: 960, y: 420, scale: 1.8, still: true }],
      change_zooms: [{ id: 'auto-0', scale: 1.5 }], remove_zooms: ['auto-1']
    })
    const seen = effectiveZoomSegments(meta(project))
    expect(seen).toHaveLength(2)
    expect(seen[0]!.zoom).toBe(1.5)
    expect(seen[1]).toMatchObject({ start: 30, end: 36, x: 960, y: 420, zoom: 1.8, still: true })
    const again = edit({ change_zooms: [{ id: 'auto-1', on: true }, { id: 'ai-1', end: 38 }] }, meta(project)).project
    expect(effectiveZoomSegments(meta(again)).map((z) => Math.round(z.zoom * 10) / 10)).toHaveLength(3)
    expect(zoomBlocks(meta(again)).find((z) => z.id === 'ai-1')!.endSec).toBe(38)
  })

  it('moves an automatic zoom only when it is given other times', () => {
    const [first] = zoomBlocks(meta())
    const { project } = edit({ change_zooms: [{ id: 'auto-0', start: first!.startSec - 2 }] })
    expect(zoomBlocks(meta(project))[0]!.startSec).toBeCloseTo(first!.startSec - 2)
    expect(edit({ change_zooms: [{ id: 'auto-0', x: 500 }] }).project.zooms[0]).toMatchObject({ center: { x: 500 } })
    expect(edit({ change_zooms: [{ id: 'auto-0', x: 500 }] }).project.zooms[0]!.moved).toBeUndefined()
  })

  it('changes nothing if one part is wrong, and names every reason', () => {
    const of = meta()
    const before = JSON.stringify(of)
    const [auto] = zoomBlocks(of)
    const why = refused({
      cut: [{ start: 1, end: 2 }, { start: 9, end: 4 }, { start: 70, end: 80 }], restore: [{ start: 30, end: 31 }],
      add_zooms: [{ start: auto!.startSec + 0.5, end: auto!.startSec + 3, x: 1, y: 5000, scale: 2 }], remove_zooms: ['auto-9'],
      captions: { show: true }, look: { color: 'red' }
    }, of)
    for (const part of ['cut[1]: end (4)', 'cut[2]: begins after the end', 'restore[0]: nothing is cut', 'add_zooms[0]: 1, 5000 is outside', 'too close to zoom auto-0', 'no zoom "auto-9"; there is auto-0, auto-1', 'use make_captions', 'look.color'])
      expect(why).toContain(part)
    expect(JSON.stringify(of)).toBe(before)
  })

  it('refuses a cut that leaves nothing, also together with silences, and an edit without effect', () => {
    expect(refused({ cut: [{ start: 0, end: 60 }] })).toContain('hardly anything')
    expect(refused({ cut: [{ start: 0, end: 50 }, { start: 52, end: 60 }] })).toContain('hardly anything')
    expect(refused({})).toContain('say what to change')
    expect(refused({ behavior: { auto_zoom: true } })).toContain('already like that')
  })

  it('warns about a cut within a word and keeps the times of corrected words', () => {
    const of = meta({ captions })
    expect(edit({ cut: [{ start: 1.7, end: 4 }] }, of).warnings).toEqual(['cut[0]: 1.7 s is inside the word "their" (1.5 s to 1.9 s)'])
    expect(edit({ cut: [{ start: 1.95, end: 4 }] }, of).warnings).toEqual([])
    const same = edit({ captions: { fix: [{ id: 'cap-0', text: 'Hello there' }] } }, of)
    expect(same.warnings).toEqual([])
    expect(same.project.captions!.segments[0]).toMatchObject({ text: 'Hello there', words: [words[0], { ...words[1], text: 'there' }] })
    const other = edit({ captions: { fix: [{ id: 'cap-0', text: 'Hello over there' }] } }, of)
    expect(other.project.captions!.segments[0]!.words).toBeNull()
    expect(other.warnings).toHaveLength(1)
  })

  it('chooses views and leaves them to Zoomies again, only with a camera', () => {
    const { project } = edit({ views: [{ start: 0, end: 10, view: 'face' }, { start: 4, end: 6, view: 'auto' }] })
    expect(project.views).toEqual([{ start: 0, end: 4, view: 'face' }, { start: 6, end: 10, view: 'face' }])
    expect(refused({ views: [{ start: 0, end: 10, view: 'face' }], look: { camera_size: 1.5 } }, meta({}, false))).toMatch(/views: this recording has no camera[\s\S]*look: this recording has no camera/)
  })

  it('sets look and behavior, and shows a chosen wallpaper or color', () => {
    const { project } = edit({
      look: { title: 'New', aspect: '9:16', wallpaper: 'lagoon', padding: 10, corners: 4, pointer: false, pointer_size: 1.5, camera_corner: 'tl', camera_shape: 'circle', camera_size: 1.4 },
      behavior: { cut_silences: false, auto_views: true, zoom_strength: 0.8, speed: 'calm', motion_blur: 0, voice: 1.5, computer_sound: 0 }
    }, meta({ background: { ...defaultProjectFile().background, backdrop: 'solid' } }))
    expect(project).toMatchObject({
      title: 'New', aspect: '9:16', background: { backdrop: 'wallpaper', wallpaper: 'lagoon', paddingPx: 10, cornerRadiusPx: 4 }, cursor: { hidden: true, size: 1.5 },
      webcamBubble: { enabled: true, corner: 'tl', shape: 'circle', size: 1.4 }, cutSilences: false, autoViews: true, zoomStrength: 0.8,
      motion: { speed: 'calm', blur: 0 }, audio: { mic: 1.5, system: 0 }
    })
    expect(edit({ look: { color: '#112233' } }).project.background).toMatchObject({ backdrop: 'gradient', color: '#112233' })
    expect(sanitizeProject(project)).toEqual(project)
  })
})

describe('problemsOf', () => {
  const { inputSchema } = toolOf('edit')!
  it('names every wrong place, and what there is instead', () => {
    const found = problemsOf(inputSchema, { cut: [{ start: '1', end: 2, by: 3 }], add_zooms: [{ start: 1, end: 2, x: 1, y: 1, scale: 9 }], look: { aspect: '3:2' }, zoom: 1, views: [] })
    expect(found).toHaveLength(6)
    expect(found[0]).toBe('cut[0].start: expected number, got string')
    expect(found[1]).toBe('cut[0].by: unknown; there is start, end')
    expect(found.join()).toContain('look.aspect: "3:2" is not one of 16:9, 9:16, 1:1, 4:5')
    expect(problemsOf(inputSchema, null)).toEqual(['the arguments: expected object, got null'])
    expect(problemsOf(inputSchema, JSON.parse('{"__proto__": 1, "constructor": 2}'))).toHaveLength(2)
  })
})
