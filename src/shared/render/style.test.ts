import { describe, expect, it } from 'vitest'
import { defaultProjectFile } from '../recording/types'
import { gradientOf, hexToRgb, styleFromProject } from './style'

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

describe('gradientOf', () => {
  const light = (c: { r: number; g: number; b: number }): number => (Math.max(c.r, c.g, c.b) + Math.min(c.r, c.g, c.b)) / 2
  it('goes from a lighter to a darker neighbour of the color', () => {
    const c = hexToRgb('#5b5fd9')
    const { from, to } = gradientOf(c)
    expect(light(from)).toBeGreaterThan(light(c) + 15)
    expect(light(to)).toBeLessThan(light(c) - 30)
    expect(from.b).toBeGreaterThan(from.r) // still recognisably the chosen blue
  })
  it('stays grey for a grey', () => {
    const { from, to } = gradientOf({ r: 80, g: 80, b: 80 })
    for (const c of [from, to]) expect(Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)).toBeLessThanOrEqual(1)
  })
})
