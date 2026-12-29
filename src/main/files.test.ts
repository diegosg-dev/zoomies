import { describe, expect, it } from 'vitest'
import type { AppSettings } from '../shared/ipc'
import { exportPath, safeFileName } from './exporter'
import { mergeSettings } from './settings'

const base: AppSettings = { countdown: 3, autoZoom: true, autoViews: true, motion: {}, styles: [], usualStyle: null, preferences: [], language: null, editNew: false, assistant: null, liveView: true, exportsFolder: process.cwd(), mic: true, systemAudio: true, webcam: false, micId: null, webcamId: null, sourceId: null, updateSource: null, autoUpdate: true }

describe('names of finished videos', () => {
  it('removes what Windows does not allow', () => {
    expect(safeFileName('Q&A: what/why? <part 1>.')).toBe('Q&A what why part 1')
    expect(safeFileName('con')).toBe('con video')
    expect(safeFileName(' ... ')).toBe('')
  })
  it('uses the title, says the shape and never overwrites', () => {
    const of = { createdAt: '2026-01-02T03:04:05', title: 'Demo', aspect: '9:16' as const }
    expect(exportPath('x', of, () => false)).toMatch(/Demo vertical\.mp4$/)
    expect(exportPath('x', of, (p) => !String(p).includes('(3)'))).toMatch(/Demo vertical \(3\)\.mp4$/)
    expect(exportPath('x', { createdAt: of.createdAt }, () => false)).toMatch(/Zoomies 2026-01-02 03\.04\.05\.mp4$/)
  })
})

describe('mergeSettings', () => {
  it('keeps the part of the screen that is recorded, and only a real one', () => {
    const part = { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }
    const saved = mergeSettings(base, { part })
    expect(mergeSettings(saved, { countdown: 0 }).part).toEqual(part)
    expect(mergeSettings(saved, { part: null }).part).toBeNull()
    for (const bad of [{ ...part, x: -1 }, { ...part, w: 0 }, { ...part, h: 'a' }, 7]) expect(mergeSettings(base, { part: bad }).part).toBeNull()
  })

  it('retains presenter preferences and ignores invalid sizes and switches', () => {
    const presenter = { size: 26, swap: true, materials: false, mirror: true }
    const saved = mergeSettings(base, { presenter })
    expect(saved.presenter).toEqual(presenter)
    expect(mergeSettings(saved, { countdown: 0 }).presenter).toEqual(presenter)
    expect(mergeSettings(saved, { presenter: { size: 300, swap: 'no', mirror: false } }).presenter)
      .toEqual({ ...presenter, mirror: false })
  })

  it('takes what is valid and keeps the rest', () => {
    expect(mergeSettings(base, { countdown: 5, mic: 'yes', webcam: true, micId: 'abc', exportsFolder: 'relative' })).toEqual({ ...base, countdown: 5, webcam: true, micId: 'abc' })
    expect(mergeSettings(base, null)).toEqual(base)
    expect(mergeSettings({ ...base, micId: 'abc' }, { micId: null }).micId).toBeNull()
    expect(mergeSettings(base, { motion: { speed: 'quick', blur: 'x' } }).motion).toEqual({ speed: 'quick' })
    // what was one text until 0.18.0 is taken over, once
    const likes = mergeSettings(base, { always: 'Calm zooms\nNo music' }).preferences
    expect(likes.map((p) => p.text)).toEqual(['Calm zooms', 'No music'])
    expect(mergeSettings({ ...base, preferences: likes }, { always: 'again' }).preferences).toEqual(likes)
    expect(mergeSettings({ ...base, preferences: likes }, { preferences: [] }).preferences).toEqual([])
    // going back to normal has to be possible, and other changes leave it alone
    const quick: AppSettings = { ...base, motion: { speed: 'quick' } }
    expect(mergeSettings(quick, { motion: {} }).motion).toEqual({})
    expect(mergeSettings(quick, { countdown: 0 }).motion).toEqual({ speed: 'quick' })
    expect(mergeSettings(base, { updateSource: 'diegosg-dev/zoomies-releases', autoUpdate: false }))
      .toMatchObject({ updateSource: 'diegosg-dev/zoomies-releases', autoUpdate: false })
    expect(mergeSettings({ ...base, updateSource: 'diegosg-dev/zoomies-releases' }, { updateSource: '   ' }).updateSource).toBeNull()
    expect(mergeSettings({ ...base, updateSource: 'diegosg-dev/zoomies-releases' }, { updateSource: 'invalid' }).updateSource)
      .toBe('diegosg-dev/zoomies-releases')
    expect(mergeSettings(base, { assistant: 'agy' }).assistant).toBe('agy')
    expect(mergeSettings({ ...base, assistant: 'agy' }, { assistant: 'unknown' }).assistant).toBe('agy')
    expect(mergeSettings({ ...base, assistant: 'agy' }, { assistant: null }).assistant).toBeNull()
  })
})
