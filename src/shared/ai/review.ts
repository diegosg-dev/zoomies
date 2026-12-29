import type { CutRange } from '../audio/silence'
import { saidTwice } from '../captions/takes'
import { chapterProblem, finishedChapters } from '../edit/chapters'
import { automaticCuts, effectiveTimeline } from '../edit/cuts'
import { bubbleAt } from '../planner/webcamBubble'
import type { RecordingMeta } from '../recording/io'
import { mistakeIsCut } from '../recorder/mistakes'
import type { CaptionWord, TimeRange } from '../recording/types'
import { appOutputSize, planScene, viewAt } from '../render/scenePlan'
import { badCuts } from './badCuts'

/**
 * Goes through the finished video and says what a careful editor would look at again. An AI program sees single
 * pictures and reads words; this finds the places worth its attention. Nothing here is certainly wrong.
 */

export interface Finding {
  /** seconds of the recording */
  at: number
  kind: 'mistake key' | 'said twice' | 'word cut' | 'cut' | 'sound without words' | 'long pause' | 'waiting' | 'out of the picture' | 'camera in the way' | 'camera' | 'beginning' | 'end' | 'chapters'
  what: string
}

export interface Review {
  findings: Finding[]
  /** how many more there are than are told */
  more: number
  /** the finished video as a viewer hears it; [time] = seconds of the recording where a new piece begins */
  reads: string
}

/** recorded sound, without pauses; null = not known */
export type Sounds = TimeRange[] | null

const MOST_OF_A_KIND = 12
/** the speech program is off by about this much */
const WORD_ROOM = 0.15
/** a sound without words has to be this long: shorter ones are breaths and clicks */
const SOUND_SEC = 0.45
const PAUSE_SEC = 2.5
/** this much of the picture's edge counts as outside of it */
const EDGE = 0.01
const EPS = 1e-3

const t = (v: number): string => `${Math.round(v * 100) / 100} s`
const span = (r: TimeRange): string => `${t(r.start)} to ${t(r.end)}`

/** What is left of ranges when others are taken out. Both sorted. */
function minus(from: TimeRange[], out: TimeRange[]): TimeRange[] {
  const left: TimeRange[] = []
  let first = 0
  for (const r of from) {
    let at = r.start
    while (first < out.length && out[first]!.end <= r.start) first++
    for (let i = first; i < out.length && out[i]!.start < r.end; i++) {
      if (out[i]!.start > at) left.push({ start: at, end: out[i]!.start })
      at = Math.max(at, out[i]!.end)
    }
    if (at < r.end) left.push({ start: at, end: r.end })
  }
  return left
}

