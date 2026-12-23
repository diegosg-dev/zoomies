import { describe, expect, it } from 'vitest'
import { defaultProjectFile } from '../recording/types'
import { hexToRgb, styleFromProject } from './style'

describe('hexToRgb', () => {
  it('parses #rrggbb', () => {
    expect(hexToRgb('#0f1115')).toEqual({ r: 15, g: 17, b: 21 })
    expect(hexToRgb('ff8800')).toEqual({ r: 255, g: 136, b: 0 })
  })

  it('falls back on invalid input', () => {
    expect(hexToRgb('not-a-color')).toEqual({ r: 15, g: 17, b: 21 })
    expect(hexToRgb('#12345')).toEqual({ r: 15, g: 17, b: 21 })
  })
})

describe('styleFromProject', () => {
  it('maps the editable project background onto renderer style', () => {
    const project = defaultProjectFile()
    project.background = { color: '#223344', paddingPx: 32, cornerRadiusPx: 16, backdrop: 'solid' }
    expect(styleFromProject(project)).toEqual({
      background: { r: 34, g: 51, b: 68 },
      paddingPx: 32,
      cornerRadiusPx: 16,
      backdrop: 'solid'
    })
  })

  it('omits backdrop when the project does not set it', () => {
    const project = defaultProjectFile()
    delete project.background.backdrop
    expect(styleFromProject(project).backdrop).toBeUndefined()
  })
})
