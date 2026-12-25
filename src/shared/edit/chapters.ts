import type { TimelineMap } from '../audio/silence'
import type { Chapter } from '../recording/types'

/** YouTube shows chapters only if there are this many, each this long, and the first begins at 0:00. */
const FEWEST = 3
const SHORTEST_SEC = 10
/** a first chapter that begins sooner than this is the beginning of the video */
const BEGINNING_SEC = 10

/** Chapters in seconds of the finished video. The first always begins at 0. */
export function finishedChapters(chapters: Chapter[], timeline: TimelineMap | null, durationSec: number): Chapter[] {
  const length = timeline?.durationNew ?? durationSec
  const out: Chapter[] = []
  for (const c of [...chapters].sort((a, b) => a.at - b.at)) {
    const at = timeline?.toNew(c.at) ?? c.at
    if (at >= length - 0.5) continue // all of it was cut out
    // everything between two of them was cut out: what is seen from here on is the later one
    if (out.length > 0 && at - out.at(-1)!.at < 0.5) out.pop()
    out.push({ at, title: c.title })
  }
  const [first] = out
  if (!first) return []
  if (first.at < BEGINNING_SEC) first.at = 0
  else out.unshift({ at: 0, title: 'Start' })
  return out
}

/** 1:02:03, as video sites read it */
const stamp = (sec: number): string => {
  const s = Math.floor(sec)
  const two = (n: number): string => String(n).padStart(2, '0')
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

/** The lines for the description of a video, which YouTube turns into chapters. */
export const chapterLines = (finished: Chapter[]): string => finished.map((c) => `${stamp(c.at)} ${c.title}`).join('\n')

/** Why YouTube would not show them; null = it will. */
export function chapterProblem(finished: Chapter[], lengthSec: number): string | null {
  if (finished.length === 0) return null
  if (finished.length < FEWEST) return `YouTube shows chapters only if there are at least ${FEWEST}`
  const short = finished.find((c, i) => (finished[i + 1]?.at ?? lengthSec) - c.at < SHORTEST_SEC)
  return short ? `YouTube wants every chapter to last ${SHORTEST_SEC} seconds, and "${short.title}" is shorter` : null
}

/** The same for the video file itself; players show them in their time bar. */
export function chapterMetadata(finished: Chapter[], lengthSec: number): string {
  const plain = (s: string): string => s.replace(/[=;#\\\n]/g, (c) => `\\${c}`)
  const ms = (sec: number): number => Math.round(sec * 1000)
  return [';FFMETADATA1', ...finished.map((c, i) =>
    `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${ms(c.at)}\nEND=${ms(finished[i + 1]?.at ?? lengthSec)}\ntitle=${plain(c.title)}`)].join('\n') + '\n'
}
