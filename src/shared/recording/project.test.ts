import { describe, expect, it } from 'vitest'
import { projectTitle, sameProject, sanitizeProject, sanitizeZoomEdit } from './project'
import { DEFAULT_BACKGROUND_COLOR, defaultProjectFile } from './types'

describe('sanitizeProject', () => {
  it('returns defaults for empty or garbage input', () => {
    expect(sanitizeProject(undefined)).toEqual(defaultProjectFile())
    expect(sanitizeProject(null)).toEqual(defaultProjectFile())
    expect(sanitizeProject(42)).toEqual(defaultProjectFile())
    expect(sanitizeProject('nope')).toEqual(defaultProjectFile())
  })

  it('clamps out-of-range values and normalizes colors', () => {
    const p = sanitizeProject({
      background: { color: 'FF0000', paddingPx: -5, cornerRadiusPx: 9999, backdrop: 'solid' },
      zoomStrength: 17,
      cutSilences: false
    })
    expect(p.background.color).toBe('#ff0000')
    expect(p.background.paddingPx).toBe(0)
    expect(p.background.cornerRadiusPx).toBe(128)
    expect(p.background.backdrop).toBe('solid')
    expect(p.zoomStrength).toBe(2)
    expect(p.cutSilences).toBe(false)
  })

  it('replaces a bad color with the default and uses a wallpaper as default backdrop', () => {
    const p = sanitizeProject({ background: { color: 'red', paddingPx: 48, cornerRadiusPx: 24 } })
    expect(p.background.color).toBe(DEFAULT_BACKGROUND_COLOR)
    expect(p.background.backdrop).toBe('wallpaper')
  })

  it('drops unusable zoom edits and sanitizes the rest', () => {
    const p = sanitizeProject({
      zooms: [
        null,
        { id: '' },
        { id: 'auto-0', startSec: -3, endSec: 1e9, center: { x: NaN, y: 5 }, scale: 99, disabled: true },
        'junk'
      ]
    })
    expect(p.zooms).toHaveLength(1)
    const z = p.zooms[0]!
    expect(z.id).toBe('auto-0')
    expect(z.startSec).toBe(0)
    expect(z.scale).toBe(8)
    expect(z.disabled).toBe(true)
    expect(Number.isFinite(z.center.x)).toBe(true)
  })

  it('omits zoomStrength when it is the default 1', () => {
    expect(sanitizeProject({ zoomStrength: 1 }).zoomStrength).toBeUndefined()
    expect(sanitizeProject({ zoomStrength: 0.5 }).zoomStrength).toBe(0.5)
  })

  it('round-trips a default project unchanged', () => {
    expect(sanitizeProject(defaultProjectFile())).toEqual(defaultProjectFile())
  })
})

describe('sanitizeZoomEdit', () => {
  it('rejects non-objects and missing ids', () => {
    expect(sanitizeZoomEdit(null)).toBeNull()
    expect(sanitizeZoomEdit({})).toBeNull()
    expect(sanitizeZoomEdit({ id: 5 })).toBeNull()
  })
})

