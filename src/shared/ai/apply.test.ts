import { describe, expect, it } from 'vitest'
import { effectiveCuts } from '../edit/cuts'
import { effectiveZoomSegments, zoomBlocks } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { cameraStart, defaultProjectFile, type ProjectFile, type RecordedEvent } from '../recording/types'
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
  it('shows the camera earlier when the lips come after the voice', () => {
    const { project } = edit({ look: { camera_earlier: 0.24 } })
    expect(project.cameraEarlierSec).toBe(0.24)
    // the file of the camera began 0.295 s before the screen, as recorded; really it was earlier
    expect(cameraStart({ webcamOffsetSec: -0.295 }, project)).toBeCloseTo(-0.535)
    expect('cameraEarlierSec' in edit({ look: { camera_earlier: 0 } }, meta(project)).project).toBe(false)
    expect(refused({ look: { camera_earlier: 0.2 } }, meta({}, false))).toContain('this recording has no camera')
  })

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

  it('says what a viewer would notice about a cut', () => {
    const of = meta()
    of.manifest.shown = [{ start: 28, end: 36 }]
    const move = (t: number, x: number): RecordedEvent => ({ t, type: 'move', x, y: 500 })
    of.events = { ...of.events, events: [...of.events.events, move(27, 100), move(34, 1700), move(39, 1700), move(41, 1710)] }
    const through = edit({ cut: [{ start: 31, end: 35 }] }, of).warnings
    expect(through).toEqual([
      'cut[0]: something is being shown from 28 s to 36 s, and this cut breaks into it',
      'cut[0]: the pointer jumps 1600 pixels there',
      'look with across shows how it goes on at a cut'
    ])
    expect(edit({ cut: [{ start: 38, end: 42 }] }, of).warnings).toEqual([]) // between things
    expect(edit({ cut: [{ start: 31, end: 35 }], look: { pointer: false } }, of).warnings).toHaveLength(2) // no pointer, no jump
    expect(edit({ trim: { start: 31, end: 60 } }, of).warnings).toEqual([]) // nothing before it to compare with
  })

  it('says when a cut leaves next to nothing of a zoom, but not when the zoom goes with it', () => {
    const [zoom] = zoomBlocks(meta())
    const most = edit({ cut: [{ start: zoom!.startSec + 0.4, end: zoom!.endSec + 1 }] }).warnings
    expect(most.join()).toContain('zoom auto-0 is only 0.42 s long')
    expect(edit({ cut: [{ start: zoom!.startSec - 1, end: zoom!.endSec + 1 }] }).warnings.join()).not.toContain('auto-0')
  })

  it('chooses views and leaves them to Zoomies again, only with a camera', () => {
    const { project } = edit({ views: [{ start: 0, end: 10, view: 'face' }, { start: 4, end: 6, view: 'auto' }] })
    expect(project.views).toEqual([{ start: 0, end: 4, view: 'face' }, { start: 6, end: 10, view: 'face' }])
    expect(refused({ views: [{ start: 0, end: 10, view: 'face' }], look: { camera_size: 1.5 } }, meta({}, false))).toMatch(/views: this recording has no camera[\s\S]*look: this recording has no camera/)
  })

  it('lets waiting go by faster, and says what is no longer heard', () => {
    const { project, summary, warnings } = edit({ speeds: [{ start: 30, end: 40, rate: 8 }] })
    expect([project.speeds, summary, warnings]).toEqual([[{ start: 30, end: 40, rate: 8 }], '1 part faster', []])
    expect(edit({ speeds: [{ start: 0.5, end: 3, rate: 4 }] }, meta({ captions })).warnings.join()).toContain('nobody hears what is said there: "Hello their"')
    expect(edit({ speeds: [{ start: 0, end: 60, rate: 1 }] }, meta(project)).project.speeds).toBeUndefined()
    expect(refused({ speeds: [{ start: 3, end: 3.2, rate: 4 }] })).toContain('at least 0.5 s')
  })

  it('hides places of the screen, all the time if nothing else is said', () => {
    const { project, summary } = edit({ hide: [{ x: 1800, y: 20, w: 500, h: 40 }, { x: 10, y: 10, w: 90, h: 20, start: 5, end: 9 }] })
    expect(summary).toBe('2 places hidden')
    expect(project.hidden).toEqual([{ id: 'hide-1', start: 0, end: 60, x: 1800, y: 20, w: 120, h: 40 }, { id: 'hide-2', start: 5, end: 9, x: 10, y: 10, w: 90, h: 20 }])
    const next = edit({ hide: [{ id: 'hide-2', x: 20, y: 10, w: 90, h: 20 }], unhide: ['hide-1'] }, meta(project)).project
    expect(next.hidden).toEqual([{ id: 'hide-2', start: 5, end: 9, x: 20, y: 10, w: 90, h: 20 }])
    expect(refused({ hide: [{ x: 5000, y: 0, w: 5, h: 5 }], unhide: ['nope'] })).toMatch(/no hidden place "nope"[\s\S]*outside of the screen/)
  })

  it('sets look and behavior, and shows a chosen wallpaper or color', () => {
    const { project } = edit({
      look: { title: 'New', aspect: '9:16', wallpaper: 'lagoon', padding: 10, corners: 4, pointer: false, pointer_size: 1.5, highlight_clicks: false, camera_corner: 'tl', camera_shape: 'circle', camera_size: 1.4, camera_mirror: true },
      behavior: { cut_silences: false, auto_views: true, zoom_strength: 0.8, speed: 'calm', zoom_early: 0.5, zoom_stay: 4, motion_blur: 0, voice: 1.5, computer_sound: 0, clean_voice: false, even_voice: true }
    }, meta({ background: { ...defaultProjectFile().background, backdrop: 'solid' } }))
    expect(project).toMatchObject({
      title: 'New', aspect: '9:16', background: { backdrop: 'wallpaper', wallpaper: 'lagoon', paddingPx: 10, cornerRadiusPx: 4 }, cursor: { hidden: true, size: 1.5, clicks: false },
      webcamBubble: { enabled: true, corner: 'tl', shape: 'circle', size: 1.4, mirror: true }, cutSilences: false, autoViews: true, zoomStrength: 0.8,
      motion: { speed: 'calm', blur: 0, leadSec: 0.5, staySec: 4 }, audio: { mic: 1.5, system: 0, clean: false }
    })
    expect(edit({ look: { color: '#112233' } }).project.background).toMatchObject({ backdrop: 'gradient', color: '#112233' })
    expect(sanitizeProject(project)).toEqual(project)
  })
})

