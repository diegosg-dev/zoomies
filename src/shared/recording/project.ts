import { ASPECTS, BACKDROPS, CORNERS, DEFAULT_BACKGROUND_COLOR, DEFAULT_MARK_COLOR, DEFAULT_WALLPAPER, FACE_AT, MARK_KINDS, MOST_CLOSER, MOST_COMMENT, MOST_EARLIER_SEC, MOST_RATE, MOST_TEXT_ON_TOP, MOST_VOLUME, NORMAL_STAY_SEC, TEXT_AT, TEXT_LOOKS, VIEWS, ZOOM_SPEEDS } from './types'
import { takeFile } from '../audio/narration'
import { addCameraMove } from '../edit/cameraMoves'
import { addSpeed } from '../edit/speeds'
import { addView } from '../edit/views'
import { addVolume } from '../edit/volumes'
import type { BackgroundStyle, CameraMove, CaptionSegment, Chapter, CaptionsSettings, CaptionWord, HiddenArea, Mark, MotionSettings, Overlay, ProjectFile, SpeedRange, TextOnTop, TimeRange, VideoComment, ViewRange, VolumeRange, WebcamStyle, ZoomEdit } from './types'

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
    ...(z.disabled === true ? { disabled: true } : {}),
    ...(z.added === true ? { added: true } : {}),
    ...(z.moved === true ? { moved: true } : {}),
    ...(z.still === true ? { still: true } : {}),
    ...(z.instant === true ? { instant: true } : {}),
    ...(z.glass === true ? { glass: true } : {})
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
  return { enabled: c.enabled !== false, segments, ...filled('repeats', ranges(c.repeats)), ...option('size', c.size, 0.6, 1.8) }
}

const DAY = 24 * 3600

const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined => all.find((x) => x === v)

/** An optional number: absent when unusable or when it is the normal value. */
const option = <K extends string>(key: K, v: unknown, lo: number, hi: number, normal = 1): { [P in K]?: number } => {
  const n = num(v, normal, lo, hi)
  return (n === normal ? {} : { [key]: n }) as { [P in K]?: number }
}

export function sanitizeMotion(v: unknown): MotionSettings {
  const m = (typeof v === 'object' && v !== null ? v : {}) as Partial<MotionSettings>
  const speed = oneOf(m.speed, ZOOM_SPEEDS)
  return {
    ...(speed && speed !== 'normal' ? { speed } : {}),
    ...option('blur', m.blur, 0, 2),
    ...option('leadSec', m.leadSec, 0, 1.5, 0),
    ...option('staySec', m.staySec, 0.5, 6, NORMAL_STAY_SEC)
  }
}

const range = (v: unknown): TimeRange | null => {
  const r = (typeof v === 'object' && v !== null ? v : {}) as Partial<TimeRange>
  const start = num(r.start, NaN, 0, DAY)
  const end = num(r.end, NaN, 0, DAY)
  return end > start ? { start, end } : null
}

const ranges = (v: unknown): TimeRange[] =>
  (Array.isArray(v) ? v.map(range).filter((r): r is TimeRange => r !== null) : []).sort((a, b) => a.start - b.start)

const views = (v: unknown): ViewRange[] =>
  (Array.isArray(v) ? v : []).reduce<ViewRange[]>((all, one) => {
    const r = range(one)
    const view = oneOf((one as Partial<ViewRange> | null)?.view, VIEWS)
    return r && view ? addView(all, { ...r, view }) : all
  }, [])

const cameraMoves = (v: unknown): CameraMove[] =>
  (Array.isArray(v) ? v : []).reduce<CameraMove[]>((all, one) => {
    const r = range(one)
    if (!r) return all
    const m = one as Partial<CameraMove>
    const corner = oneOf(m.corner, CORNERS)
    // the normal size is a choice here, when the rest of the video has another one
    const size = typeof m.size === 'number' && Number.isFinite(m.size) ? { size: num(m.size, 1, 0.5, 2) } : {}
    const closer = option('closer', m.closer, 1, MOST_CLOSER)
    const aim = closer.closer !== undefined && m.aim ? { aim: { x: num(m.aim.x, FACE_AT.x, 0, 1), y: num(m.aim.y, FACE_AT.y, 0, 1) } } : {}
    return addCameraMove(all, { ...r, ...(corner ? { corner } : {}), ...size, ...(m.hidden === true ? { hidden: true } : {}), ...closer, ...aim })
  }, [])