describe('sanitizeProject captions', () => {
  it('omits captions when absent or malformed', () => {
    expect(sanitizeProject({}).captions).toBeUndefined()
    expect(sanitizeProject({ captions: null }).captions).toBeUndefined()
    expect(sanitizeProject({ captions: { enabled: true } }).captions).toBeUndefined()
    expect(sanitizeProject({ captions: 'nope' }).captions).toBeUndefined()
  })

  it('keeps valid segments, sorts them, and defaults enabled to true', () => {
    const p = sanitizeProject({
      captions: {
        segments: [
          { id: 'b', startSec: 5, endSec: 6, text: 'later', words: null },
          { id: 'a', startSec: 1, endSec: 2, text: 'first', words: [{ text: 'first', startSec: 1, endSec: 1.5 }] }
        ]
      }
    })
    expect(p.captions?.enabled).toBe(true)
    expect(p.captions?.segments.map((s) => s.id)).toEqual(['a', 'b'])
    expect(p.captions?.segments[0]!.words).toHaveLength(1)
    expect(p.captions?.segments[1]!.words).toBeNull()
  })

  it('respects enabled: false', () => {
    const p = sanitizeProject({ captions: { enabled: false, segments: [] } })
    expect(p.captions?.enabled).toBe(false)
  })

  it('drops unusable segments and words, clamps the rest', () => {
    const p = sanitizeProject({
      captions: {
        enabled: true,
        segments: [
          null,
          { id: 'x', startSec: 'no', endSec: 2, text: 'bad start' },
          { id: 'y', startSec: 3, endSec: 3, text: 'zero length' },
          { id: 'z', startSec: -5, endSec: 1e9, text: 'T'.repeat(400), words: [{ text: '', startSec: 0, endSec: 1 }, { text: 'ok', startSec: 2, endSec: 1 }, 'junk', { text: 'fine', startSec: 0.5, endSec: 0.9 }] }
        ]
      }
    })
    const segs = p.captions?.segments ?? []
    expect(segs).toHaveLength(1)
    expect(segs[0]!.id).toBe('z')
    expect(segs[0]!.startSec).toBe(0)
    expect(segs[0]!.endSec).toBe(24 * 3600)
    expect(segs[0]!.text.length).toBe(300)
    expect(segs[0]!.words).toEqual([{ text: 'fine', startSec: 0.5, endSec: 0.9 }])
  })

  it('keeps empty text (user may be mid-edit) and generates missing ids', () => {
    const p = sanitizeProject({
      captions: { enabled: true, segments: [{ startSec: 1, endSec: 2, text: '' }] }
    })
    expect(p.captions?.segments).toHaveLength(1)
    expect(p.captions?.segments[0]!.id).toBe('cap-0')
    expect(p.captions?.segments[0]!.text).toBe('')
  })

  it('round-trips a project with captions unchanged', () => {
    const original = sanitizeProject({
      captions: {
        enabled: true,
        segments: [{ id: 'cap-0', startSec: 1, endSec: 2, text: 'hello', words: [{ text: 'hello', startSec: 1, endSec: 1.5 }] }]
      }
    })
    expect(sanitizeProject(original)).toEqual(original)
  })
})

describe('sanitizeProject webcamBubble', () => {
  it('omits webcamBubble when absent or malformed', () => {
    expect(sanitizeProject({}).webcamBubble).toBeUndefined()
    expect(sanitizeProject({ webcamBubble: null }).webcamBubble).toBeUndefined()
    expect(sanitizeProject({ webcamBubble: 'nope' }).webcamBubble).toBeUndefined()
  })

  it('defaults enabled to true and respects enabled: false', () => {
    expect(sanitizeProject({ webcamBubble: {} }).webcamBubble).toEqual({ enabled: true })
    expect(sanitizeProject({ webcamBubble: { enabled: false } }).webcamBubble).toEqual({ enabled: false })
    expect(sanitizeProject({ webcamBubble: { enabled: true } }).webcamBubble).toEqual({ enabled: true })
  })

  it('keeps comments that can be used, in order of time', () => {
    const { comments } = sanitizeProject({ comments: [
      { id: 'b', start: 9, end: 4, text: ' Later ', answer: ' ' }, { id: 'a', start: 2, end: 4, text: 'First', answer: 'Done', more: 1 }, { id: 'a', start: 3, text: 'same id' }, { id: 'c', start: 'x', text: 'no time' }, { id: 'd', start: 1, text: ' ' }, null
    ] })
    expect(comments).toEqual([{ id: 'a', start: 2, end: 4, text: 'First', answer: 'Done' }, { id: 'b', start: 9, text: 'Later' }])
    expect('comments' in sanitizeProject({ comments: [] })).toBe(false)
  })

  it('preserves untouched sub-structure references when given prev, and compares projects structurally', () => {
    const prev = sanitizeProject({
      title: '  Demo video  ',
      captions: {
        enabled: true,
        segments: [{ id: 'cap-0', startSec: 1, endSec: 2, text: 'hello', words: [{ text: 'hello', startSec: 1, endSec: 1.5 }] }]
      },
      zooms: [{ id: 'z1', startSec: 1, endSec: 3, center: { x: 100, y: 200 }, scale: 2, added: true }]
    })
    const edited = sanitizeProject({ ...prev, background: { ...prev.background, paddingPx: 80 } }, prev)
    expect(edited.captions).toBe(prev.captions)
    expect(edited.zooms).toBe(prev.zooms)
    expect(sameProject(prev, edited)).toBe(false)
    expect(sameProject(prev, sanitizeProject({ ...prev }, prev))).toBe(true)
    expect(projectTitle({ title: '  Demo video  ' })).toBe('Demo video')
    expect(projectTitle({ title: '   ' })).toBeNull()
    expect(projectTitle(null)).toBeNull()
  })
})