export function reviewOf(meta: RecordingMeta, silences: CutRange[], sounds: Sounds = null, part: { from?: number; to?: number } = {}, waits: TimeRange[] = []): Review {
  const { manifest, project, events: { events } } = meta
  const { durationSec, shown = [] } = manifest
  const timeline = effectiveTimeline(silences, project, durationSec)
  // what goes by faster is seen but not heard
  const kept = (timeline?.kept ?? [{ start: 0, end: durationSec }]).filter((k) => !('rate' in k))
  const fast = timeline?.speeds ?? []
  const cuts = timeline?.cuts ?? []
  const inVideo = (at: number): boolean => {
    let lo = 0
    let hi = kept.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const k = kept[mid]!
      if (at < k.start - EPS) hi = mid - 1
      else if (at > k.end + EPS) lo = mid + 1
      else return true
    }
    return false
  }
  const found: Finding[] = []
  const say = (at: number, kind: Finding['kind'], what: string): void => void found.push({ at: Math.round(at * 100) / 100, kind, what })

  const words: CaptionWord[] = (project.captions?.segments ?? []).flatMap((s) => s.words ?? [{ text: s.text, startSec: s.startSec, endSec: s.endSec }]).sort((a, b) => a.startSec - b.startSec)
  const heard = words.filter((w) => inVideo((w.startSec + w.endSec) / 2))

  for (const at of project.mistakes ?? []) {
    if (inVideo(at - 0.3) && !mistakeIsCut(at, project)) say(at, 'mistake key', 'the user pressed the mistake key here, but the bad attempt before it is still in the video')
  }

  for (const { first, again } of saidTwice(heard)) say(first.start, 'said twice', `"${first.text}" (${span(first)}) comes again as "${again.text}" (${span(again)}); if it is a second take, keep the better one`)

  // the ends of silences lie in a pause by themselves; words are only known to about a tenth of a second
  const silent = new Set(automaticCuts(silences, { ...project, cutRepeats: false }).flatMap((c) => [c.start, c.end].map((e) => Math.round(e * 10))))
  for (const c of cuts) {
    for (const edge of [c.start, c.end]) {
      if (edge <= EPS || edge >= durationSec - EPS || silent.has(Math.round(edge * 10))) continue
      const w = words.find((x) => x.startSec < edge - 0.05 && x.endSec > edge + 0.05)
      if (w) say(edge, 'word cut', `the cut at ${t(edge)} goes through "${w.text}" (${t(w.startSec)} to ${t(w.endSec)})`)
    }
  }
  for (const what of badCuts(meta, project, silences, project.cuts ?? [], null)) say(what.at, 'cut', what.what)

  if (sounds && words.length > 0) {
    const spoken = words.map((w) => ({ start: w.startSec - WORD_ROOM, end: w.endSec + WORD_ROOM }))
    for (const s of minus(minus(sounds, spoken), timeline?.unheard ?? [])) {
      if (s.end - s.start >= SOUND_SEC) say(s.start, 'sound without words', `${span(s)}: something is heard that is no word: a cough, a laugh, an "um", a false start, or a noise`)
    }
  }
  for (let i = 0; i + 1 < heard.length; i++) {
    const gap = { start: heard[i]!.endSec, end: heard[i + 1]!.startSec }
    const left = minus(minus([gap], timeline?.unheard ?? []), shown).reduce((n, r) => n + r.end - r.start, 0)
    if (left >= PAUSE_SEC) say(gap.start, 'long pause', `nobody speaks for ${t(left)} of the finished video from here, and nothing is shown`)
  }

  for (const w of waits) say(w.start, 'waiting', `${span(w)}: nobody speaks, clicks or types for ${t(w.end - w.start)}; cut it, or if viewers should see it, let it go by faster with speeds`)

  const [first, last] = [heard[0], heard.at(-1)]
  const toNew = (at: number): number => timeline?.toNew(at) ?? at
  if (first && toNew(first.startSec) > 2) say(timeline?.kept[0]?.start ?? 0, 'beginning', `it takes ${t(toNew(first.startSec))} until the first word`)
  if (last && (timeline?.durationNew ?? durationSec) - toNew(last.endSec) > 4) say(last.endSec, 'end', `the video goes on for ${t((timeline?.durationNew ?? durationSec) - toNew(last.endSec))} after the last word`)

  // ---------- can viewers see what is done? ----------
  const camera = manifest.files.webcam !== null && project.webcamBubble?.enabled !== false
  const plan = planScene(meta, { out: appOutputSize(manifest.screen, project.aspect ?? '16:9'), aspect: project.aspect, webcam: camera ? { width: 1280, height: 720 } : null, timeline })
  for (const e of events) {
    if (e.type !== 'click' || !(inVideo(e.t) || fast.some((s) => e.t >= s.start && e.t <= s.end && !cuts.some((c) => e.t > c.start && e.t < c.end))) || e.x < 0 || e.y < 0 || e.x > manifest.screen.width || e.y > manifest.screen.height) continue
    const at = toNew(e.t)
    const who = plan.views?.stretches.find((v) => v.start <= at && at < v.end)?.view ?? 'screen'
    if (who === 'face') {
      say(e.t, 'out of the picture', 'there is a click while only the camera is seen')
      continue
    }
    if (who === 'side') continue // the picture beside the camera has a shape of its own
    const v = viewAt(plan, e.t)
    const [x, y] = [(e.x - v.x) / v.w, (e.y - v.y) / v.h]
    if (x < EDGE || y < EDGE || x > 1 - EDGE || y > 1 - EDGE) say(e.t, 'out of the picture', `the click at x ${Math.round(e.x)}, y ${Math.round(e.y)} is outside of what the zoom shows`)
    else if (plan.bubble) {
      const b = bubbleAt(plan.bubble, at)
      if (x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h) say(e.t, 'camera in the way', `the small camera covers the click at x ${Math.round(e.x)}, y ${Math.round(e.y)}; camera_moves can put it into another corner`)
    }
  }
  for (const { one: m, start, end } of plan.marks) {
    const at = (start + end) / 2
    const v = viewAt(plan, timeline?.toOld(at) ?? at)
    const covered = plan.views?.stretches.some((s) => s.view === 'face' && s.start <= start && s.end >= end)
    const [x, y] = [m.x + m.w / 2, m.y + m.h / 2]
    if (covered || x < v.x || y < v.y || x > v.x + v.w || y > v.y + v.h) say(m.start, 'out of the picture', `${m.id} marks a place that ${covered ? 'is not seen while only the camera is' : 'the zoom does not show'}`)
  }
  plan.views?.stretches.forEach((v, i, all) => {
    if (i > 0 && i < all.length - 1 && v.end - v.start < 1.5) say(timeline?.toOld(v.start + EPS) ?? v.start, 'camera', `the view "${v.view}" is only ${t(v.end - v.start)} long in the finished video`)
  })

  const problem = project.chapters?.length ? chapterProblem(finishedChapters(project.chapters, timeline, durationSec), timeline?.durationNew ?? durationSec) : null
  if (problem) say(0, 'chapters', problem)

  const { from = 0, to = Infinity } = part
  const counts = new Map<string, number>()
  const wanted = found.filter((f) => f.at >= from && f.at <= to).sort((a, b) => a.at - b.at)
  const findings = wanted.filter((f) => {
    const n = (counts.get(f.kind) ?? 0) + 1
    counts.set(f.kind, n)
    return n <= MOST_OF_A_KIND
  })

  // ---------- what it says ----------
  let reads = ''
  let before: CaptionWord | null = null
  let wordScan = 0
  for (const w of heard) {
    if (w.startSec < from || w.startSec > to) continue
    // only a cut that took words with it can break the sense
    let lost = false
    if (before) {
      const loT = before.endSec - EPS
      const hiT = w.startSec + EPS
      while (wordScan < words.length && words[wordScan]!.startSec < loT) wordScan++
      for (let i = wordScan; i < words.length && words[i]!.startSec <= hiT; i++) {
        const x = words[i]!
        if (x.endSec <= hiT && !inVideo((x.startSec + x.endSec) / 2)) {
          lost = true
          break
        }
      }
    }
    reads += `${!before || lost ? `${before ? '\n' : ''}[${t(w.startSec)}] ` : ' '}${w.text}`
    before = w
  }
  return { findings, more: wanted.length - findings.length, reads }
}
