import type { ProjectFile } from '../recording/types'
import type { RenderStyle, Rgb } from './frameRenderer'

const FALLBACK: Rgb = { r: 15, g: 17, b: 21 }

export function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return FALLBACK
  const n = parseInt(m[1]!, 16)
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

/** Map the editable project.json background onto renderer style overrides. */
export function styleFromProject(project: ProjectFile): Partial<RenderStyle> {
  const bg = project.background
  return {
    background: hexToRgb(bg.color),
    paddingPx: bg.paddingPx,
    cornerRadiusPx: bg.cornerRadiusPx,
    ...(bg.backdrop ? { backdrop: bg.backdrop } : {})
  }
}
