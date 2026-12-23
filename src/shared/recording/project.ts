import type { BackgroundStyle, ProjectFile, ZoomEdit } from './types'

const HEX = /^#?([0-9a-fA-F]{6})$/

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback

const normalizeHex = (v: unknown, fallback: string): string => {
  if (typeof v !== 'string') return fallback
  const m = HEX.exec(v.trim())
  return m ? `#${m[1]!.toLowerCase()}` : fallback
}

/** Sanitize one zoom edit coming from disk or the UI; null when unusable. */
export function sanitizeZoomEdit(v: unknown): ZoomEdit | null {
  if (typeof v !== 'object' || v === null) return null
  const z = v as Partial<ZoomEdit>
  if (typeof z.id !== 'string' || z.id.length === 0) return null
  const center = z.center
  const cx = center && typeof center.x === 'number' && Number.isFinite(center.x) ? center.x : 0
  const cy = center && typeof center.y === 'number' && Number.isFinite(center.y) ? center.y : 0
  return {
    id: z.id,
    startSec: num(z.startSec, 0, 0, 24 * 3600),
    endSec: num(z.endSec, 0, 0, 24 * 3600),
    center: { x: cx, y: cy },
    scale: num(z.scale, 1, 1, 8),
    ...(z.disabled === true ? { disabled: true } : {})
  }
}

/**
 * Validate and clamp an untrusted project.json (disk or UI) into a safe
 * ProjectFile. Unknown fields are dropped, out-of-range values clamped, bad
 * colors replaced with the default. Never throws.
 */
export function sanitizeProject(input: unknown): ProjectFile {
  const p = (typeof input === 'object' && input !== null ? input : {}) as Partial<ProjectFile>
  const bg = (typeof p.background === 'object' && p.background !== null ? p.background : {}) as Partial<BackgroundStyle>
  const zooms = Array.isArray(p.zooms)
    ? p.zooms.map(sanitizeZoomEdit).filter((z): z is ZoomEdit => z !== null)
    : []
  const strength = num(p.zoomStrength, 1, 0, 2)
  return {
    version: 1,
    zooms,
    background: {
      color: normalizeHex(bg.color, '#0f1115'),
      paddingPx: num(bg.paddingPx, 48, 0, 256),
      cornerRadiusPx: num(bg.cornerRadiusPx, 24, 0, 128),
      backdrop: bg.backdrop === 'solid' ? 'solid' : 'blur'
    },
    cutSilences: p.cutSilences === false ? false : true,
    ...(strength !== 1 ? { zoomStrength: strength } : {})
  }
}