const MOST_OVERLAYS = 200
const overlays = (v: unknown): Overlay[] =>
  (Array.isArray(v) ? v : []).flatMap((one): Overlay[] => {
    const o = (typeof one === 'object' && one !== null ? one : {}) as Partial<Overlay>
    const r = range(one)
    const file = fileName(o.file)
    const [width, height] = [num(o.width, 0, 0, 20000), num(o.height, 0, 0, 20000)]
    if (!r || !file || !width || !height || typeof o.id !== 'string' || !o.id) return []
    const p = o.place
    const lengthSec = num(o.lengthSec, 0, 0, DAY)
    return [{
      id: o.id, ...r, file, kind: o.kind === 'video' ? 'video' : 'image', width, height,
      ...(lengthSec > 0 ? { lengthSec } : {}), ...(o.transparent === true ? { transparent: true } : {}),
      ...(typeof p === 'object' && p !== null ? { place: { x: num(p.x, 0.5, 0, 1), y: num(p.y, 0.5, 0, 1), w: num(p.w, 0.4, 0.05, 1) } } : {}),
      ...(o.camera === true ? { camera: true } : {})
    }]
  }).slice(0, MOST_OVERLAYS)

/** an id that was not used before in this list; `wanted` if that is one */
const freshId = (seen: Set<string>, wanted: unknown, name: string, from: number): string => {
  let id = typeof wanted === 'string' && /^[\w-]{1,40}$/.test(wanted) && !seen.has(wanted) ? wanted : ''
  for (let n = from; !id; n++) if (!seen.has(`${name}-${n}`)) id = `${name}-${n}`
  seen.add(id)
  return id
}

const MOST_HIDDEN = 200
const LARGEST_SCREEN = 20000
/** Nothing is dropped without need: what was meant to be hidden would be seen. */
const hidden = (v: unknown): HiddenArea[] => {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one, i): HiddenArea[] => {
    const h = (typeof one === 'object' && one !== null ? one : {}) as Partial<HiddenArea>
    const r = range(one)
    const [x, y, w, hh] = [num(h.x, NaN, 0, LARGEST_SCREEN), num(h.y, NaN, 0, LARGEST_SCREEN), num(h.w, NaN, 0, LARGEST_SCREEN), num(h.h, NaN, 0, LARGEST_SCREEN)]
    if (!r || ![x, y, w, hh].every(Number.isFinite) || w === 0 || hh === 0) return []
    return [{ id: freshId(seen, h.id, 'hide', i + 1), ...r, x, y, w, h: hh }]
  }).slice(0, MOST_HIDDEN)
}

const speeds = (v: unknown): SpeedRange[] =>
  (Array.isArray(v) ? v : []).reduce<SpeedRange[]>((all, one) => {
    const r = range(one)
    const rate = num((one as Partial<SpeedRange> | null)?.rate, 1, 1, MOST_RATE)
    return r && rate > 1 ? addSpeed(all, { ...r, rate }) : all
  }, [])

const MOST_TEXTS = 200
const texts = (v: unknown): TextOnTop[] => {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one, i): TextOnTop[] => {
    const o = (typeof one === 'object' && one !== null ? one : {}) as Partial<TextOnTop>
    const r = range(one)
    const text = typeof o.text === 'string' ? o.text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').trim().slice(0, MOST_TEXT_ON_TOP) : ''
    if (!r || !text) return []
    return [{
      id: freshId(seen, o.id, 'text', i + 1), ...r, text, look: oneOf(o.look, TEXT_LOOKS) ?? 'label',
      x: num(o.x, TEXT_AT.x, 0, 1), y: num(o.y, TEXT_AT.y, 0, 1), ...option('size', o.size, 0.5, 3)
    }]
  }).slice(0, MOST_TEXTS)
}

