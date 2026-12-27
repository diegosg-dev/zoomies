import { describe, expect, it } from 'vitest'
import { formatTopics, linkParts, parseNote, parseTopics, shortUrlLabel, TOPIC_TEMPLATES, topicChapters, topicLinks, topicSnippets } from './topics'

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
  it('round-trips structured topics with formatTopics', () => {
    const sample = [
      { title: 'Intro', notes: ['say hello', '[Docs](https://example.com/docs)'] },
      { title: 'Demo', notes: ['`npm run dev`'] }
    ]
    expect(parseTopics(formatTopics(sample))).toEqual(sample)
  })
  it('has valid starter templates', () => {
    for (const tpl of TOPIC_TEMPLATES) {
      const parsed = parseTopics(tpl.text)
      expect(parsed.length).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('parseNote and material extraction', () => {
  it('recognizes standalone markdown links, labeled links, and bare URLs', () => {
    expect(parseNote('[Release notes](https://example.com/releases)')).toEqual({
      kind: 'link', label: 'Release notes', url: 'https://example.com/releases'
    })
    expect(parseNote('Docs: https://example.com/docs')).toEqual({
      kind: 'link', label: 'Docs', url: 'https://example.com/docs'
    })
    expect(parseNote('https://www.example.com/path/')).toEqual({
      kind: 'link', label: 'example.com/path', url: 'https://www.example.com/path/'
    })
    expect(shortUrlLabel('https://example.com/' + 'a'.repeat(60))).toHaveLength(48)
  })

  it('recognizes standalone snippets via backticks or copy: prefix', () => {
    expect(parseNote('`npm run build`')).toEqual({ kind: 'snippet', text: 'npm run build' })
    expect(parseNote('copy: git status -sb')).toEqual({ kind: 'snippet', text: 'git status -sb' })
  })

  it('parses inline links and snippets inside talking points', () => {
    expect(parseNote('run `npm test` and see [Guide](https://a.b/guide) or https://c.d')).toEqual({
      kind: 'point',
      parts: [
        { kind: 'text', text: 'run ' },
        { kind: 'snippet', text: 'npm test' },
        { kind: 'text', text: ' and see ' },
        { kind: 'link', label: 'Guide', url: 'https://a.b/guide' },
        { kind: 'text', text: ' or ' },
        { kind: 'link', label: 'c.d', url: 'https://c.d' }
      ]
    })
  })

  it('extracts unique links and snippets for HUD whitelisting', () => {
    const topic = {
      title: 'Demo',
      notes: [
        '[Docs](https://example.com/docs)',
        'mention https://example.com/docs and https://example.com/other',
        '`npm run dev`',
        'also run `npm run dev` or `npm test`'
      ]
    }
    expect(topicLinks(topic)).toEqual(['https://example.com/docs', 'https://example.com/other'])
    expect(topicSnippets(topic)).toEqual(['npm run dev', 'npm test'])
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
