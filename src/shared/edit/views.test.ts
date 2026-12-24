import { describe, expect, it } from 'vitest'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { setView } from './views'

const empty = defaultProjectFile()

describe('setView', () => {
  it('replaces what was chosen there and keeps the rest', () => {
    const p = setView(setView(empty, { start: 2, end: 10 }, 'face'), { start: 4, end: 6 }, 'side')
    expect(p.views).toEqual([{ start: 2, end: 4, view: 'face' }, { start: 4, end: 6, view: 'side' }, { start: 6, end: 10, view: 'face' }])
  })

  it('joins equal neighbours and gives a stretch back to Zoomies', () => {
    const p = setView(setView(empty, { start: 2, end: 5 }, 'face'), { start: 5, end: 9 }, 'face')
    expect(p.views).toEqual([{ start: 2, end: 9, view: 'face' }])
    expect(setView(p, { start: 0, end: 4 }, null).views).toEqual([{ start: 4, end: 9, view: 'face' }])
  })
})

describe('views in a project file', () => {
  it('are kept, and unusable ones dropped', () => {
    const p = sanitizeProject({
      ...empty, autoViews: true,
      views: [{ start: 5, end: 8, view: 'face' }, { start: 1, end: 6, view: 'side', more: 1 }, { start: 4, end: 2, view: 'face' }, { start: 9, end: 10, view: 'upside down' }, null, 7]
    })
    expect(p.autoViews).toBe(true)
    expect(p.views).toEqual([{ start: 1, end: 6, view: 'side' }, { start: 6, end: 8, view: 'face' }])
    expect(sanitizeProject(JSON.parse(JSON.stringify(p)))).toEqual(p)
  })

  it('are absent from a project that never had any', () => {
    expect(sanitizeProject(empty)).not.toHaveProperty('views')
    expect(sanitizeProject(empty)).not.toHaveProperty('autoViews')
  })
})
