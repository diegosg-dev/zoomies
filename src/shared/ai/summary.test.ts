import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile, type ProjectFile } from '../recording/types'
import { summaryOf, withStep } from './summary'

const meta: RecordingMeta = {
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-26T10:00:00Z', durationSec: 60, status: 'complete', screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 20, type: 'click', x: 300, y: 200, button: 'left' }] },
  project: defaultProjectFile()
}
const of = (p: Partial<ProjectFile>): ProjectFile => sanitizeProject({ ...defaultProjectFile(), ...p })
const summary = (a: Partial<ProjectFile>, b: Partial<ProjectFile>) => summaryOf(meta, [], [[of(a), of(b)]])
const texts = (a: Partial<ProjectFile>, b: Partial<ProjectFile>): string[] => summary(a, b).changes.map((c) => c.text)
const zoom = { id: 'ai-1', startSec: 40, endSec: 46, center: { x: 960, y: 420 }, scale: 2, still: true, added: true }
const words = 'So this is um the wrong button I think'.split(' ').map((text, i) => ({ text, startSec: 10 + i * 0.5, endSec: 10.4 + i * 0.5 }))
const captions = (text = words.map((w) => w.text).join(' ')) => ({ enabled: true, segments: [{ id: 'cap-0', startSec: 10, endSec: 15, text, words }] })

describe('what a wish has done', () => {
  it('says nothing when nothing was changed', () => {
    expect(summary({ zooms: [zoom] }, { zooms: [zoom] })).toEqual({ counts: [], length: null, changes: [] })
  })
  it('quotes what was cut, says how much shorter it is, and goes through the video in order', () => {
    const s = summary({ captions: captions() }, { captions: captions(), zooms: [zoom], cuts: [{ start: 50, end: 53 }, { start: 9.9, end: 14.6 }] })
    expect(s.counts).toEqual(['2 cuts', '1 zoom'])
    expect(s.length!.from - s.length!.to).toBeCloseTo(7.7, 1)
    expect(s.changes).toEqual([
      { at: 9.9, text: 'Cut 4.7 s: “So this is um the wrong button …”' }, { at: 40, text: 'New zoom, 2×' }, { at: 50, text: 'Cut 3 s' }
    ])
  })
  it('only counts the new part of a cut that was made longer, and what came back', () => {
    expect(summary({ cuts: [{ start: 1, end: 5 }] }, { cuts: [{ start: 1, end: 8 }] }).changes).toEqual([{ at: 5, text: 'Cut 3 s' }])
    expect(texts({ cuts: [{ start: 1, end: 5 }] }, { cuts: [{ start: 1, end: 3 }], keep: [{ start: 20, end: 21 }] })).toEqual(['Brought back 2 s', 'Brought back 1 s'])
  })
  it('names what happened to zooms, also to one Zoomies made', () => {
    expect(texts({ zooms: [zoom] }, { zooms: [{ ...zoom, scale: 1.4 }] })).toEqual(['Zoom changed, 2× to 1.4×'])
    expect(texts({ zooms: [zoom] }, { zooms: [{ ...zoom, center: { x: 1200, y: 500 } }] })).toEqual(['Zoom shows another place'])
    expect(texts({ zooms: [zoom] }, {})).toEqual(['Zoom removed'])
    expect(texts({}, { zooms: [{ id: 'auto-0', startSec: 19, endSec: 24, center: { x: 300, y: 200 }, scale: 2, disabled: true }] })).toEqual(['Zoom removed'])
  })
  it('does not blame every zoom on a setting, and puts settings last', () => {
    const s = summary({}, { zoomStrength: 0.5, webcamBubble: { enabled: true, corner: 'bl' }, cuts: [{ start: 30, end: 32 }] })
    expect(s.counts).toEqual(['1 cut', '2 settings'])
    expect(s.changes.map((c) => c.text)).toEqual(['Cut 2 s', 'Camera corner: bottom right → bottom left', 'Zoom strength: 1 → 0.5'])
  })
  it('tells the rest in plain words, without ids', () => {
    const s = summary(
      { captions: captions('Zumies'), chapters: [{ at: 3, title: 'One' }], comments: [{ id: 'c', start: 1, text: 'Hi' }] },
      {
        captions: captions('Zoomies'), chapters: [{ at: 3, title: 'Two' }], views: [{ start: 0, end: 5, view: 'face' }], trim: { start: 2, end: 60 },
        cameraMoves: [{ start: 8, end: 12, corner: 'tl' }, { start: 20, end: 24, hidden: true }], comments: [{ id: 'c', start: 1, text: 'Hi', answer: 'Done' }], cutSilences: false
      }
    )
    expect(s.counts).toEqual(['3 views', '1 chapter', '1 caption', '1 setting', '1 comment answered'])
    expect(s.changes.map((c) => c.text)).toEqual([
      'Camera alone for 5 s', 'The video begins here', 'Chapter “Two”', 'Camera top left for 4 s', 'Caption now “Zoomies”', 'Camera hidden for 4 s', 'Pauses cut out: off'
    ])
  })
  it('has a name for every setting there is', () => {
    const other = { title: 'T', aspect: '9:16' as const, webcamBubble: { enabled: false, corner: 'tl' as const, size: 1.3, shape: 'circle' as const, mirror: true }, cursor: { hidden: true, size: 2, clicks: false }, audio: { clean: false, even: false, mic: 0.5, system: 0.5 }, motion: { speed: 'calm' as const, leadSec: 1, staySec: 9, blur: 0 }, cutSilences: false, cutRepeats: false, autoZoom: false, autoViews: true, zoomStrength: 0.5, background: { ...defaultProjectFile().background, backdrop: 'solid' as const, color: '#123456', paddingPx: 9, cornerRadiusPx: 9 }, captions: { ...captions(), enabled: false, size: 1.4 } }
    const all = texts({ captions: captions() }, other)
    expect(all.length).toBeGreaterThan(20)
    for (const t of all) expect(t).toMatch(/^[A-Z][^_]*: .+/)
  })
  it('leaves out what the user did while it worked', () => {
    const [a, b, byHand, c] = [of({}), of({ cuts: [{ start: 1, end: 2 }] }), of({ cuts: [{ start: 1, end: 2 }], title: 'Mine' }), of({ cuts: [{ start: 1, end: 2 }, { start: 5, end: 9 }], title: 'Mine' })]
    const one = withStep([], a, b)
    expect(withStep(one, b, c)).toEqual([[a, c]])
    const s = summaryOf(meta, [], withStep(one, byHand, c))
    expect(s.changes.map((x) => x.text)).toEqual(['Cut 1 s', 'Cut 4 s'])
    expect(s.length).toBeNull()
  })
})