const MOST_MARKS = 200
const marks = (v: unknown): Mark[] => {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one, i): Mark[] => {
    const m = (typeof one === 'object' && one !== null ? one : {}) as Partial<Mark>
    const r = range(one)
    const kind = oneOf(m.kind, MARK_KINDS)
    const [x, y, w, h] = [m.x, m.y, m.w, m.h].map((n) => num(n, NaN, 0, LARGEST_SCREEN)) as [number, number, number, number]
    if (!r || !kind || ![x, y, w, h].every(Number.isFinite) || w === 0 || h === 0) return []
    const color = normalizeHex(m.color, DEFAULT_MARK_COLOR)
    return [{ id: freshId(seen, m.id, 'mark', i + 1), ...r, kind, x, y, w, h, ...(kind !== 'spotlight' && color !== DEFAULT_MARK_COLOR ? { color } : {}) }]
  }).slice(0, MOST_MARKS)
}

/** each is a part of a formula that FFmpeg takes as one long word, and Windows has a limit for those */
const MOST_VOLUMES = 120
const volumes = (v: unknown): VolumeRange[] =>
  (Array.isArray(v) ? v : []).reduce<VolumeRange[]>((all, one) => {
    const r = range(one)
    const o = (one ?? {}) as Partial<VolumeRange>
    return r ? addVolume(all, { ...r, mic: num(o.mic, 1, 0, MOST_VOLUME), system: num(o.system, 1, 0, MOST_VOLUME) }) : all
  }, []).slice(0, MOST_VOLUMES)

const MOST_MISTAKES = 500
const moments = (v: unknown): number[] =>
  (Array.isArray(v) ? v : []).map((t) => num(t, NaN, 0, DAY)).filter(Number.isFinite).sort((a, b) => a - b).slice(0, MOST_MISTAKES)

const MOST_CHAPTERS = 100
const chapters = (v: unknown): Chapter[] =>
  (Array.isArray(v) ? v : []).flatMap((one) => {
    const c = (typeof one === 'object' && one !== null ? one : {}) as Partial<Chapter>
    const at = num(c.at, NaN, 0, DAY)
    const title = typeof c.title === 'string' ? c.title.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
    return Number.isFinite(at) && title ? [{ at, title }] : []
  }).sort((a, b) => a.at - b.at).slice(0, MOST_CHAPTERS)

const MOST_COMMENTS = 200
const comments = (v: unknown): VideoComment[] => {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one): VideoComment[] => {
    const c = (typeof one === 'object' && one !== null ? one : {}) as Partial<VideoComment>
    const start = num(c.start, NaN, 0, DAY)
    const end = num(c.end, NaN, 0, DAY)
    const [text, answer] = [c.text, c.answer].map((t) => (typeof t === 'string' ? t.trim().slice(0, MOST_COMMENT) : ''))
    if (!Number.isFinite(start) || !text || typeof c.id !== 'string' || !/^[\w-]{1,40}$/.test(c.id) || seen.has(c.id)) return []
    seen.add(c.id)
    return [{ id: c.id, start, ...(end > start ? { end } : {}), text, ...(answer ? { answer } : {}) }]
  }).sort((a, b) => a.start - b.start).slice(0, MOST_COMMENTS)
}

function sanitizeWebcam(v: unknown): WebcamStyle | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const w = v as Partial<WebcamStyle>
  const corner = oneOf(w.corner, CORNERS)
  return {
    enabled: w.enabled !== false,
    ...option('size', w.size, 0.5, 2),
    ...(corner && corner !== 'br' ? { corner } : {}),
    ...(w.shape === 'circle' ? { shape: 'circle' as const } : {}),
    ...(w.mirror === true ? { mirror: true } : {})
  }
}

