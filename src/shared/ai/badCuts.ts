import type { CutRange } from '../audio/silence'
import { effectiveTimeline, trimOf } from '../edit/cuts'
import { zoomBlocks } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import type { ProjectFile, TimeRange } from '../recording/types'

export interface BadCut {
  /** number of the cut; null = it is about a zoom */
  cut: number | null
  /** seconds of the recording */
  at: number
  what: string
}

const EPS = 1e-3
const t = (v: number): string => `${Math.round(v * 100) / 100} s`
const span = (r: TimeRange): string => `${t(r.start)} to ${t(r.end)}`

/** The pointer may be this much further at the other side of a cut, in shares of the screen's width. */
const JUMP = 0.2
/** A zoom shorter than this in the finished video is only a twitch. */
const TWITCH_SEC = 1

/**
 * What a viewer would notice about cuts, and a program that only reads would not: something being
 * shown breaks off, the pointer jumps, or next to nothing is left of a zoom. `before`: only zooms that
 * were longer in it are told; null = all of them.
 */
export function badCuts(meta: RecordingMeta, project: ProjectFile, silences: CutRange[], asked: TimeRange[], before: ProjectFile | null): BadCut[] {
  const { durationSec, screen, shown = [] } = meta.manifest
  const found: BadCut[] = []
  const moves = meta.events.events.flatMap((e) => ('x' in e ? [e] : [])).sort((a, b) => a.t - b.t)
  const pointerAt = (at: number) => {
    if (moves.length === 0) return undefined
    let lo = 0
    let hi = moves.length
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (moves[mid]!.t <= at) lo = mid
      else hi = mid
    }
    return moves[lo]
  }
  const trim = trimOf(project, durationSec)
  asked.forEach((c, i) => {
    const inside = (at: number) => (at > trim.start + EPS && at < trim.end - EPS ? shown.find((s) => s.start < at - 0.1 && s.end > at + 0.1) : undefined)
    const broken = [...new Set([inside(c.start), inside(c.end)].filter((s) => s !== undefined))]
    for (const s of broken) found.push({ cut: i, at: c.start, what: `something is being shown from ${span(s)}, and this cut breaks into it` })
    if (c.start <= trim.start + EPS || c.end >= trim.end - EPS || project.cursor?.hidden) return // nothing to compare it with
    const [a, b] = [pointerAt(c.start), pointerAt(c.end)]
    const far = a && b ? Math.round(Math.hypot(a.x - b.x, a.y - b.y)) : 0
    if (far > screen.width * JUMP) found.push({ cut: i, at: c.start, what: `the pointer jumps ${far} pixels there` })
  })
  const lengths = (of: ProjectFile): Map<string, { sec: number; at: number }> => {
    const timeline = effectiveTimeline(silences, of, durationSec)
    const toNew = (at: number): number => timeline?.toNew(at) ?? at
    return new Map(zoomBlocks({ ...meta, project: of }).filter((z) => !z.disabled).map((z) => [z.id, { sec: toNew(z.endSec) - toNew(z.startSec), at: z.startSec }]))
  }
  const were = before && lengths(before)
  for (const [id, now] of lengths(project)) {
    // one that is gone completely went with what it showed
    if (now.sec > 0.05 && now.sec < TWITCH_SEC && (were?.get(id)?.sec ?? Infinity) >= TWITCH_SEC) found.push({ cut: null, at: now.at, what: `zoom ${id} is only ${t(now.sec)} long in the finished video now; remove it, or cut elsewhere` })
  }
  return found
}
