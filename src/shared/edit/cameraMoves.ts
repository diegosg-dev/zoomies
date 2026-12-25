import type { CameraMove, ProjectFile, TimeRange } from '../recording/types'
import { clearRange } from './views'

/** Shorter than this it would be on its way back before it has arrived. */
export const MIN_CAMERA_SEC = 1

/** whether it says anything at all */
const speaks = ({ corner, size, hidden, closer }: CameraMove): boolean => corner !== undefined || size !== undefined || hidden === true || (closer ?? 1) !== 1
const sameLook = ({ start: _s, end: _e, ...a }: CameraMove, { start: _t, end: _f, ...b }: CameraMove): boolean => {
  const parts = (m: Omit<CameraMove, 'start' | 'end'>): string => JSON.stringify([m.corner, m.size, m.hidden === true, m.closer ?? 1, m.aim])
  return parts(a) === parts(b)
}

/** It replaces what was chosen there, and joins equal neighbours. One that says nothing leaves the stretch as the rest of the video. */
export function addCameraMove(moves: CameraMove[], added: CameraMove): CameraMove[] {
  const out: CameraMove[] = []
  for (const m of [...clearRange(moves, added), ...(speaks(added) ? [added] : [])].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && sameLook(last, m) && m.start - last.end <= 1e-3) last.end = m.end
    else out.push({ ...m })
  }
  return out
}

/** Change something about the camera for a stretch; what was chosen there before and is not named stays. */
export function changeCamera(project: ProjectFile, { start, end }: TimeRange, change: Omit<CameraMove, 'start' | 'end'>): ProjectFile {
  const moves = project.cameraMoves ?? []
  const edges = [start, end, ...moves.flatMap((m) => [m.start, m.end]).filter((t) => t > start && t < end)].sort((a, b) => a - b)
  let out = moves
  for (let i = 0; i + 1 < edges.length; i++) {
    const [from, to] = [edges[i]!, edges[i + 1]!]
    if (to - from < 1e-3) continue
    const there = moves.find((m) => m.start <= from + 1e-3 && m.end >= to - 1e-3)
    out = addCameraMove(out, { ...there, ...change, start: from, end: to })
  }
  return { ...project, cameraMoves: out }
}

/** The whole stretch as in the rest of the video again. */
export const resetCamera = (project: ProjectFile, range: TimeRange): ProjectFile => ({ ...project, cameraMoves: clearRange(project.cameraMoves ?? [], range) })
