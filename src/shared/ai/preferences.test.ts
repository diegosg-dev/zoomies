import { describe, expect, it } from 'vitest'
import { changePreferences, MOST_PREFERENCES, nextId, preferencesFrom, sanitizePreferences } from './preferences'

const two = [{ id: 'like-1', text: 'Calm zooms' }, { id: 'like-3', text: 'No music', by: 'Claude Code' }]

describe('what the user likes', () => {
  it('takes over the text of older versions without losing anything', () => {
    expect(preferencesFrom('Never cut my greeting.\n\n  Zoom at most twice. ')).toEqual([{ id: 'like-1', text: 'Never cut my greeting.' }, { id: 'like-2', text: 'Zoom at most twice.' }])
    expect(preferencesFrom(' \n')).toEqual([])
    const many = preferencesFrom(Array.from({ length: 100 }, (_, i) => `w${i}`).join('\n'))
    expect(many).toHaveLength(1)
    expect(many[0]!.text).toContain('w99')
  })
  it('drops what it cannot use', () => {
    expect(sanitizePreferences([two[0], { ...two[0], text: 'same id' }, { id: 'x', text: ' ' }, null, { id: '../x', text: 'a' }])).toEqual([two[0]])
    expect(sanitizePreferences('x')).toEqual([])
    expect(nextId(two)).toBe('like-4')
  })
  it('adds, changes and removes, all of it or nothing', () => {
    const { all, did } = changePreferences(two, { remove: ['like-3'], change: [{ id: 'like-1', text: 'Quick zooms' }], add: ['Quick zooms!', 'Chapters'] }, 'Claude Code')
    expect(all).toEqual([{ id: 'like-1', text: 'Quick zooms', by: 'Claude Code' }, { id: 'like-2', text: 'Chapters', by: 'Claude Code' }])
    expect(did).toEqual(['forgot “No music”', 'changed “Calm zooms” to “Quick zooms”', 'noted “Chapters”'])
    expect(() => changePreferences(two, { add: ['x'], change: [{ id: 'like-1', text: ' ' }] }, 'X')).toThrow('needs a text')
    expect(() => changePreferences(two, { add: Array.from({ length: MOST_PREFERENCES }, (_, i) => `w${i}`) }, 'X')).toThrow('there is room for')
  })
})
