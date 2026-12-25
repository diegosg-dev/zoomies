import { describe, expect, it } from 'vitest'
import { linkParts, parseTopics, topicChapters } from './topics'

describe('parseTopics', () => {
  it('takes lines as topics and what stands under them as notes', () => {
    expect(parseTopics('# Welcome\r\n\r\n2. The new editor\n  show the timeline\n- mention https://example.com\nhttps://example.com/docs\nGoodbye')).toEqual([
      { title: 'Welcome', notes: [] },
      { title: 'The new editor', notes: ['show the timeline', 'mention https://example.com', 'https://example.com/docs'] },
      { title: 'Goodbye', notes: [] }
    ])
  })
  it('understands a list of dashes', () => {
    expect(parseTopics('- One\n  - a note\n- Two')).toEqual([{ title: 'One', notes: ['a note'] }, { title: 'Two', notes: [] }])
  })
  it('is empty for nothing, and never too long', () => {
    expect(parseTopics(' \n\n')).toEqual([])
    expect(parseTopics('x\n'.repeat(500))).toHaveLength(100)
    expect(parseTopics('Only a year: 2026. Good')[0]!.title).toBe('Only a year: 2026. Good')
  })
  it('finds links', () => {
    expect(linkParts('see https://a.b/c?d=1 and https://e.f')).toEqual([
      { text: 'see ', link: false }, { text: 'https://a.b/c?d=1', link: true }, { text: ' and ', link: false }, { text: 'https://e.f', link: true }
    ])
  })
})

describe('topicChapters', () => {
  it('leaves out what was only passed, and joins a topic that was left by mistake', () => {
    expect(topicChapters([{ sec: 3, title: 'A' }, { sec: 20, title: 'B' }, { sec: 21, title: 'C' }, { sec: 40, title: 'D' }, { sec: 41, title: 'C' }, { sec: 60, title: 'D' }]))
      .toEqual([{ at: 3, title: 'A' }, { at: 21, title: 'C' }, { at: 60, title: 'D' }])
  })
  it('makes none of a single topic', () => {
    expect(topicChapters([{ sec: 0, title: 'A' }])).toEqual([])
  })
})
