import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import { sanitizeProject } from '../recording/project'
import { chapterLines, chapterMetadata, chapterProblem, finishedChapters } from './chapters'

const all = [{ at: 40, title: 'Setup' }, { at: 2, title: 'Hello' }, { at: 3700, title: 'The end' }]

describe('chapters', () => {
  it('follow the cuts, and the first begins at 0', () => {
    const cut = makeTimelineMap([{ start: 10, end: 30 }], 4000)
    expect(finishedChapters(all, cut, 4000).map((c) => Math.round(c.at))).toEqual([0, 20, 3680])
    expect(chapterLines(finishedChapters(all, null, 4000))).toBe('0:00 Hello\n0:40 Setup\n1:01:40 The end')
    expect(finishedChapters([{ at: 60, title: 'Later' }], null, 100)).toEqual([{ at: 0, title: 'Start' }, { at: 60, title: 'Later' }])
    expect(finishedChapters([], null, 100)).toEqual([])
  })
  it('leave out one that was cut out completely', () => {
    const cut = makeTimelineMap([{ start: 40, end: 80 }], 200)
    const titles = (chapters: typeof all): string[] => finishedChapters(chapters, cut, 200).map((c) => c.title)
    expect(titles([{ at: 0, title: 'A' }, { at: 45, title: 'B' }, { at: 80, title: 'C' }])).toEqual(['A', 'C'])
    expect(finishedChapters([{ at: 0, title: 'A' }, { at: 190, title: 'B' }], makeTimelineMap([{ start: 150, end: 200 }], 200), 200)).toHaveLength(1)
  })
  it('say when YouTube would not show them', () => {
    const at = (...s: number[]) => s.map((n) => ({ at: n, title: `T${n}` }))
    expect(chapterProblem(at(0, 20, 40), 60)).toBeNull()
    expect(chapterProblem([], 60)).toBeNull()
    expect(chapterProblem(at(0, 20), 60)).toContain('at least 3')
    expect(chapterProblem(at(0, 20, 55), 60)).toContain('"T55"')
  })
  it('are written into the file, whatever is in their names', () => {
    expect(chapterMetadata([{ at: 0, title: 'a=b; #1' }], 12.5)).toBe(';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=12500\ntitle=a\\=b\\; \\#1\n')
  })
  it('come clean out of project.json', () => {
    const dirty = { version: 1, chapters: [{ at: 9, title: ' B\n2 ' }, { at: 'x', title: 'no' }, { at: 3, title: 'A' }, { at: 5, title: '  ' }, null] }
    expect(sanitizeProject(dirty).chapters).toEqual([{ at: 3, title: 'A' }, { at: 9, title: 'B 2' }])
    expect(sanitizeProject({ version: 1, chapters: [] }).chapters).toBeUndefined()
  })
})