describe('problemsOf', () => {
  const { inputSchema } = toolOf('edit')!
  it('puts pictures and videos on top, changes and removes them', () => {
    const media = [{ file: 'a.png', kind: 'image' as const, width: 800, height: 400 }, { file: 'b.webm', kind: 'video' as const, width: 1920, height: 1080, lengthSec: 6.5, transparent: true }]
    const ask: EditRequest = { add_overlays: [{ file: 'C:\\a.png', start: 10, x: 0.8 }, { file: 'C:\\b.webm', start: 57 }] }
    expect(problemsOf(toolOf('edit')!.inputSchema, ask)).toEqual([])
    const { project, summary } = applyEdit(meta(), silences, ask, { media, style: null })
    expect(summary).toBe('2 overlays added')
    expect(project.overlays).toEqual([
      { id: 'top-1', start: 10, end: 14, ...media[0], place: { x: 0.8, y: 0.5, w: 0.4 } },
      { id: 'top-2', start: 57, end: 60, ...media[1] }
    ])
    // one that is moved keeps its length, and only what is given changes
    const next = edit({ change_overlays: [{ id: 'top-1', start: 20, width: 0.6, camera: true }], remove_overlays: ['top-2'] }, meta(project)).project
    expect(next.overlays).toEqual([{ id: 'top-1', start: 20, end: 24, ...media[0], place: { x: 0.8, y: 0.5, w: 0.6 }, camera: true }])
    const full = edit({ change_overlays: [{ id: 'top-1', fill: true, camera: false }] }, meta(next)).project
    expect(full.overlays).toEqual([{ id: 'top-1', start: 20, end: 24, ...media[0] }])
    expect(edit({ remove_overlays: ['top-1'] }, meta(full)).project.overlays).toBeUndefined()
    expect(refused({ change_overlays: [{ id: 'top-9', start: 2 }] }, meta(next))).toContain('there is no overlay "top-9"; there is top-1')
    expect(edit({ change_overlays: [{ id: 'top-1', start: 5.5, end: 7.5 }] }, meta(next)).warnings.join()).toContain('is not seen')
  })

  it('replaces all chapters, and says when YouTube would not show them', () => {
    const { project, warnings } = edit({ chapters: [{ at: 30, title: 'Second' }, { at: 0, title: 'First' }] })
    expect(project.chapters!.map((c) => c.title)).toEqual(['First', 'Second'])
    expect(warnings.join()).toContain('at least 3')
    expect(edit({ chapters: [{ at: 0, title: 'A' }, { at: 20, title: 'B' }, { at: 35, title: 'C' }] }).warnings).toEqual([])
    expect(edit({ chapters: [] }, meta(project)).project.chapters).toBeUndefined()
    expect(refused({ chapters: [{ at: 80, title: 'Late' }] })).toContain('after the end')
  })

  it('takes a saved style first, so that the rest of the same wish counts more', () => {
    const style = { background: { color: '#112233', paddingPx: 10, cornerRadiusPx: 5, backdrop: 'solid' as const }, aspect: '1:1' as const, motion: { speed: 'calm' as const } }
    const { project } = applyEdit(meta({ title: 'Mine', zoomStrength: 0.7, cuts: [{ start: 10, end: 12 }] }), silences, { style: 'Shorts', look: { aspect: '9:16' } }, { media: [], style })
    expect(project).toMatchObject({ title: 'Mine', aspect: '9:16', motion: { speed: 'calm' }, background: { color: '#112233' }, cuts: [{ start: 10, end: 12 }] })
    expect(project.zoomStrength).toBeUndefined()
  })

  it('names every wrong place, and what there is instead', () => {
    const found = problemsOf(inputSchema, { cut: [{ start: '1', end: 2, by: 3 }], add_zooms: [{ start: 1, end: 2, x: 1, y: 1, scale: 9 }], look: { aspect: '3:2' }, zoom: 1, views: [] })
    expect(found).toHaveLength(6)
    expect(found[0]).toBe('cut[0].start: expected number, got string')
    expect(found[1]).toBe('cut[0].by: unknown; there is start, end')
    expect(found.join()).toContain('look.aspect: "3:2" is not one of 16:9, 9:16, 1:1, 4:5')
    expect(problemsOf(inputSchema, null)).toEqual(['the arguments: expected object, got null'])
    expect(problemsOf(inputSchema, JSON.parse('{"__proto__": 1, "constructor": 2}'))).toHaveLength(2)
  })

  describe('words, marks and loudness', () => {
    const line = (id: string, said: Array<[string, number, number]>) => ({
      id, startSec: said[0]![1] - 0.05, endSec: said.at(-1)![2] + 0.3, text: said.map(([w]) => w).join(' '), words: said.map(([text, startSec, endSec]) => ({ text, startSec, endSec }))
    })
    const spoken = { enabled: true, segments: [
      line('cap-0', [['Welcome', 10, 10.5], ['to', 10.6, 10.7], ['Zoomys.', 10.8, 11.3]]), line('cap-1', [['Um', 11.8, 12], ['again', 12.1, 12.6]]),
      line('cap-2', [['zoomys', 13, 13.4], ['records', 13.5, 14]]), line('cap-3', [['Look', 20, 20.3]])
    ] }
    const both = { ...meta(), manifest: { ...meta().manifest, files: { ...meta().manifest.files, systemAudio: 'system.wav' } } }

    it('cuts out lines by their ids, with whole words around them', () => {
      const { project, summary } = edit({ cut_said: ['cap-1'] }, meta({ captions: spoken }))
      expect(summary).toContain('1 line cut out')
      expect(project.cuts).toHaveLength(1)
      expect(project.cuts![0]!.start).toBeCloseTo(11.45)
      expect(project.cuts![0]!.end).toBeCloseTo(12.9)
      // two that follow each other are one part, and a long pause after them stays: something may be shown there
      const two = edit({ cut_said: ['cap-2', 'cap-1'] }, meta({ captions: spoken })).project
      expect(two.cuts).toHaveLength(1)
      expect(two.cuts![0]!.end).toBeCloseTo(14.15)
      expect(refused({ cut_said: ['cap-9'] }, meta({ captions: spoken }))).toContain('there is no line "cap-9"')
      expect(refused({ cut_said: ['cap-0'] })).toContain('use make_captions first')
    })

    it('replaces a misheard name everywhere and keeps the times of the words', () => {
      const { project, warnings } = edit({ captions: { replace: [{ find: 'zoomys', with: 'Zoomies' }] } }, meta({ captions: spoken }))
      expect(project.captions!.segments.map((s) => s.text)).toEqual(['Welcome to Zoomies.', 'Um again', 'Zoomies records', 'Look'])
      expect(project.captions!.segments[0]!.words![2]).toEqual({ text: 'Zoomies.', startSec: 10.8, endSec: 11.3 })
      expect(warnings.join()).toContain('2 times')
      expect(refused({ captions: { replace: [{ find: 'records again', with: 'x' }] } }, meta({ captions: spoken }))).toContain('is not in the captions')
      expect(edit({ captions: { replace: [{ find: 'um', with: '' }] } }, meta({ captions: spoken })).project.captions!.segments[1]!.text).toBe('again')
    })

    it('puts words on top, changes and removes them', () => {
      const { project, summary } = edit({ add_texts: [{ text: 'Step 1', start: 10 }, { text: 'Part 2', start: 30, end: 33, look: 'card' }] })
      expect(summary).toBe('2 texts added')
      expect(project.texts).toMatchObject([{ id: 'text-1', start: 10, look: 'label', x: 0.5, y: 0.14 }, { id: 'text-2', end: 33, look: 'card' }])
      expect(project.texts![0]!.end).toBeGreaterThanOrEqual(12.5)
      const moved = edit({ change_texts: [{ id: 'text-2', start: 40, size: 1.5 }], remove_texts: ['text-1'] }, meta(project)).project
      expect(moved.texts).toEqual([{ id: 'text-2', start: 40, end: 43, text: 'Part 2', look: 'card', x: 0.5, y: 0.14, size: 1.5 }])
      expect(refused({ add_texts: [{ text: ' ', start: 3 }], change_texts: [{ id: 'text-7' }] })).toMatch(/there is no text "text-7"[\s\S]*needs words/)
      expect(edit({ add_texts: [{ text: 'Never seen', start: 5.2, end: 7.8 }] }).warnings.join()).toContain('text-1 (5.2 s to 7.8 s) is not seen')
    })

    it('marks places of the screen, and says when they are outside of it', () => {
      const { project } = edit({ add_marks: [{ kind: 'arrow', start: 20, end: 23, x: 1800, y: 900, w: 400, h: 60, color: '#22c55e' }] })
      expect(project.marks).toEqual([{ id: 'mark-1', kind: 'arrow', start: 20, end: 23, x: 1800, y: 900, w: 120, h: 60, color: '#22c55e' }])
      expect(edit({ change_marks: [{ id: 'mark-1', kind: 'box', y: 100 }] }, meta(project)).project.marks![0]).toMatchObject({ kind: 'box', x: 1800, y: 100, start: 20 })
      expect(refused({ add_marks: [{ kind: 'box', start: 1, end: 2, x: 5000, y: 0, w: 10, h: 10, color: 'red' }] })).toMatch(/color "red"[\s\S]*outside of the screen/)
    })

    it('silences a part, and refuses a sound that is not there', () => {
      const { project, warnings } = edit({ volumes: [{ start: 9.9, end: 11, voice: 0 }, { start: 9.9, end: 30, computer_sound: 0.3 }] }, { ...both, project: { ...both.project, captions: spoken } })
      expect(project.volumes).toEqual([{ start: 9.9, end: 11, mic: 0, system: 0.3 }, { start: 11, end: 30, system: 0.3 }])
      expect(warnings.join()).toContain('"Welcome to"')
      expect(refused({ volumes: [{ start: 1, end: 2, computer_sound: 0 }, { start: 1, end: 2 }] })).toMatch(/no computer sound[\s\S]*say what changes/)
    })
  })
})