/** drop empty objects and lists, so an untouched project stays short */
const filled = <K extends string, V extends object>(key: K, v: V): { [P in K]?: V } =>
  (Object.keys(v).length > 0 ? { [key]: v } : {}) as { [P in K]?: V }

/** a plain file name, nothing that could lead out of the recording folder */
const fileName = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w-]+\.\w+$/.test(v) ? v : undefined)

/** Extract just the sanitized title from a raw project.json without sanitizing captions or arrays. */
export function projectTitle(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) return null
  const t = (input as Partial<ProjectFile>).title
  if (typeof t !== 'string') return null
  const clean = t.trim().slice(0, 120)
  return clean.length > 0 ? clean : null
}

/** Fast structural equality for sanitized ProjectFile objects: short-circuits on unchanged references. */
export function sameProject(a: ProjectFile | undefined, b: ProjectFile | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keysA = Object.keys(a) as Array<keyof ProjectFile>
  const keysB = Object.keys(b) as Array<keyof ProjectFile>
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!
    const va = a[k]
    const vb = b[k]
    if (va === vb) continue
    if (typeof va !== 'object' || va === null || typeof vb !== 'object' || vb === null) return false
    if (JSON.stringify(va) !== JSON.stringify(vb)) return false
  }
  return true
}

/**
 * Validate and clamp an untrusted project.json (disk or UI) into a safe
 * ProjectFile. Unknown fields are dropped, out-of-range values clamped, bad
 * colors replaced with the default. Never throws.
 *
 * When `prev` (an already-sanitized immutable ProjectFile) is supplied, any
 * untouched sub-structure (`p.field === prev.field`) is reused verbatim so
 * interactive edits preserve WeakMap/ref caches and skip re-sorting captions.
 */
