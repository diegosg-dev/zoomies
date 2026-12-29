import type { ProjectFile, TimeRange } from '../recording/types'
import { mergeRanges } from './cuts'

/** YouTube and TikTok take longer ones, but no feed shows them as a short. */
export const LONGEST_SHORT_SEC = 180
export const SHORTEST_SHORT_SEC = 3

/**
 * The edits of a short that is made of these parts of a recording: vertical, with captions, and otherwise as the long
 * video is there, also in what is hidden. Comments, chapters and mistakes stay with the long one.
 */
export function shortOf(project: ProjectFile, parts: TimeRange[], title: string): ProjectFile {
  const { comments: _c, chapters: _h, mistakes: _m, ...rest } = project
  const all = mergeRanges(parts)
  const between = all.slice(1).map((p, i) => ({ start: all[i]!.end, end: p.start }))
  return {
    ...rest, title, aspect: '9:16', trim: { start: all[0]!.start, end: all.at(-1)!.end },
    cuts: mergeRanges([...(project.cuts ?? []), ...between]),
    ...(project.captions ? { captions: { ...project.captions, enabled: true } } : {})
  }
}
