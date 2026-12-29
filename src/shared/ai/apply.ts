import type { CutRange } from '../audio/silence'
import { chapterProblem, finishedChapters } from '../edit/chapters'
import { activeCuts, addCut, automaticCuts, effectiveTimeline, mergeRanges, MIN_VIDEO_SEC, trimOf, subtractRange } from '../edit/cuts'
import { changeCamera, MIN_CAMERA_SEC, resetCamera } from '../edit/cameraMoves'
import { MIN_SPEED_SEC, setSpeed } from '../edit/speeds'
import { MIN_VIEW_SEC, setView } from '../edit/views'
import { MIN_VOLUME_SEC, setVolume } from '../edit/volumes'
import { editZoom, MIN_ZOOM_SEC, removeZoom, zoomBlocks, zoomGapSec } from '../planner/projectEdits'
import type { RecordingMeta } from '../recording/io'
import { badCuts } from './badCuts'
import { planned, planOverlays } from '../render/overlays'
import { sanitizeProject } from '../recording/project'
import { applyStyle, type StyleParts } from '../recording/styles'
import { partsSaid, replaceWords } from './said'
import type { CameraMove, CaptionSegment, Chapter, Corner, HiddenArea, Mark, MarkKind, Overlay, ProjectFile, Rect, SceneView, TextLook, TextOnTop, TimeRange, VideoAspect, ZoomEdit, ZoomSpeed } from '../recording/types'
import { FACE_AT, TEXT_AT } from '../recording/types'

interface ZoomChange {
  start?: number
  end?: number
  x?: number
  y?: number
  scale?: number
  still?: boolean
  glass?: boolean
  instant?: boolean
}

interface OverlayChange {
  start?: number
  end?: number
  x?: number
  y?: number
  width?: number
  camera?: boolean
}

interface TextChange {
  start?: number
  end?: number
  look?: TextLook
  x?: number
  y?: number
  size?: number
}

/** What had to be fetched before the edit could be carried out. */
export interface Fetched {
  /** the files of `add_overlays` in their order, already in the recording's folder */
  media: AdoptedOverlay[]
  style: StyleParts | null
}
export type AdoptedOverlay = Pick<Overlay, 'file' | 'kind' | 'width' | 'height' | 'lengthSec' | 'transparent'>

/** a picture that nobody gave a length for stays this long */
const PICTURE_SEC = 4
/** and words long enough to be read twice */
const textSec = (text: string): number => Math.min(8, Math.max(2.5, 1 + text.length * 0.08))

/** What `edit` takes (tools.ts has the limits, already checked by schema.ts). */
export interface EditRequest {
  cut?: TimeRange[]
  cut_said?: string[]
  restore?: TimeRange[]
  trim?: TimeRange
  add_zooms?: Array<Required<Pick<ZoomChange, 'start' | 'end' | 'x' | 'y' | 'scale'>> & ZoomChange>
  change_zooms?: Array<ZoomChange & { id: string; on?: boolean }>
  remove_zooms?: string[]
  speeds?: Array<TimeRange & { rate: number }>
  hide?: Array<Partial<TimeRange> & Rect & { id?: string }>
  unhide?: string[]
  views?: Array<TimeRange & { view: SceneView | 'auto' }>
  camera_moves?: Array<TimeRange & { corner?: Corner; size?: number; show?: boolean; closer?: number; x?: number; y?: number; reset?: boolean }>
  captions?: { show?: boolean; size?: number; fix?: Array<{ id: string; text: string }>; replace?: Array<{ find: string; with: string }> }
  add_overlays?: Array<OverlayChange & { file: string; start: number }>
  change_overlays?: Array<OverlayChange & { id: string; fill?: boolean }>
  remove_overlays?: string[]
  add_texts?: Array<TextChange & { text: string; start: number }>
  change_texts?: Array<TextChange & { id: string; text?: string }>
  remove_texts?: string[]
  add_marks?: Array<TimeRange & Rect & { kind: MarkKind; color?: string }>
  change_marks?: Array<Partial<TimeRange & Rect> & { id: string; kind?: MarkKind; color?: string }>
  remove_marks?: string[]
  volumes?: Array<TimeRange & { voice?: number; computer_sound?: number }>
  style?: string
  chapters?: Chapter[]
  comments?: Array<{ id: string; answer: string }>
  look?: {
    title?: string; aspect?: VideoAspect; backdrop?: 'wallpaper' | 'gradient' | 'solid' | 'blur'; wallpaper?: string; color?: string
    padding?: number; corners?: number; pointer_size?: number; pointer?: boolean
    highlight_clicks?: boolean
    camera?: boolean; camera_size?: number; camera_corner?: 'tl' | 'tr' | 'bl' | 'br'; camera_shape?: 'rounded' | 'circle'; camera_mirror?: boolean; camera_earlier?: number
  }
  behavior?: {
    cut_silences?: boolean; cut_repeats?: boolean; auto_zoom?: boolean; auto_views?: boolean; zoom_strength?: number
    zoom_early?: number; zoom_stay?: number
    speed?: ZoomSpeed; motion_blur?: number; clean_voice?: boolean; even_voice?: boolean; voice?: number; computer_sound?: number
  }
}

