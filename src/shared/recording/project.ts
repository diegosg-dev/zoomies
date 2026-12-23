import { DEFAULT_BACKGROUND_COLOR } from './types'
import type { BackgroundStyle, CaptionSegment, CaptionsSettings, CaptionWord, ProjectFile, ZoomEdit } from './types'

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

/** Sanitize one caption word; null when unusable. */
export function sanitizeCaptionWord(v: unknown): CaptionWord | null {
  if (typeof v !== 'object' || v === null) return null
  const w = v as Partial<CaptionWord>
  if (typeof w.text !== 'string') return null
  const text = w.text.slice(0, 40)
  if (text.trim().length === 0) return null
  const startSec = num(w.startSec, NaN, 0, 24 * 3600)
  const endSec = num(w.endSec, NaN, 0, 24 * 3600)
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null
  return { text, startSec, endSec }
}

/** Sanitize one caption segment; null when unusable. Empty text is kept (the user may be mid-edit). */
export function sanitizeCaptionSegment(v: unknown, index: number): CaptionSegment | null {
  if (typeof v !== 'object' || v === null) return null
  const s = v as Partial<CaptionSegment>
  if (typeof s.text !== 'string') return null
  const startSec = num(s.startSec, NaN, 0, 24 * 3600)
  const endSec = num(s.endSec, NaN, 0, 24 * 3600)
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null
  const words = Array.isArray(s.words)
    ? s.words.map(sanitizeCaptionWord).filter((w): w is CaptionWord => w !== null)
    : []
  return {
    id: typeof s.id === 'string' && s.id.length > 0 ? s.id : `cap-${index}`,
    startSec,
    endSec,
    text: s.text.slice(0, 300),
    words: words.length > 0 ? words.sort((a, b) => a.startSec - b.startSec) : null
  }
}

/** Sanitize the captions block; undefined when absent. Segments are sorted by start. */
export function sanitizeCaptions(v: unknown): CaptionsSettings | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const c = v as Partial<CaptionsSettings>
  if (!Array.isArray(c.segments)) return undefined
  const segments = c.segments
    .map(sanitizeCaptionSegment)
    .filter((s): s is CaptionSegment => s !== null)
    .sort((a, b) => a.startSec - b.startSec)
  return { enabled: c.enabled !== false, segments }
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
  const captions = sanitizeCaptions(p.captions)
  const webcamBubble =
    typeof p.webcamBubble === 'object' && p.webcamBubble !== null
      ? { enabled: (p.webcamBubble as { enabled?: unknown }).enabled !== false }
      : undefined
  return {
    version: 1,
    zooms,
    background: {
      color: normalizeHex(bg.color, DEFAULT_BACKGROUND_COLOR),
      paddingPx: num(bg.paddingPx, 48, 0, 256),
      cornerRadiusPx: num(bg.cornerRadiusPx, 20, 0, 128),
      backdrop: bg.backdrop === 'solid' || bg.backdrop === 'blur' ? bg.backdrop : 'gradient'
    },
    cutSilences: p.cutSilences === false ? false : true,
    ...(p.aspect === '9:16' ? { aspect: '9:16' as const } : {}),
    ...(strength !== 1 ? { zoomStrength: strength } : {}),
    ...(captions ? { captions } : {}),
    ...(webcamBubble ? { webcamBubble } : {})
  }
}
