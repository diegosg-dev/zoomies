import { describe, expect, it } from 'vitest'
import { applyTranscription } from '../captions/captions'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile, type CaptionWord, type ProjectFile, type RecordedEvent } from '../recording/types'
import { reviewOf } from './review'

const talk = (...all: Array<[number, string]>): CaptionWord[] => all.flatMap(([at, s]) => s.split(' ').map((text, i) => ({ text, startSec: at + i * 0.3, endSec: at + i * 0.3 + 0.28 })))
const made = (words: CaptionWord[], project: Partial<ProjectFile> = {}, events: RecordedEvent[] = [], camera = false): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-25T10:00:00Z', durationSec: 40, status: 'complete', screen: { width: 1920, height: 1080, scaleFactor: 1 }, shown: [], fps: 60,
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: camera ? 'webcam.mp4' : null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 0, type: 'move', x: 960, y: 540 }, ...events] },
  project: { ...applyTranscription(defaultProjectFile(), words, 40), trim: { start: 0.5, end: 30 }, ...project }
})
const kinds = (r: ReturnType<typeof reviewOf>): string[] => r.findings.map((f) => f.kind)
const fine: Array<[number, string]> = [[1, 'Welcome to this short video about search.'], [4, 'We open it now and type a word.'], [7, 'It finds all of the files at once.'], [10, 'You can also look into other folders there.'], [13, 'Press the key again and it goes away.'], [16, 'That is really all there is to it.'], [19, 'Thanks for watching and see you soon again.'], [22, 'Bye bye everybody out there today.'], [25, 'And one last word about the next one.']]

describe('checking the whole video', () => {
  it('has nothing to say about a good one, and reads it out', () => {
    const r = reviewOf(made(talk(...fine)), [])
    expect(r.findings).toEqual([])
    expect(r.reads.startsWith('[1 s] Welcome to this short video')).toBe(true)
    expect(r.reads.split('\n')).toHaveLength(1)
  })
  it('finds a mistake key that cut nothing', () => {
    const words = talk(...fine)
    expect(kinds(reviewOf(made(words, { mistakes: [12.5] }), []))).toEqual(['mistake key'])
    expect(kinds(reviewOf(made(words, { mistakes: [12.5], cuts: [{ start: 9.7, end: 12.6 }] }), []))).not.toContain('mistake key')
  })
  it('tells takes that are both in, but not one that is cut', () => {
    const words = talk(...fine.slice(0, 8), [25, 'It finds all of the files at once.'])
    expect(kinds(reviewOf(made(words), []))).toEqual(['said twice'])
    const r = reviewOf(made(words, { cuts: [{ start: 6.8, end: 9.8 }] }), [])
    expect(kinds(r)).toEqual([])
    // where words went, a new line begins
    expect(r.reads.split('\n')[1]).toMatch(/^\[10 s\] You can also/)
  })
  it('hears what is no word, unless it is cut', () => {
    const words = talk(...fine)
    const sounds = [{ start: 1, end: 3.2 }, { start: 3.3, end: 3.6 }, { start: 26, end: 27.8 }, { start: 28.6, end: 29.4 }]
    const r = reviewOf(made(words), [], sounds)
    expect(r.findings).toMatchObject([{ kind: 'sound without words', at: 28.6 }])
    expect(reviewOf(made(words, { trim: { start: 0.5, end: 28.4 } }), [], sounds).findings).toEqual([])
  })
  it('sees a cut through a word, and a long pause that is left', () => {
    expect(kinds(reviewOf(made(talk(...fine), { cuts: [{ start: 4.4, end: 6.8 }] }), []))).toEqual(['word cut'])
    const words = talk(...fine.slice(0, 3), ...fine.slice(5))
    expect(kinds(reviewOf(made(words), []))).toEqual(['long pause'])
    expect(kinds(reviewOf(made(words), [{ start: 9.4, end: 15.8 }]))).toEqual([])
  })
  it('sees clicks that viewers cannot, and a camera on top of one', () => {
    const click = (t: number, x: number, y: number): RecordedEvent => ({ t, type: 'click', x, y, button: 'left' })
    const words = talk(...fine)
    const quiet = { autoZoom: false }
    const zoom = { zooms: [{ id: 'z', startSec: 5, endSec: 12, center: { x: 400, y: 300 }, scale: 2, still: true, added: true }] }
    expect(kinds(reviewOf(made(words, { ...quiet, ...zoom }, [click(8, 1700, 900)]), []))).toEqual(['out of the picture'])
    expect(kinds(reviewOf(made(words, { ...quiet, views: [{ start: 5, end: 12, view: 'face' }] }, [click(8, 900, 500)], true), []))).toEqual(['out of the picture'])
    const corner = [click(8, 1750, 960)]
    expect(kinds(reviewOf(made(words, quiet, corner, true), []))).toEqual(['camera in the way'])
    expect(kinds(reviewOf(made(words, { ...quiet, cameraMoves: [{ start: 5, end: 12, corner: 'bl' }] }, corner, true), []))).toEqual([])
    expect(kinds(reviewOf(made(words, { ...quiet, cameraMoves: [{ start: 5, end: 12, hidden: true }] }, corner, true), []))).toEqual([])
  })
  it('keeps to the part that was asked for', () => {
    const r = reviewOf(made(talk(...fine), { mistakes: [12.5] }), [], null, { from: 15.5 })
    expect(r.findings).toEqual([])
    expect(r.reads.startsWith('[16 s] That is')).toBe(true)
  })
})