export interface Edited {
  project: ProjectFile
  /** a few words for the user: what was done */
  summary: string
  /** done, but perhaps not what was meant */
  warnings: string[]
}

/** Nothing was changed; the message holds every reason. */
export class EditRefused extends Error {
  constructor(readonly problems: string[]) {
    super(`Nothing was changed:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  }
}

const EPS = 1e-3
const t = (v: number): string => `${Math.round(v * 100) / 100} s`
const span = (r: TimeRange): string => `${t(r.start)} to ${t(r.end)}`
const overlaps = (a: TimeRange, b: TimeRange): boolean => a.start < b.end - EPS && b.start < a.end - EPS
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`
/** only what was given, under the names of project.json */
const given = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/** New text for a caption. As many words as before: each keeps its time. */
export function retext(segment: CaptionSegment, text: string): CaptionSegment {
  const words = text.trim().split(/\s+/)
  const timed = segment.words
  return {
    ...segment, text: text.trim(),
    words: timed && timed.length === words.length ? timed.map((w, i) => ({ ...w, text: words[i]! })) : null
  }
}

function cutNotes(meta: RecordingMeta, project: ProjectFile, silences: CutRange[], asked: TimeRange[]): string[] {
  const found = badCuts(meta, project, silences, asked, meta.project).map((b) => (b.cut === null ? b.what : `cut[${b.cut}]: ${b.what}`))
  return found.length > 0 ? [...found, 'look with across shows how it goes on at a cut'] : found
}

/**
 * Carry out what an AI program asked for, all of it or nothing. sanitizeProject
 * silently repairs what it does not like; a program that cannot watch the video
 * has to be told instead.
 */
export function applyEdit(meta: RecordingMeta, silences: CutRange[], ask: EditRequest, fetched: Fetched = { media: [], style: null }): Edited {
  const { durationSec, screen, files } = meta.manifest
  const problems: string[] = []
  const warnings: string[] = []
  const done: string[] = []
  let { project } = meta
  const current = (): RecordingMeta => ({ ...meta, project })

  /** the range within the recording, or null after saying what is wrong */
  const fit = (r: TimeRange, name: string): TimeRange | null => {
    if (r.end <= r.start) problems.push(`${name}: end (${r.end}) has to be after start (${r.start})`)
    else if (r.start >= durationSec) problems.push(`${name}: begins after the end of the recording (${t(durationSec)})`)
    else return { start: r.start, end: Math.min(r.end, durationSec) }
    return null
  }
  const each = <T extends TimeRange>(all: T[] | undefined, name: string, act: (r: TimeRange, one: T, where: string) => void): void =>
    all?.forEach((one, i) => {
      const where = `${name}[${i}]`
      const r = fit(one, where)
      if (r) act(r, one, where)
    })

  if (fetched.style) {
    project = applyStyle(project, fetched.style)
    done.push(`style ${ask.style}`)
  }

  // ---------- what Zoomies does by itself comes first: it decides which zooms there are ----------
  const b = ask.behavior
  if (b) {
    project = {
      ...project,
      ...given({ cutSilences: b.cut_silences, cutRepeats: b.cut_repeats, autoZoom: b.auto_zoom, autoViews: b.auto_views, zoomStrength: b.zoom_strength }),
      motion: { ...project.motion, ...given({ speed: b.speed, blur: b.motion_blur, leadSec: b.zoom_early, staySec: b.zoom_stay }) },
      audio: { ...project.audio, ...given({ mic: b.voice, system: b.computer_sound, clean: b.clean_voice, even: b.even_voice }) }
    }
    if (b.auto_views !== undefined && !files.webcam) problems.push('behavior.auto_views: this recording has no camera')
    if (Object.keys(b).length > 0) done.push('movement and sound')
  }

  // ---------- cuts ----------
  each(ask.restore, 'restore', (r, _one, where) => {
    const trimmed = trimOf(project, durationSec)
    const back = automaticCuts(silences, project).filter((c) => overlaps(c, r))
    const byHand = (project.cuts ?? []).some((c) => overlaps(c, r))
    const byItself = back.some((c) => !(project.keep ?? []).some((k) => overlaps(c, k)))
    if (!byHand && !byItself) {
      problems.push(`${where}: nothing is cut from ${span(r)}${r.start < trimmed.start || r.end > trimmed.end ? '; it is outside of trim, so change that' : ''}`)
      return
    }
    // a kept range spares every silence it touches, so only as much of it as is one
    const keep = back.map((c) => ({ start: Math.max(c.start, r.start), end: Math.min(c.end, r.end) }))
    project = { ...project, cuts: subtractRange(project.cuts ?? [], r), keep: mergeRanges([...(project.keep ?? []), ...keep]) }
  })
  if (ask.restore) done.push(`${count(ask.restore.length, 'part')} brought back`)
  const words = (project.captions?.segments ?? []).flatMap((s) => s.words ?? [])
  if (ask.cut_said) {
    const lines = project.captions?.segments ?? []
    ask.cut_said.forEach((id, i) => {
      if (!project.captions) problems.push(`cut_said[${i}]: nobody has listened to this recording yet; use make_captions first`)
      else if (!lines.some((s) => s.id === id)) problems.push(`cut_said[${i}]: there is no line "${id}" in speech`)
    })
    const parts = partsSaid(lines, new Set(ask.cut_said), durationSec)
    project = parts.reduce(addCut, project)
    done.push(`${count(new Set(ask.cut_said).size, 'line')} cut out`)
  }
  each(ask.cut, 'cut', (r, _one, where) => {
    for (const edge of [r.start, r.end]) {
      const w = words.find((x) => x.startSec < edge - 0.02 && x.endSec > edge + 0.02)
      if (w) warnings.push(`${where}: ${t(edge)} is inside the word "${w.text}" (${t(w.startSec)} to ${t(w.endSec)})`)
    }
    project = addCut(project, r)
  })
  if (ask.cut) done.push(`${count(ask.cut.length, 'part')} cut out`)
  if (ask.trim) {
    const r = fit(ask.trim, 'trim')
    if (r) project = { ...project, trim: r }
    done.push('beginning and end')
  }
  if (ask.cut || ask.cut_said || ask.trim) {
    // Zoomies ignores cuts that leave nothing of the video
    const whole = [project.trim ?? { start: 0, end: durationSec }]
    const left = [...(project.cuts ?? []), ...activeCuts(silences, project)].reduce(subtractRange, whole).reduce((n, k) => n + k.end - k.start, 0)
    if (left < MIN_VIDEO_SEC) problems.push('cut and trim: hardly anything would be left of the video')
  }

  // ---------- faster ----------
  each(ask.speeds, 'speeds', (r, { rate }, where) => {
    if (rate > 1 && r.end - r.start < MIN_SPEED_SEC) return void problems.push(`${where}: it has to last at least ${MIN_SPEED_SEC} s`)
    const lost = rate > 1 ? words.filter((w) => (w.startSec + w.endSec) / 2 > r.start && (w.startSec + w.endSec) / 2 < r.end) : []
    if (lost.length > 0) warnings.push(`${where}: nobody hears what is said there: "${lost.slice(0, 8).map((w) => w.text).join(' ')}${lost.length > 8 ? ' …' : ''}"`)
    project = setSpeed(project, r, rate > 1 ? rate : null)
  })
  if (ask.speeds) done.push(ask.speeds.every((s) => s.rate === 1) ? 'normal speed' : `${count(ask.speeds.length, 'part')} faster`)

  // ---------- louder and quieter ----------
  each(ask.volumes, 'volumes', (r, { voice, computer_sound: computer }, where) => {
    if (r.end - r.start < MIN_VOLUME_SEC) return void problems.push(`${where}: it has to last at least ${MIN_VOLUME_SEC} s`)
    if (voice === undefined && computer === undefined) return void problems.push(`${where}: say what changes: voice, computer_sound or both`)
    if (voice !== undefined && !files.micAudio) problems.push(`${where}: this recording has no microphone`)
    if (computer !== undefined && !files.systemAudio) problems.push(`${where}: this recording has no computer sound`)
    if (voice === 0) {
      const lost = words.filter((w) => (w.startSec + w.endSec) / 2 > r.start && (w.startSec + w.endSec) / 2 < r.end)
      if (lost.length > 0) warnings.push(`${where}: nobody hears what is said there: "${lost.slice(0, 8).map((w) => w.text).join(' ')}${lost.length > 8 ? ' …' : ''}"`)
    }
    project = setVolume(project, r, given({ mic: voice, system: computer }))
  })
  if (ask.volumes) done.push(`loudness of ${count(ask.volumes.length, 'part')}`)

  // ---------- what nobody may read ----------
  const places = (): string => project.hidden?.map((h) => h.id).join(', ') || 'none'
  ask.unhide?.forEach((id, i) => {
    if (!project.hidden?.some((h) => h.id === id)) problems.push(`unhide[${i}]: there is no hidden place "${id}"; there is ${places()}`)
    else project = { ...project, hidden: project.hidden.filter((h) => h.id !== id) }
  })
  if (ask.unhide) done.push(`${count(ask.unhide.length, 'place')} shown again`)
  ask.hide?.forEach(({ id: known, start, end, ...at }, i) => {
    const where = `hide[${i}]`
    const old = known === undefined ? undefined : project.hidden?.find((h) => h.id === known)
    if (known !== undefined && !old) return void problems.push(`${where}: there is no hidden place "${known}"; there is ${places()}`)
    const r = fit({ start: start ?? old?.start ?? 0, end: end ?? old?.end ?? durationSec }, where)
    if (!r) return
    if (at.x >= screen.width || at.y >= screen.height) return void problems.push(`${where}: ${at.x}, ${at.y} is outside of the screen (${screen.width} x ${screen.height})`)
    let n = 1
    while (project.hidden?.some((h) => h.id === `hide-${n}`)) n++
    const area: HiddenArea = { id: old?.id ?? `hide-${n}`, ...r, ...at, w: Math.min(at.w, screen.width - at.x), h: Math.min(at.h, screen.height - at.y) }
    project = { ...project, hidden: old ? project.hidden!.map((h) => (h === old ? area : h)) : [...(project.hidden ?? []), area] }
  })
  if (ask.hide) done.push(`${count(ask.hide.length, 'place')} hidden`)

  // ---------- zooms ----------
  const find = (id: string, where: string) => {
    const all = zoomBlocks(current())
    const found = all.find((z) => z.id === id)
    if (!found) problems.push(`${where}: there is no zoom "${id}"; there is ${all.map((z) => z.id).join(', ') || 'none'}`)
    return found
  }
  const onScreen = (z: ZoomChange, where: string): void => {
    if ((z.x ?? 0) > screen.width || (z.y ?? 0) > screen.height) problems.push(`${where}: ${z.x}, ${z.y} is outside of the screen (${screen.width} x ${screen.height})`)
  }
  ask.remove_zooms?.forEach((id, i) => {
    const z = find(id, `remove_zooms[${i}]`)
    if (z) project = removeZoom(project, z)
  })
  if (ask.remove_zooms) done.push(`${count(ask.remove_zooms.length, 'zoom')} removed`)
  /** zooms whose times or places have to be free */
  const placed = new Map<string, string>()
  ask.change_zooms?.forEach((c, i) => {
    const where = `change_zooms[${i}]`
    const z = find(c.id, where)
    if (!z) return
    onScreen(c, where)
    const change: Partial<ZoomEdit> = given({
      scale: c.scale, still: c.still, glass: c.glass, instant: c.instant, ...(c.on === undefined ? {} : { disabled: !c.on })
    })
    if (c.x !== undefined || c.y !== undefined) change.center = { x: c.x ?? z.center.x, y: c.y ?? z.center.y }
    if (c.start !== undefined || c.end !== undefined) {
      const r = fit({ start: c.start ?? z.startSec, end: c.end ?? z.endSec }, where)
      if (!r) return
      Object.assign(change, { startSec: r.start, endSec: r.end }, z.added ? {} : { moved: true })
    }
    project = editZoom(project, z, change)
    placed.set(c.id, where)
  })
  if (ask.change_zooms) done.push(`${count(ask.change_zooms.length, 'zoom')} changed`)
  each(ask.add_zooms, 'add_zooms', (r, z, where) => {
    onScreen(z, where)
    let n = 1
    while (project.zooms.some((x) => x.id === `ai-${n}`)) n++
    const id = `ai-${n}`
    project = {
      ...project,
      zooms: [...project.zooms, {
        id, startSec: r.start, endSec: r.end, center: { x: z.x, y: z.y }, scale: z.scale, added: true,
        ...given({ still: z.still, glass: z.glass, instant: z.instant })
      }]
    }
    placed.set(id, where)
  })
  if (ask.add_zooms) done.push(`${count(ask.add_zooms.length, 'zoom')} added`)
  if (placed.size > 0) {
    // the camera needs time between two; Zoomies would shorten or drop one of them without a word
    const gap = zoomGapSec(current())
    const on = zoomBlocks(current()).filter((z) => !z.disabled)
    const told = new Set<string>()
    for (const z of on) {
      const where = placed.get(z.id)
      if (!where) continue
      const wanted = project.zooms.find((x) => x.id === z.id)!
      if (wanted.endSec - wanted.startSec < MIN_ZOOM_SEC) problems.push(`${where}: a zoom has to last at least ${MIN_ZOOM_SEC} s`)
      for (const o of on) {
        const pair = [z.id, o.id].sort().join()
        if (o === z || told.has(pair) || z.startSec >= o.endSec + gap - EPS || o.startSec >= z.endSec + gap - EPS) continue
        // two that Zoomies planned this close itself are fine as long as their times stay
        if (!wanted.moved && !wanted.added && !project.zooms.some((x) => x.id === o.id && (x.moved || x.added))) continue
        told.add(pair)
        problems.push(`${where}: ${span({ start: z.startSec, end: z.endSec })} is too close to zoom ${o.id} (${span({ start: o.startSec, end: o.endSec })}); leave ${t(gap)} between them, or change or remove that one`)
      }
    }
  }

  // ---------- views ----------
  if (ask.views && meta.manifest.cameraOnly) problems.push('views: only the camera was filmed, so there is nothing else to show')
  if (ask.views && !files.webcam) problems.push('views: this recording has no camera')
  else {
    each(ask.views, 'views', (r, one, where) => {
      if (one.view !== 'auto' && r.end - r.start < MIN_VIEW_SEC) problems.push(`${where}: a view has to last at least ${MIN_VIEW_SEC} s`)
      else project = setView(project, r, one.view === 'auto' ? null : one.view)
    })
    if (ask.views) done.push('face and screen')
  }

  // ---------- the camera for a while ----------
  if (ask.camera_moves && !files.webcam) problems.push('camera_moves: this recording has no camera')
  else {
    each(ask.camera_moves, 'camera_moves', (r, { reset, corner, size, show, closer, x, y }, where) => {
      if (r.end - r.start < MIN_CAMERA_SEC) return void problems.push(`${where}: it has to last at least ${MIN_CAMERA_SEC} s`)
      if (reset) return void (project = resetCamera(project, r))
      const change: Omit<CameraMove, 'start' | 'end'> = given({
        corner, size, closer, ...(show === undefined ? {} : { hidden: !show }), ...(x === undefined && y === undefined ? {} : { aim: { x: x ?? FACE_AT.x, y: y ?? FACE_AT.y } })
      })
      if (Object.keys(change).length === 0) problems.push(`${where}: say what changes: corner, size, show, closer or reset`)
      else project = changeCamera(project, r, change)
    })
    if (ask.camera_moves) done.push('camera')
  }

  // ---------- captions ----------
  const c = ask.captions
  if (c) {
    if (!project.captions) problems.push('captions: there are none yet; use make_captions first')
    else {
      let { segments } = project.captions
      c.fix?.forEach(({ id, text }, i) => {
        const old = segments.find((s) => s.id === id)
        if (!old) return void problems.push(`captions.fix[${i}]: there is no sentence "${id}"`)
        const now = retext(old, text)
        if (old.words && !now.words && now.text) warnings.push(`captions.fix[${i}]: another number of words than before, so they no longer light up one by one`)
        segments = now.text ? segments.map((s) => (s === old ? now : s)) : segments.filter((s) => s !== old)
      })
      c.replace?.forEach(({ find, with: by }, i) => {
        let times = 0
        const next = segments.flatMap((s) => {
          const made = replaceWords(s.text, find, by)
          times += made.times
          return made.times === 0 ? [s] : made.text ? [retext(s, made.text)] : []
        })
        if (times === 0) problems.push(`captions.replace[${i}]: "${find}" is not in the captions`)
        else warnings.push(`captions.replace[${i}]: replaced ${count(times, 'time')}`)
        segments = next
      })
      project = { ...project, captions: { ...project.captions, segments, ...given({ enabled: c.show, size: c.size }) } }
      done.push('captions')
    }
  }

  // ---------- on top ----------
  const placeOf = (o: OverlayChange, now?: Overlay['place']): Overlay['place'] =>
    o.x === undefined && o.y === undefined && o.width === undefined ? now
      : { x: o.x ?? now?.x ?? 0.5, y: o.y ?? now?.y ?? 0.5, w: o.width ?? now?.w ?? 0.4 }
  const overlayOf = (id: string, where: string): Overlay | undefined => {
    const all = project.overlays ?? []
    const found = all.find((o) => o.id === id)
    if (!found) problems.push(`${where}: there is no overlay "${id}"; there is ${all.map((o) => o.id).join(', ') || 'none'}`)
    return found
  }
  ask.remove_overlays?.forEach((id, i) => {
    if (overlayOf(id, `remove_overlays[${i}]`)) project = { ...project, overlays: project.overlays!.filter((o) => o.id !== id) }
  })
  if (ask.remove_overlays) done.push(`${count(ask.remove_overlays.length, 'overlay')} removed`)
  ask.change_overlays?.forEach((c, i) => {
    const where = `change_overlays[${i}]`
    const o = overlayOf(c.id, where)
    const r = o && fit({ start: c.start ?? o.start, end: c.end ?? (c.start === undefined ? o.end : c.start + o.end - o.start) }, where)
    if (!r) return
    const { place, camera, ...rest } = o
    const next = c.fill ? undefined : placeOf(c, place)
    const over: Overlay = { ...rest, ...r, ...(next ? { place: next } : {}), ...((c.camera ?? camera) ? { camera: true } : {}) }
    project = { ...project, overlays: project.overlays!.map((x) => (x.id === c.id ? over : x)) }
  })
  if (ask.change_overlays) done.push(`${count(ask.change_overlays.length, 'overlay')} changed`)
  ask.add_overlays?.forEach((o, i) => {
    const where = `add_overlays[${i}]`
    const file = fetched.media[i]
    if (!file) return void problems.push(`${where}: the file could not be used`)
    const r = fit({ start: o.start, end: o.end ?? o.start + (file.lengthSec ?? PICTURE_SEC) }, where)
    if (!r) return
    let n = 1
    while (project.overlays?.some((x) => x.id === `top-${n}`)) n++
    const place = placeOf(o)
    project = { ...project, overlays: [...(project.overlays ?? []), { id: `top-${n}`, ...r, ...file, ...(place ? { place } : {}), ...(o.camera ? { camera: true } : {}) }] }
  })
  if (ask.add_overlays) done.push(`${count(ask.add_overlays.length, 'overlay')} added`)
  if (ask.add_overlays || ask.change_overlays) {
    const timeline = effectiveTimeline(silences, project, durationSec)
    const seen = new Set(planOverlays(project.overlays ?? [], timeline, durationSec).map((o) => o.overlay.id))
    for (const o of project.overlays ?? []) if (!seen.has(o.id)) warnings.push(`overlay ${o.id} (${span(o)}) is not seen: that part is cut out of the video`)
  }

  // ---------- words on top ----------
  const textOf = (id: string, where: string): TextOnTop | undefined => {
    const all = project.texts ?? []
    const found = all.find((o) => o.id === id)
    if (!found) problems.push(`${where}: there is no text "${id}"; there is ${all.map((o) => o.id).join(', ') || 'none'}`)
    return found
  }
  ask.remove_texts?.forEach((id, i) => {
    if (textOf(id, `remove_texts[${i}]`)) project = { ...project, texts: project.texts!.filter((o) => o.id !== id) }
  })
  if (ask.remove_texts) done.push(`${count(ask.remove_texts.length, 'text')} removed`)
  ask.change_texts?.forEach(({ id, start, end, ...c }, i) => {
    const where = `change_texts[${i}]`
    const o = textOf(id, where)
    if (c.text !== undefined && !c.text.trim()) problems.push(`${where}: needs words; remove_texts takes it away`)
    const r = o && fit({ start: start ?? o.start, end: end ?? (start === undefined ? o.end : start + o.end - o.start) }, where)
    if (r) project = { ...project, texts: project.texts!.map((x) => (x.id === id ? { ...x, ...r, ...given(c) } : x)) }
  })
  if (ask.change_texts) done.push(`${count(ask.change_texts.length, 'text')} changed`)
  ask.add_texts?.forEach(({ text, start, end, look = 'label', x = TEXT_AT.x, y = TEXT_AT.y, size }, i) => {
    const where = `add_texts[${i}]`
    if (!text.trim()) return void problems.push(`${where}: needs words`)
    const r = fit({ start, end: end ?? start + textSec(text) }, where)
    if (!r) return
    let n = 1
    while (project.texts?.some((o) => o.id === `text-${n}`)) n++
    project = { ...project, texts: [...(project.texts ?? []), { id: `text-${n}`, ...r, text, look, x, y, ...given({ size }) }] }
  })
  if (ask.add_texts) done.push(`${count(ask.add_texts.length, 'text')} added`)

  // ---------- marks ----------
  const markOf = (id: string, where: string): Mark | undefined => {
    const all = project.marks ?? []
    const found = all.find((m) => m.id === id)
    if (!found) problems.push(`${where}: there is no mark "${id}"; there is ${all.map((m) => m.id).join(', ') || 'none'}`)
    return found
  }
  /** the mark within the screen, or null after saying what is wrong */
  const placedMark = (m: Mark, where: string): Mark | null => {
    if (m.color !== undefined && !/^#[0-9a-f]{6}$/i.test(m.color)) problems.push(`${where}: color "${m.color}" is not like #ff5a36`)
    if (m.x >= screen.width || m.y >= screen.height) {
      problems.push(`${where}: ${m.x}, ${m.y} is outside of the screen (${screen.width} x ${screen.height})`)
      return null
    }
    return { ...m, w: Math.min(m.w, screen.width - m.x), h: Math.min(m.h, screen.height - m.y) }
  }
  ask.remove_marks?.forEach((id, i) => {
    if (markOf(id, `remove_marks[${i}]`)) project = { ...project, marks: project.marks!.filter((m) => m.id !== id) }
  })
  if (ask.remove_marks) done.push(`${count(ask.remove_marks.length, 'mark')} removed`)
  ask.change_marks?.forEach(({ id, start, end, ...c }, i) => {
    const where = `change_marks[${i}]`
    const m = markOf(id, where)
    const r = m && fit({ start: start ?? m.start, end: end ?? (start === undefined ? m.end : start + m.end - m.start) }, where)
    const next = r && placedMark({ ...m, ...r, ...given(c) }, where)
    if (next) project = { ...project, marks: project.marks!.map((x) => (x.id === id ? next : x)) }
  })
  if (ask.change_marks) done.push(`${count(ask.change_marks.length, 'mark')} changed`)
  each(ask.add_marks, 'add_marks', (r, m, where) => {
    let n = 1
    while (project.marks?.some((o) => o.id === `mark-${n}`)) n++
    const next = placedMark({ ...m, ...r, id: `mark-${n}` }, where)
    if (next) project = { ...project, marks: [...(project.marks ?? []), next] }
  })
  if (ask.add_marks) done.push(`${count(ask.add_marks.length, 'mark')} added`)
  if (ask.add_texts || ask.change_texts || ask.add_marks || ask.change_marks) {
    const timeline = effectiveTimeline(silences, project, durationSec)
    const all = [...(project.texts ?? []), ...(project.marks ?? [])]
    const seen = new Set(planned(all, timeline, durationSec).map((o) => o.one.id))
    for (const o of all) if (!seen.has(o.id)) warnings.push(`${o.id} (${span(o)}) is not seen: that part is cut out of the video`)
  }

  // ---------- chapters ----------
  if (ask.chapters) {
    ask.chapters.forEach((one, i) => {
      if (one.at >= durationSec) problems.push(`chapters[${i}]: begins after the end of the recording (${t(durationSec)})`)
      if (!one.title.trim()) problems.push(`chapters[${i}]: needs a title`)
    })
    project = { ...project, chapters: ask.chapters }
    done.push(ask.chapters.length > 0 ? count(ask.chapters.length, 'chapter') : 'chapters removed')
  }

  // ---------- comments of the user ----------
  ask.comments?.forEach(({ id, answer }, i) => {
    if (!project.comments?.some((c) => c.id === id)) problems.push(`comments[${i}]: there is no comment "${id}"; there is ${project.comments?.map((c) => c.id).join(', ') || 'none'}`)
    else if (!answer.trim()) problems.push(`comments[${i}]: needs an answer`)
    else project = { ...project, comments: project.comments.map((c) => (c.id === id ? { ...c, answer } : c)) }
  })
  if (ask.comments) done.push(`${count(ask.comments.length, 'comment')} answered`)

  // ---------- look ----------
  const l = ask.look
  if (l) {
    if (l.color !== undefined && !/^#[0-9a-f]{6}$/i.test(l.color)) problems.push(`look.color: "${l.color}" is not like #5b5fd9`)
    const camera = given({ enabled: l.camera, size: l.camera_size, corner: l.camera_corner, shape: l.camera_shape, mirror: l.camera_mirror })
    if ((Object.keys(camera).length > 0 || l.camera_earlier !== undefined) && !files.webcam) problems.push('look: this recording has no camera')
    // a wallpaper or color that is chosen should also be seen
    const { backdrop: now } = project.background
    const backdrop = l.backdrop ?? (l.wallpaper ? 'wallpaper' : l.color && now !== 'solid' ? 'gradient' : undefined)
    project = {
      ...project,
      ...given({ title: l.title, aspect: l.aspect, cameraEarlierSec: l.camera_earlier }),
      background: { ...project.background, ...given({ backdrop, wallpaper: l.wallpaper, color: l.color, paddingPx: l.padding, cornerRadiusPx: l.corners }) },
      cursor: { ...project.cursor, ...given({ size: l.pointer_size, clicks: l.highlight_clicks, ...(l.pointer === undefined ? {} : { hidden: !l.pointer }) }) },
      ...(Object.keys(camera).length > 0 ? { webcamBubble: { enabled: true, ...project.webcamBubble, ...camera } } : {})
    }
    done.push(l.title !== undefined && Object.keys(l).length === 1 ? 'title' : 'look')
  }

  if (problems.length > 0) throw new EditRefused(problems)
  const clean = sanitizeProject(project)
  if (ask.cut || ask.cut_said || ask.restore || ask.trim || ask.behavior?.cut_silences !== undefined || ask.behavior?.cut_repeats !== undefined) warnings.push(...cutNotes(meta, clean, silences, ask.cut ?? []))
  if (clean.chapters && (ask.chapters || ask.cut || ask.cut_said || ask.trim)) {
    const timeline = effectiveTimeline(silences, clean, durationSec)
    const problem = chapterProblem(finishedChapters(clean.chapters, timeline, durationSec), timeline?.durationNew ?? durationSec)
    if (problem) warnings.push(problem)
  }
  if (JSON.stringify(clean) === JSON.stringify(sanitizeProject(meta.project))) {
    throw new EditRefused([done.length > 0 ? 'the video is already like that' : 'say what to change: cut, cut_said, restore, trim, zooms, speeds, volumes, hide, unhide, views, camera_moves, captions, overlays, texts, marks, style, chapters, comments, look or behavior'])
  }
  return { project: clean, summary: done.join(', '), warnings }
}
