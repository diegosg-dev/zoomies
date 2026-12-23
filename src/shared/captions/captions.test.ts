import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import { defaultProjectFile, type CaptionWord } from '../recording/types'
import {
  applyTranscription,
  captionStateAt,
  captionsToSrt,
  defaultGroupingOptions,
  groupWordsIntoSegments,
  wrapCaptionText,
  wrapCaptionWords,
  CAPTION_MAX_CHARS_PER_LINE
} from './captions'

const w = (text: string, startSec: number, endSec: number): CaptionWord => ({ text, startSec, endSec })

describe('groupWordsIntoSegments', () => {
  it('groups a short utterance into one segment with lead/tail and a stable id', () => {
    const segs = groupWordsIntoSegments([w('hello', 1.0, 1.3), w('world', 1.4, 1.8)], 10)
    expect(segs).toHaveLength(1)
    const s = segs[0]!
    expect(s.id).toBe('cap-0')
    expect(s.text).toBe('hello world')
    expect(s.startSec).toBeCloseTo(1.0 - defaultGroupingOptions().leadSec, 5)
    expect(s.endSec).toBeCloseTo(1.8 + defaultGroupingOptions().tailSec, 5)
    expect(s.words).toHaveLength(2)
  })

  it('starts a new caption with a new sentence and never shows two at once', () => {
    const texts = ['Creo', 'el', 'código.', 'Ahora', 'pulso', 'aquí']
    const segs = groupWordsIntoSegments(texts.map((text, i) => ({ text, startSec: 1 + i * 0.4, endSec: 1.4 + i * 0.4 })), 10)
    expect(segs.map((s) => s.text)).toEqual(['Creo el código.', 'Ahora pulso aquí'])
    expect(segs[0]!.endSec).toBeLessThanOrEqual(segs[1]!.startSec)
  })

  it('splits on a long pause', () => {
    const segs = groupWordsIntoSegments([w('one', 1, 1.3), w('two', 1.4, 1.7), w('three', 5, 5.3)], 10)
    expect(segs).toHaveLength(2)
    expect(segs[0]!.text).toBe('one two')
    expect(segs[1]!.text).toBe('three')
    expect(segs[1]!.id).toBe('cap-1')
  })

  it('splits before exceeding the word budget', () => {
    const words = Array.from({ length: 8 }, (_, i) => w(`w${i}`, i * 0.3, i * 0.3 + 0.2))
    const segs = groupWordsIntoSegments(words, 10)
    expect(segs.length).toBeGreaterThan(1)
    for (const s of segs) expect(s.words!.length).toBeLessThanOrEqual(defaultGroupingOptions().maxWordsPerSegment)
  })

  it('splits before exceeding the character budget', () => {
    const segs = groupWordsIntoSegments(
      [w('aa', 1, 1.2), w('bb', 1.3, 1.5), w('c'.repeat(45), 1.6, 2.0)],
      10
    )
    expect(segs).toHaveLength(2)
    expect(segs[1]!.text).toBe('c'.repeat(45))
  })

  it('splits before exceeding the duration budget', () => {
    const segs = groupWordsIntoSegments([w('a', 1, 1.2), w('b', 2.5, 2.7), w('c', 4.4, 4.6)], 10, {
      ...defaultGroupingOptions(),
      gapSec: 10,
      maxSegmentSec: 2
    })
    expect(segs.length).toBeGreaterThanOrEqual(2)
  })

  it('enforces a minimum segment duration, clamped to the recording', () => {
    const segs = groupWordsIntoSegments([w('hi', 9.9, 9.95)], 10)
    expect(segs).toHaveLength(1)
    expect(segs[0]!.endSec).toBeLessThanOrEqual(10)
    expect(segs[0]!.endSec - segs[0]!.startSec).toBeGreaterThanOrEqual(0.05)
    const early = groupWordsIntoSegments([w('hi', 0.5, 0.6)], 10)
    expect(early[0]!.endSec - early[0]!.startSec).toBeGreaterThanOrEqual(defaultGroupingOptions().minSegmentSec - 1e-9)
  })

  it('sorts unsorted input and skips empty words', () => {
    const segs = groupWordsIntoSegments([w('b', 2, 2.2), w(' ', 1, 1.1), w('a', 1, 1.2)], 10)
    expect(segs[0]!.text).toBe('a')
    expect(segs[1]!.text).toBe('b')
  })

  it('is deterministic', () => {
    const words = [w('a', 1, 1.2), w('b', 1.3, 1.5), w('c', 3, 3.2)]
    expect(groupWordsIntoSegments(words, 10)).toEqual(groupWordsIntoSegments(words, 10))
  })
})

describe('wrapCaptionWords / wrapCaptionText', () => {
  it('wraps words greedily at the fixed char width', () => {
    const lines = wrapCaptionWords([w('aaa', 0, 1), w('bbb', 1, 2), w('ccc', 2, 3)], 7)
    expect(lines).toHaveLength(2)
    expect(lines[0]!.text).toBe('aaa bbb')
    expect(lines[1]!.text).toBe('ccc')
    expect(lines[0]!.words[1]!.colStart).toBe(4)
    expect(lines[0]!.words[1]!.colEnd).toBe(7)
  })

  it('keeps overflow on the last line instead of truncating', () => {
    const long = 'x'.repeat(CAPTION_MAX_CHARS_PER_LINE + 10)
    const lines = wrapCaptionWords([w(long, 0, 1)])
    expect(lines).toHaveLength(1)
    expect(lines[0]!.text).toBe(long)
  })

  it('wraps hand-edited text without word timings', () => {
    const lines = wrapCaptionText('hello there world')
    expect(lines.map((l) => l.text).join(' ')).toBe('hello there world')
    expect(lines.every((l) => l.words.length === 0)).toBe(true)
  })
})

