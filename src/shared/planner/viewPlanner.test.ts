import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile, type ProjectFile, type RecordedEvent, type RecordingManifest } from '../recording/types'
import { busyMoments, plannedViews, pointing, recordedViews } from './viewPlanner'

const meta = (durationSec: number, events: RecordedEvent[], project: Partial<ProjectFile> = {}, manifest: Partial<RecordingManifest> = {}): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00Z', durationSec, status: 'complete', screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }, ...manifest
  },
  events: { version: 1, clock: 'seconds-since-record-start', events },
  project: { ...defaultProjectFile(), autoViews: true, ...project }
})
const click = (t: number): RecordedEvent => ({ t, type: 'click', x: 500, y: 500, button: 'left' })
const short = (m: RecordingMeta, timeline = null as Parameters<typeof plannedViews>[1]): string =>
  plannedViews(m, timeline).map((v) => `${v.view}${v.own ? '!' : ''} ${v.start.toFixed(1)}-${v.end.toFixed(1)}`).join(', ')

describe('pointing', () => {
  const screen = { width: 1000, height: 500 }
  const move = (t: number, x: number): RecordedEvent => ({ t, type: 'move', x, y: 100 })

  it('is a way across the screen, not a hand that rests on the mouse', () => {
    expect(pointing([move(1, 100), move(1.1, 130), move(1.2, 160), move(9, 165), move(9.1, 175)], screen)).toEqual([{ start: 1, end: 1.2 }])
  })

  it('does not count the way from another screen', () => {
    expect(pointing([move(1, -300), move(1.1, 10), move(1.2, 20)], screen)).toEqual([])
  })
})

describe('plannedViews', () => {
  it('leaves old recordings as they are: always the screen', () => {
    expect(short(meta(60, [click(30)], { autoViews: false }))).toBe('screen 0.0-60.0')
  })

  it('shows the face while the screen stands still, and the screen just before something happens', () => {
    expect(short(meta(60, []))).toBe('face 0.0-60.0')
    expect(short(meta(60, [click(20), click(24)]))).toBe('face 0.0-19.4, screen 19.4-29.0, face 29.0-60.0')
  })

  it('does not jump to the face for a short pause, nor to the screen for nothing', () => {
    expect(short(meta(60, [click(20), click(32)]))).toBe('face 0.0-19.4, screen 19.4-37.0, face 37.0-60.0')
    // a hand resting on the mouse
    const trembling = Array.from({ length: 400 }, (_, i): RecordedEvent => ({ t: 10 + i * 0.05, type: 'move', x: 500 + (i % 7) * 4, y: 500 }))
    expect(short(meta(60, trembling))).toBe('face 0.0-60.0')
  })

  it('takes pointing at something and a video on the screen as something to see', () => {
    const pointing = Array.from({ length: 10 }, (_, i): RecordedEvent => ({ t: 30 + i * 0.05, type: 'move', x: 300 + i * 60, y: 500 }))
    expect(short(meta(60, pointing))).toMatch(/^face 0.0-29.4, screen 29.4-35/)
    expect(short(meta(60, [], {}, { busy: [{ start: 20, end: 40 }] }))).toBe('face 0.0-19.4, screen 19.4-45.0, face 45.0-60.0')
  })

  it('ignores what happens outside the filmed window', () => {
    expect(busyMoments(meta(60, [{ t: 20, type: 'click', x: -300, y: 40, button: 'left' }]))).toEqual([])
  })

  it('shows a zoom made by hand', () => {
    const zoom = { id: 'own', startSec: 30, endSec: 33, center: { x: 5, y: 5 }, scale: 2, added: true }
    expect(short(meta(60, [], { zooms: [zoom] }))).toBe('face 0.0-29.4, screen 29.4-38.0, face 38.0-60.0')
  })

  it('always follows the user, and has no leftovers between two choices', () => {
    const views: ProjectFile['views'] = [{ start: 10, end: 20, view: 'side' }, { start: 20.8, end: 30, view: 'screen' }]
    expect(short(meta(60, [], { views }))).toBe('face 0.0-10.0, side! 10.0-20.0, side 20.0-20.8, screen! 20.8-30.0, face 30.0-60.0')
  })

  it('counts in the finished video: cut out clicks do not matter, cut out pauses bring moments together', () => {
    const cut = makeTimelineMap([{ start: 18, end: 28 }], 60)
    expect(short(meta(60, [click(20)]), cut)).toBe('face 0.0-50.0')
    expect(short(meta(60, [click(15), click(31)]), cut)).toBe('face 0.0-14.4, screen 14.4-26.0, face 26.0-50.0')
  })

  it('stays calm over five busy minutes', () => {
    // three topics, each talked about and then shown, with clicks at uneven times
    const events = [40, 44, 47, 58, 66, 130, 133, 141, 150, 220, 222, 229, 237, 238].map(click)
    const views = plannedViews(meta(300, events), null)
    expect(views.map((v) => v.view)).toEqual(['face', 'screen', 'face', 'screen', 'face', 'screen', 'face'])
    // even a click every few seconds, for the whole time, never makes a view shorter than this
    for (let gap = 1; gap < 20; gap += 0.7) {
      const steady = Array.from({ length: Math.floor(290 / gap) }, (_, i) => click(5 + i * gap))
      for (const v of plannedViews(meta(300, steady), null)) expect(v.end - v.start).toBeGreaterThan(2.9)
    }
  })

  it('covers the whole video without gaps, and the timeline the whole recording', () => {
    const m = meta(60, [click(15), click(31), click(50)], { views: [{ start: 5, end: 9, view: 'side' }, { start: 40, end: 60, view: 'face' }] })
    const cut = makeTimelineMap([{ start: 0, end: 3 }, { start: 18, end: 28 }, { start: 55, end: 60 }], 60)
    for (const [views, end] of [[plannedViews(m, cut), cut.durationNew], [recordedViews(m, cut), 60]] as const) {
      expect(views[0]!.start).toBe(0)
      expect(views.at(-1)!.end).toBeCloseTo(end, 6)
      views.slice(1).forEach((v, i) => expect(v.start).toBeCloseTo(views[i]!.end, 6))
    }
  })
})
