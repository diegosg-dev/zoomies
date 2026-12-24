import { describe, expect, it } from 'vitest'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { EXAMPLES, guideFor } from './guide'

describe('the guide for AI programs', () => {
  it.each(Object.entries(EXAMPLES))('shows an example that Zoomies takes as it is: %s', (_name, example) => {
    const written = { ...defaultProjectFile(), ...example }
    expect(sanitizeProject(written)).toEqual(written)
  })

  it('contains every example, and the program that takes pictures', () => {
    const guide = guideFor('C:\\ffmpeg.exe')
    const shown = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]!) as unknown)
    expect(shown).toEqual(Object.values(EXAMPLES))
    expect(guide).toContain('"C:\\ffmpeg.exe" -ss 42')
  })
})
