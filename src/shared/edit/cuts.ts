import { makeTimelineMap, quantizeCutsToFrameGrid, type CutRange, type TimelineMap } from '../audio/silence'
import { effectiveSpeeds } from './speeds'
import type { ProjectFile, TimeRange } from '../recording/types'

/** Cuts snap to this grid, which is a whole number of frames at 30 and 60 fps. */
export const CUT_GRID_FPS = 30
/** Whatever is edited, at least this much video is left. */
export const MIN_VIDEO_SEC = 0.5

const overlaps = (a: TimeRange, b: TimeRange): boolean => a.start < b.end && b.start < a.end

/** Join overlapping and touching ranges; the result is sorted. */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  const out: TimeRange[] = []
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end + 1e-6) last.end = Math.max(last.end, r.end)
    else out.push({ ...r })
  }
  return out
}

/** Take a part out of ranges. */
export const subtractRange = (ranges: TimeRange[], r: TimeRange): TimeRange[] =>
  ranges.flatMap((c) => (c.start < r.end - 1e-3 && r.start < c.end - 1e-3
    ? [{ start: c.start, end: r.start }, { start: r.end, end: c.end }].filter((p) => p.end - p.start > 1e-3)
    : [c]))

/** The part of the recording that is used, valid for this length. */
export function trimOf(project: ProjectFile, durationSec: number): TimeRange {
  const start = Math.min(Math.max(0, project.trim?.start ?? 0), durationSec)
  const end = Math.min(project.trim?.end ?? durationSec, durationSec)
  return end - start >= MIN_VIDEO_SEC ? { start, end } : { start: 0, end: durationSec }
}

/** What Zoomies cuts by itself: pauses, and what was said again. `keep` is not looked at yet. */
export const automaticCuts = (silences: CutRange[], project: ProjectFile): CutRange[] => [
  ...(project.cutSilences === false ? [] : silences),
  ...(project.cutRepeats === false ? [] : (project.captions?.repeats ?? []))
]

/** The automatic cuts the user did not take back. What goes by faster is there to be seen, so no pause is cut out of it. */
export const activeCuts = (silences: CutRange[], project: ProjectFile): CutRange[] => {
  const cuts = automaticCuts(silences, project).filter((c) => !(project.keep ?? []).some((k) => overlaps(c, k)))
  return project.speeds?.length ? effectiveSpeeds(project, Infinity).reduce<CutRange[]>(subtractRange, cuts) : cuts
}

/**
 * Everything that is left out of the video, in original time: the ends that
 * were trimmed, ranges removed by hand, silences, and what was said again. Preview, timeline and
 * export all use this one answer.
 */
export function effectiveCuts(silences: CutRange[], project: ProjectFile, durationSec: number): CutRange[] {
  const trim = trimOf(project, durationSec)
  const ends = [
    { start: 0, end: trim.start },
    { start: trim.end, end: durationSec }
  ].filter((r) => r.end > r.start)
  const all = mergeRanges([...ends, ...(project.cuts ?? []), ...activeCuts(silences, project)])
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(durationSec, r.end) }))
    .filter((r) => r.end > r.start)
  const left = durationSec - all.reduce((a, c) => a + c.end - c.start, 0)
  const cuts = left >= MIN_VIDEO_SEC ? all : mergeRanges(ends)
  const snapped = quantizeCutsToFrameGrid(cuts, CUT_GRID_FPS)
  // the last frame grid step may lie beyond the end
  return snapped.map((c) => ({ start: c.start, end: Math.min(c.end, durationSec) })).filter((c) => c.end > c.start)
}

export function effectiveTimeline(silences: CutRange[], project: ProjectFile, durationSec: number): TimelineMap | null {
  const cuts = effectiveCuts(silences, project, durationSec)
  const speeds = effectiveSpeeds(project, durationSec)
  return cuts.length > 0 || speeds.length > 0 ? makeTimelineMap(cuts, durationSec, speeds) : null
}

/** Where it goes on after the next cut, seen from moment `t` of the recording; null = no more cuts. */
export function nextStart(timeline: TimelineMap | null, t: number): number | null {
  if (!timeline) return null
  const kept = timeline.kept
  const target = t + 1e-6
  let lo = 0
  let hi = kept.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (kept[mid]!.start > target) hi = mid
    else lo = mid + 1
  }
  // where only the speed changes, nothing is left out
  while (lo > 0 && lo < kept.length && kept[lo]!.start - kept[lo - 1]!.end < 1e-6) lo++
  return lo < kept.length ? kept[lo]!.start : null
}

/** Remove a range by hand. */
export const addCut = (project: ProjectFile, r: TimeRange): ProjectFile => ({
  ...project,
  cuts: mergeRanges([...(project.cuts ?? []), r])
})

/** Bring back all of a range that is left out, whether by hand, automatically or both. */
export function restoreRange(project: ProjectFile, silences: CutRange[], range: TimeRange): ProjectFile {
  // the range on the timeline is snapped to frames, so compare middles, not ends
  const inside = (r: TimeRange): boolean => {
    const middle = (r.start + r.end) / 2
    return middle >= range.start && middle <= range.end
  }
  return {
    ...project,
    cuts: (project.cuts ?? []).filter((c) => !inside(c)),
    keep: mergeRanges([...(project.keep ?? []), ...activeCuts(silences, project).filter(inside)])
  }
}