export function sanitizeProject(input: unknown, prev?: ProjectFile): ProjectFile {
  if (prev && input === prev) return prev
  const p = (typeof input === 'object' && input !== null ? input : {}) as Partial<ProjectFile>
  const bg = (typeof p.background === 'object' && p.background !== null ? p.background : {}) as Partial<BackgroundStyle>
  const zooms = prev && p.zooms === prev.zooms
    ? prev.zooms
    : Array.isArray(p.zooms)
      ? p.zooms.map(sanitizeZoomEdit).filter((z): z is ZoomEdit => z !== null)
      : []
  const strength = num(p.zoomStrength, 1, 0, 2)
  const captions = prev && p.captions === prev.captions ? prev.captions : sanitizeCaptions(p.captions)
  const webcamBubble = prev && p.webcamBubble === prev.webcamBubble ? prev.webcamBubble : sanitizeWebcam(p.webcamBubble)
  const image = fileName(bg.image)
  const backdrop = oneOf(bg.backdrop, BACKDROPS) ?? 'wallpaper'
  const aspect = oneOf(p.aspect, ASPECTS)
  const title = typeof p.title === 'string' ? p.title.trim().slice(0, 120) : ''
  const trim = prev && p.trim === prev.trim ? (prev.trim ?? null) : range(p.trim)
  const motion = prev && p.motion === prev.motion ? (prev.motion ?? {}) : sanitizeMotion(p.motion)
  const cleanViews = prev && p.views === prev.views ? (prev.views ?? []) : views(p.views)
  const cleanMoves = prev && p.cameraMoves === prev.cameraMoves ? (prev.cameraMoves ?? []) : cameraMoves(p.cameraMoves)
  const cleanOverlays = prev && p.overlays === prev.overlays ? (prev.overlays ?? []) : overlays(p.overlays)
  const cleanHidden = prev && p.hidden === prev.hidden ? (prev.hidden ?? []) : hidden(p.hidden)
  const cleanTexts = prev && p.texts === prev.texts ? (prev.texts ?? []) : texts(p.texts)
  const cleanMarks = prev && p.marks === prev.marks ? (prev.marks ?? []) : marks(p.marks)
  const cleanVolumes = prev && p.volumes === prev.volumes ? (prev.volumes ?? []) : volumes(p.volumes)
  const cleanSpeeds = prev && p.speeds === prev.speeds ? (prev.speeds ?? []) : speeds(p.speeds)
  const cleanMistakes = prev && p.mistakes === prev.mistakes ? (prev.mistakes ?? []) : moments(p.mistakes)
  const cleanChapters = prev && p.chapters === prev.chapters ? (prev.chapters ?? []) : chapters(p.chapters)
  const cleanComments = prev && p.comments === prev.comments ? (prev.comments ?? []) : comments(p.comments)
  const cleanCuts = prev && p.cuts === prev.cuts ? (prev.cuts ?? []) : ranges(p.cuts)
  const cleanKeep = prev && p.keep === prev.keep ? (prev.keep ?? []) : ranges(p.keep)
  const cursor = p.cursor ?? {}
  const audio = p.audio ?? {}
  const background: BackgroundStyle = prev && p.background === prev.background
    ? prev.background
    : {
        color: normalizeHex(bg.color, DEFAULT_BACKGROUND_COLOR),
        paddingPx: num(bg.paddingPx, 48, 0, 256),
        cornerRadiusPx: num(bg.cornerRadiusPx, 20, 0, 128),
        // without its picture an image background would be empty
        backdrop: backdrop === 'image' && !image ? 'wallpaper' : backdrop,
        wallpaper: typeof bg.wallpaper === 'string' && /^[a-z-]{1,30}$/.test(bg.wallpaper) ? bg.wallpaper : DEFAULT_WALLPAPER,
        ...(image ? { image } : {})
      }
  return {
    version: 1,
    zooms,
    background,
    cutSilences: p.cutSilences === false ? false : true,
    ...(p.cutRepeats === false ? { cutRepeats: false } : {}),
    ...(aspect && aspect !== '16:9' ? { aspect } : {}),
    ...(p.autoZoom === false ? { autoZoom: false } : {}),
    ...(strength !== 1 ? { zoomStrength: strength } : {}),
    ...filled('motion', motion),
    ...(captions ? { captions } : {}),
    ...option('captionSize', p.captionSize, 0.6, 1.8),
    ...(webcamBubble ? { webcamBubble } : {}),
    ...option('cameraEarlierSec', p.cameraEarlierSec, -MOST_EARLIER_SEC, MOST_EARLIER_SEC, 0),
    ...(p.autoViews === true ? { autoViews: true } : {}),
    ...filled('views', cleanViews),
    ...filled('cameraMoves', cleanMoves),
    ...(title ? { title } : {}),
    ...filled('overlays', cleanOverlays),
    ...filled('hidden', cleanHidden),
    ...filled('texts', cleanTexts),
    ...filled('marks', cleanMarks),
    ...filled('volumes', cleanVolumes),
    ...filled('speeds', cleanSpeeds),
    ...filled('mistakes', cleanMistakes),
    ...filled('chapters', cleanChapters),
    ...filled('comments', cleanComments),
    ...(trim ? { trim } : {}),
    ...filled('cuts', cleanCuts),
    ...filled('keep', cleanKeep),
    ...filled('cursor', prev && p.cursor === prev.cursor ? (prev.cursor ?? {}) : {
      ...option('size', cursor.size, 0.5, 2.5),
      ...(cursor.hidden === true ? { hidden: true } : {}),
      ...(cursor.clicks === false ? { clicks: false } : {})
    }),
    ...(takeFile(p.narration?.file) ? {
      narration: { file: p.narration.file, start: num(p.narration.start, 0, 0, 86400), gain: num(p.narration.gain, 1, 0, 2) }
    } : {}),
    ...filled('audio', prev && p.audio === prev.audio ? (prev.audio ?? {}) : {
      ...option('mic', audio.mic, 0, 2), ...option('system', audio.system, 0, 2),
      ...(audio.clean === false ? { clean: false } : {}), ...(audio.even === false ? { even: false } : {})
    })
  }
}
