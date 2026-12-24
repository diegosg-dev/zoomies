import { VIEWS, type ProjectFile, type SceneView, type TimeRange, type ViewRange } from '../recording/types'

/** Shorter than this, a view would be gone before the change to it is over. */
export const MIN_VIEW_SEC = 1

const EPS = 1e-3

/** What is left of the chosen views when a stretch is taken out of them. */
export function clearViews(views: ViewRange[], r: TimeRange): ViewRange[] {
  return views.flatMap((v) => {
    if (v.end <= r.start || v.start >= r.end) return [v]
    return [
      ...(r.start - v.start > EPS ? [{ ...v, end: r.start }] : []),
      ...(v.end - r.end > EPS ? [{ ...v, start: r.end }] : [])
    ]
  })
}

/** Choose a view for a stretch. It replaces what was chosen there and joins equal neighbours. */
export function addView(views: ViewRange[], added: ViewRange): ViewRange[] {
  const out: ViewRange[] = []
  for (const v of [...clearViews(views, added), added].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && last.view === v.view && v.start - last.end <= EPS) last.end = v.end
    else out.push({ ...v })
  }
  return out
}

/** Choose a view for a stretch of the recording; null leaves it to Zoomies again. */
export function setView(project: ProjectFile, range: TimeRange, view: SceneView | null): ProjectFile {
  const { start, end } = range
  const views = project.views ?? []
  return { ...project, views: view ? addView(views, { start, end, view }) : clearViews(views, { start, end }) }
}

/** One step along face, both, screen; the same view at the end. Without a choice so far it goes straight to the end. */
export function nextView(now: SceneView | null, towards: 'face' | 'screen'): SceneView {
  if (!now) return towards
  return VIEWS[VIEWS.indexOf(now) + (towards === 'face' ? -1 : 1)] ?? now
}
