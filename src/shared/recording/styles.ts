import { sanitizeProject } from './project'
import type { ProjectFile } from './types'

/** Everything that makes videos of one person look alike, and nothing about a single recording. */
export type StyleParts = Pick<ProjectFile, 'background' | 'aspect' | 'cursor' | 'webcamBubble' | 'motion' | 'zoomStrength' | 'captionSize' | 'audio'>

const KEYS = ['background', 'aspect', 'cursor', 'webcamBubble', 'motion', 'zoomStrength', 'captionSize', 'audio'] as const satisfies ReadonlyArray<keyof StyleParts>

export interface SavedStyle {
  name: string
  parts: StyleParts
}
export const MOST_STYLES = 30

export function styleOf(project: ProjectFile): StyleParts {
  const p = { ...project, captionSize: project.captions ? project.captions.size : project.captionSize }
  return Object.fromEntries(KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as StyleParts
}

/** What the style does not mention goes back to normal, or two videos of one style would not look alike. */
export function applyStyle(project: ProjectFile, parts: StyleParts): ProjectFile {
  const rest = Object.fromEntries(Object.entries(project).filter(([k]) => !(KEYS as readonly string[]).includes(k))) as unknown as ProjectFile
  const { size: _, ...captions } = project.captions ?? { enabled: true, segments: [] }
  return sanitizeProject({
    ...rest, ...parts,
    // which camera there is belongs to the recording, whether it is shown was a choice for that one video
    ...(parts.webcamBubble || project.webcamBubble ? { webcamBubble: { ...parts.webcamBubble, enabled: project.webcamBubble?.enabled !== false } } : {}),
    ...(project.captions ? { captions: { ...captions, ...(parts.captionSize ? { size: parts.captionSize } : {}) } } : {})
  })
}

export const sameStyle = (a: StyleParts, b: StyleParts): boolean => {
  // the picture of a background has another name in every recording
  const plain = (s: StyleParts): string => {
    const p = applyStyle({ version: 1, zooms: [], background: s.background }, s)
    const { image, ...background } = p.background
    return JSON.stringify({ ...styleOf(p), background: { ...background, image: !!image }, webcamBubble: { ...p.webcamBubble, enabled: true } })
  }
  return plain(a) === plain(b)
}

export function sanitizeStyles(v: unknown): SavedStyle[] {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one): SavedStyle[] => {
    const s = (typeof one === 'object' && one !== null ? one : {}) as Partial<SavedStyle>
    const name = typeof s.name === 'string' ? s.name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
    if (!name || seen.has(name) || typeof s.parts !== 'object' || s.parts === null) return []
    seen.add(name)
    return [{ name, parts: styleOf(sanitizeProject({ version: 1, zooms: [], ...s.parts })) }]
  }).slice(0, MOST_STYLES)
}
