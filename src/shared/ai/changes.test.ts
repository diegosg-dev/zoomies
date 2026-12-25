import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile, type ProjectFile } from '../recording/types'
import { changesBetween, readLeft } from './changes'

const meta: RecordingMeta = {
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-24T10:00:00Z', durationSec: 60, screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 20, type: 'click', x: 300, y: 200, button: 'left' }] },
  project: defaultProjectFile()
}
const of = (p: Partial<ProjectFile>): ProjectFile => sanitizeProject({ ...defaultProjectFile(), ...p })
const changes = (a: Partial<ProjectFile>, b: Partial<ProjectFile>): string[] => changesBetween(meta, of(a), of(b))
const zoom = { id: 'ai-1', startSec: 40, endSec: 46, center: { x: 960, y: 420 }, scale: 2, still: true, added: true }

describe('changesBetween', () => {
  it('says nothing when nothing was changed, or only comments were', () => {
    expect(changes({ zooms: [zoom] }, { zooms: [zoom], comments: [{ id: 'c', start: 1, text: 'Hi' }] })).toEqual([])
  })
  it('tells which parts went out and came back', () => {
    expect(changes({ cuts: [{ start: 1, end: 5 }] }, { cuts: [{ start: 1, end: 3 }, { start: 10, end: 12 }], keep: [{ start: 20, end: 21 }], trim: { start: 1, end: 50 } }))
      .toEqual(['cut out 10 to 12 s', 'brought back 3 to 5 s', 'brought back 20 to 21 s', 'the video now goes from 1 to 50 s'])
  })
  it('tells what happened to a zoom, also to one Zoomies made', () => {
    expect(changes({ zooms: [zoom] }, { zooms: [{ ...zoom, scale: 1.4 }] })).toEqual(['changed zoom ai-1: scale from 2 to 1.4'])
    expect(changes({ zooms: [zoom] }, {})).toEqual(['removed zoom ai-1 (40 to 46 s, at 960, 420, scale 2)'])
    expect(changes({}, { zooms: [{ id: 'auto-0', startSec: 19, endSec: 24, center: { x: 300, y: 200 }, scale: 2, disabled: true }] })[0]).toMatch(/^removed zoom auto-0 /)
  })
  it('does not call it a change of every zoom when a setting moves them all', () => {
    expect(changes({}, { zoomStrength: 0.5 })).toEqual(['behavior: zoom_strength from 1 to 0.5'])
  })
  it('tells the rest in words too', () => {
    const captions = (text: string) => ({ enabled: true, segments: [{ id: 'cap-0', startSec: 1, endSec: 2, text, words: null }] })
    expect(changes(
      { captions: captions('Zumies'), views: [{ start: 0, end: 5, view: 'face' }], chapters: [{ at: 3, title: 'One' }] },
      { captions: captions('Zoomies'), views: [{ start: 0, end: 5, view: 'side' }], chapters: [{ at: 3, title: 'Two' }], cameraMoves: [{ start: 8, end: 12, corner: 'tl' }], webcamBubble: { enabled: true, corner: 'bl' } }
    )).toEqual([
      'chose view side for 0 to 5 s', 'camera for 8 to 12 s: {"corner":"tl"}', 'renamed chapter “One” to “Two”', 'corrected caption cap-0 from “Zumies” to “Zoomies”', 'look: camera_corner from br to bl'
    ])
  })
  it('reads only what it can use', () => {
    for (const bad of [null, 7, {}, { project: null }]) expect(readLeft(bad, sanitizeProject)).toBeNull()
    expect(readLeft({ project: { title: 'T' }, earlier: ['a', 3] }, sanitizeProject)).toMatchObject({ project: { title: 'T' }, earlier: ['a'] })
  })
})
