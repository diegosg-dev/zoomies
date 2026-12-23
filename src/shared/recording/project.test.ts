import { describe, expect, it } from 'vitest'
import { sanitizeProject, sanitizeZoomEdit } from './project'
import { defaultProjectFile } from './types'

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

  it('replaces a bad color with the default and keeps blur as default backdrop', () => {
    const p = sanitizeProject({ background: { color: 'red', paddingPx: 48, cornerRadiusPx: 24 } })
    expect(p.background.color).toBe('#0f1115')
    expect(p.background.backdrop).toBe('blur')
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