describe('captionStateAt', () => {
  const caps = {
    enabled: true,
    segments: groupWordsIntoSegments(
      [w('hello', 1.0, 1.3), w('world', 1.4, 1.8), w('again', 5.0, 5.4)],
      10
    )
  }

  it('returns null when disabled, absent, or between segments', () => {
    expect(captionStateAt(undefined, 1.5)).toBeNull()
    expect(captionStateAt({ enabled: false, segments: caps.segments }, 1.5)).toBeNull()
    expect(captionStateAt(caps, 0.5)).toBeNull()
    expect(captionStateAt(caps, 3)).toBeNull()
    expect(captionStateAt(caps, 9.9)).toBeNull()
  })

  it('returns the active segment with karaoke word highlighting', () => {
    const at = captionStateAt(caps, 1.45)!
    expect(at).not.toBeNull()
    expect(at.lines.map((l) => l.text).join(' ')).toBe('hello world')
    // at 1.45 the second word has started -> it is the active one
    expect(at.activeWord).not.toBeNull()
    const active = at.lines[at.activeWord!.line]!.words[at.activeWord!.word]!
    expect(active.text).toBe('world')
  })

  it('keeps the previous word lit during a gap and highlights nothing before the first word', () => {
    const during = captionStateAt(caps, 1.35)!
    expect(during.activeWord).not.toBeNull()
    expect(during.lines[during.activeWord!.line]!.words[during.activeWord!.word]!.text).toBe('hello')
    const before = captionStateAt(caps, caps.segments[0]!.startSec + 0.01)!
    expect(before.activeWord).toBeNull()
  })

  it('finds later segments (binary search over sorted segments)', () => {
    const at = captionStateAt(caps, 5.2)!
    expect(at.lines.map((l) => l.text).join(' ')).toBe('again')
  })

  it('renders edited segments (words null) without highlighting', () => {
    const edited = {
      enabled: true,
      segments: [{ id: 'cap-0', startSec: 1, endSec: 3, text: 'hand edited text', words: null }]
    }
    const at = captionStateAt(edited, 2)!
    expect(at.lines.map((l) => l.text).join(' ')).toBe('hand edited text')
    expect(at.activeWord).toBeNull()
  })

  it('returns null for an empty-text segment', () => {
    const empty = { enabled: true, segments: [{ id: 'cap-0', startSec: 1, endSec: 3, text: '  ', words: null }] }
    expect(captionStateAt(empty, 2)).toBeNull()
  })
})

describe('captionsToSrt', () => {
  const segs = groupWordsIntoSegments([w('hello', 1.0, 1.3), w('world', 1.4, 1.8), w('bye', 5.0, 5.4)], 10)

  it('formats standard SRT blocks with sequential indexes', () => {
    const srt = captionsToSrt(segs)
    const blocks = srt.trim().split('\n\n')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!).toContain('1\n00:00:00,920 --> 00:00:02,150\nhello world')
    expect(blocks[1]!).toContain('2\n00:00:04,920 --> 00:00:05,820\nbye')
    expect(srt.endsWith('\n')).toBe(true)
  })

  it('maps times through the silence-cut timeline', () => {
    // cut [2.5, 4.5): the second segment (5.0-5.75 old) moves 2 s earlier
    const timeline = makeTimelineMap([{ start: 2.5, end: 4.5 }], 10)
    const srt = captionsToSrt(segs, timeline.toNew)
    const blocks = srt.trim().split('\n\n')
    expect(blocks[1]!).toContain('00:00:02,920 --> 00:00:03,820')
    // first segment is before the cut: unchanged
    expect(blocks[0]!).toContain('00:00:00,920 --> 00:00:02,150')
  })

  it('skips segments a cut removed entirely and empty texts', () => {
    const timeline = makeTimelineMap([{ start: 0.5, end: 6 }], 10)
    const srt = captionsToSrt(segs, timeline.toNew)
    expect(srt).toBe('')
    const withEmpty = [...segs, { id: 'cap-x', startSec: 7, endSec: 8, text: '   ', words: null }]
    expect(captionsToSrt(withEmpty).trim().split('\n\n')).toHaveLength(2)
  })
})

describe('applyTranscription', () => {
  it('returns a new project with enabled captions and leaves the input untouched', () => {
    const project = defaultProjectFile()
    const next = applyTranscription(project, [w('hi', 1, 1.3)], 10)
    expect(next.captions?.enabled).toBe(true)
    expect(next.captions?.segments).toHaveLength(1)
    expect(project.captions).toBeUndefined()
    expect(next.zooms).toBe(project.zooms)
  })
})

describe('ends of sentences', () => {
  it('does not leave the last word of a sentence alone', () => {
    const words = 'I will show you how to add products'.split(' ').slice(0, 7).map((text, i) => ({ text, startSec: i * 0.3, endSec: i * 0.3 + 0.25 }))
    expect(groupWordsIntoSegments(words, 10).map((s) => s.text)).toEqual(['I will show you how', 'to add'])
  })
  it('leaves a word alone that was said alone', () => {
    const words = [...'one two three four'.split(' ').map((text, i) => ({ text, startSec: i * 0.3, endSec: i * 0.3 + 0.25 })), { text: 'Done', startSec: 5, endSec: 5.3 }]
    expect(groupWordsIntoSegments(words, 10).map((s) => s.text)).toEqual(['one two three four', 'Done'])
  })
})
