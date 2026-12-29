import { MOST_VOLUME, type ProjectFile, type TimeRange, type VolumeRange } from '../recording/types'
import { clearRange } from './views'

export type SoundTrack = 'mic' | 'system'

/** shorter than this it is only a hole */
export const MIN_VOLUME_SEC = 0.1
/** From one loudness to the next, half of it before the edge and half after. At once, it would click. */
export const VOLUME_FADE_SEC = 0.06

const speaks = ({ mic, system }: VolumeRange): boolean => (mic ?? 1) !== 1 || (system ?? 1) !== 1
const sameSound = (a: VolumeRange, b: VolumeRange): boolean => (a.mic ?? 1) === (b.mic ?? 1) && (a.system ?? 1) === (b.system ?? 1)

/** It replaces what was chosen there, and joins equal neighbours. One that says nothing leaves the stretch as the rest of the video. */
export function addVolume(all: VolumeRange[], added: VolumeRange): VolumeRange[] {
  const out: VolumeRange[] = []
  for (const v of [...clearRange(all, added), ...(speaks(added) ? [added] : [])].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && sameSound(last, v) && v.start - last.end <= 1e-3) last.end = v.end
    else if (v.end - v.start >= MIN_VOLUME_SEC) {
      const { start, end, mic = 1, system = 1 } = v
      out.push({ start, end, ...(mic !== 1 ? { mic } : {}), ...(system !== 1 ? { system } : {}) })
    }
  }
  return out
}

/** Change the loudness of a stretch; the track that is not named keeps what was chosen for it. */
export function setVolume(project: ProjectFile, { start, end }: TimeRange, change: Partial<Record<SoundTrack, number>>): ProjectFile {
  const all = project.volumes ?? []
  const edges = [start, end, ...all.flatMap((v) => [v.start, v.end]).filter((t) => t > start && t < end)].sort((a, b) => a - b)
  let out = all
  for (let i = 0; i + 1 < edges.length; i++) {
    const [from, to] = [edges[i]!, edges[i + 1]!]
    if (to - from < 1e-3) continue
    const there = all.find((v) => v.start <= from + 1e-3 && v.end >= to - 1e-3)
    out = addVolume(out, { ...there, ...change, start: from, end: to })
  }
  return { ...project, volumes: out }
}

/** The stretches that say something about this track. */
const ofTrack = (all: readonly VolumeRange[] | undefined, track: SoundTrack): Array<TimeRange & { gain: number }> =>
  (all ?? []).flatMap((v) => (v[track] === undefined ? [] : [{ start: v.start, end: v.end, gain: Math.min(MOST_VOLUME, Math.max(0, v[track]))}]))

/** How loud a track is at a moment of the recording, times the loudness of the whole video. */
export function volumeAt(all: readonly VolumeRange[] | undefined, track: SoundTrack, t: number): number {
  if (!all || all.length === 0) return 1
  return ofTrack(all, track).reduce((sum, v) => sum + (v.gain - 1) * Math.min(1, Math.max(0, Math.min(t - v.start, v.end - t) / VOLUME_FADE_SEC + 0.5)), 1)
}

/** The same as a formula of FFmpeg, whose `t` is the time in seconds; null = always 1. */
export function volumeFormula(all: readonly VolumeRange[] | undefined, track: SoundTrack): string | null {
  const parts = ofTrack(all, track)
  if (parts.length === 0) return null
  const n = (v: number): string => String(Math.round(v * 1000) / 1000)
  const each = parts.map(({ start, end, gain }) => `${n(gain - 1)}*clip(min(t-${n(start)},${n(end)}-t)/${VOLUME_FADE_SEC}+0.5,0,1)`)
  // in groups: FFmpeg refuses a sum of more than about a hundred
  const groups = Array.from({ length: Math.ceil(each.length / 12) }, (_, i) => `(${each.slice(i * 12, i * 12 + 12).join('+')})`)
  return `1+${groups.join('+')}`
}
