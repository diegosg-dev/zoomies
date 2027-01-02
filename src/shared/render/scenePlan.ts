import type { TimelineMap } from '../audio/silence'
import { captionsInVideo, captionStateAt } from '../captions/captions'
import { glassAt, planGlasses, type GlassPath } from '../planner/magnifier'
import { cameraPathFromFinished, finishedPointer, finishedZooms } from '../planner/projectEdits'
import { followVertically, portraitRect } from '../planner/verticalPlanner'
import { finished, plannedViews, type ViewStretch } from '../planner/viewPlanner'
import { bubbleAt, closenessAt, defaultWebcamBubbleOptions, GONE_WIDTH, planWebcamBubble, type BubblePath } from '../planner/webcamBubble'
import { cameraAt, cameraStillOver, visibleRect, type CameraPath } from '../planner/zoomPlanner'
import type { RecordingMeta } from '../recording/io'
import type { CameraMove, CaptionsSettings, Corner, Mark, Rect, ScreenSize, TextOnTop, VideoAspect } from '../recording/types'
import { overlayRect, overlaysAt, planned, planOverlays, shareAt, type Planned, type PlannedOverlay, type ShownOverlay } from './overlays'
import { cursorPosFromTrack, cursorStateFromTrack, cursorTrackFor, defaultCursorOptions, type CursorTrack } from './cursor'
import { layoutFrom, layoutRects, VIEW_MOVE_SEC, viewShares, type Layout, type LayoutRects } from './layout'
import { hiddenAt } from './hide'
import { contentRect, type Picture, type SceneFrame } from './scene'
import { defaultRenderStyle, styleFromProject, type RenderStyle } from './style'

export type { VideoAspect }
export const PORTRAIT = 9 / 16

/** width / height of the picture the camera shows; null = the shape of the screen */
export const viewAspectOf = (aspect: VideoAspect | undefined): number | null =>
  aspect === '9:16' ? PORTRAIT : aspect === '4:5' ? 4 / 5 : aspect === '1:1' ? 1 : null

export interface ScenePlan {
  meta: RecordingMeta
  screen: ScreenSize
  out: ScreenSize
  /** set when the video has another shape than the screen */
  viewAspect: number | null
  /** camera and webcam move in seconds of the finished video */
  path: CameraPath
  timeline: TimelineMap | null
  style: RenderStyle
  uiScale: number
  bubble: BubblePath | null
  /** who fills the picture when; null = always the screen */
  views: { stretches: ViewStretch[]; rects: LayoutRects; moveSec: number; sides: Array<{ start: number; end: number; rects: LayoutRects }> } | null
  /** where the camera was given another place or closeness, and when there are cuts; seconds of the finished video */
  camera: { moves: CameraMove[]; cuts: number[]; moveSec: number }
  glasses: GlassPath[]
  overlays: PlannedOverlay[]
  texts: Array<Planned<TextOnTop>>
  marks: Array<Planned<Mark>>
  /** how long the shutter is open for every picture; 0 = no motion blur */
  shutterSec: number
  captions: boolean
  /** pre-filtered captions for `timeline.unheard` so sceneAt never rebuilds segments per frame */
  captionSettings: CaptionsSettings | null
  /** pre-resolved smoothed cursor track; null when cursor is hidden or baked into video */
  cursorTrack: CursorTrack | null
}

export interface ScenePlanOptions {
  out: ScreenSize
  aspect?: VideoAspect
  /** size of the webcam picture; null or absent = no webcam */
  webcam?: ScreenSize | null
  style?: Partial<RenderStyle>
  captions?: boolean
  /** what is cut out of the recording */
  timeline?: TimelineMap | null
}

/** Style sizes are pixels of a 1080p video; this converts them to output pixels. */
export const uiScaleFor = (out: ScreenSize, screen: ScreenSize, reshaped: boolean): number =>
  reshaped ? out.width / 1080 : out.height / Math.min(1080, screen.height)

/** With normal motion blur. The same for every frame rate, so that preview and export look alike. */
const SHUTTER_SEC = 1 / 60

const even = (n: number): number => Math.max(2, 2 * Math.round(n / 2))

/** Output size of an export; h264 needs even dimensions. */
export function outputSize(screen: ScreenSize, aspect: VideoAspect = '16:9', scale = 1): ScreenSize {
  const height = even(screen.height * scale)
  const view = viewAspectOf(aspect)
  return { width: view ? even(height * view) : even(screen.width * scale), height }
}

export interface VideoSize extends ScreenSize {
  /** pixels along the short side, which is what "1080p" counts */
  short: number
  label: string
}

/**
 * Sizes offered for a video. Never far above the recording, which would only
 * make the file bigger; 1080 is always there, because sites expect it.
 */
export function videoSizes(screen: ScreenSize, aspect: VideoAspect = '16:9'): VideoSize[] {
  const ratio = viewAspectOf(aspect) ?? screen.width / screen.height
  const short = Math.min(screen.width, screen.height)
  return [720, 1080, 1440, 2160]
    .filter((s) => s <= Math.max(1080, short))
    .map((s) => ({
      short: s,
      label: s === 2160 ? '4K' : `${s}p`,
      width: ratio >= 1 ? even(s * ratio) : s,
      height: ratio >= 1 ? s : even(s / ratio)
    }))
}

/** Bits per second that keep screen text sharp: about 15 Mbit/s for 1080p60. */
export const videoBitrate = (w: number, h: number, fps: number): number =>
  Math.round(Math.min(68e6, Math.max(5e6, w * h * fps * 0.12)))

/** Size the app uses unless told otherwise: as sharp as the recording, up to 4K. */
export function appOutputSize(screen: ScreenSize, aspect: VideoAspect): ScreenSize {
  if (viewAspectOf(aspect)) {
    const { width, height } = videoSizes(screen, aspect).find((s) => s.short === 1080)!
    return { width, height }
  }
  // encoders and YouTube both stop being comfortable above 4K
  return outputSize(screen, aspect, Math.min(1, 3840 / screen.width, 2160 / screen.height))
}

/**
 * Vertical videos are watched on a phone held at arm's length: bigger letters
 * and pointer. The captions sit above the webcam and above the title and
 * buttons that Shorts and TikTok put over the bottom of the picture.
 */
const VERTICAL_STYLE: Partial<RenderStyle> = { captionFontPx: 66, captionBottomMarginPx: 330, cursorScalePx: 54 }
const SQUARE_STYLE: Partial<RenderStyle> = { captionFontPx: 56, captionBottomMarginPx: 230, cursorScalePx: 48 }

const DEFAULT_CURSOR_OPTS = defaultCursorOptions()

interface PlanMemo {
  camKey: string
  pointerTlKey: string
  zoomsRef: unknown
  zoomsStr: string
  zooms: ReturnType<typeof finishedZooms>
  pointer: RecordingMeta['events']['events']
  base: CameraPath
  vertKey: string
  path: CameraPath
  glassKey: string
  glasses: GlassPath[]
  viewsKey: string
  viewsRef: unknown
  viewsStr: string
  busyRef: unknown
  busyStr: string
  stretches: ViewStretch[]
  bubbleKey: string
  movesRef: unknown
  movesStr: string
  movesTlKey: string
  moves: CameraMove[]
  bubble: BubblePath | null
}

// Memoized per recording's immutable events array: dragging padding/color/volume/cursor/caption
// sliders no longer recomputes 60 Hz camera, vertical, glass, view and webcam-bubble paths.
const planMemos = new WeakMap<RecordingMeta['events']['events'], PlanMemo>()
const timelineKeys = new WeakMap<TimelineMap, string>()

export const timelineKeyOf = (timeline: TimelineMap | null): string => {
  if (!timeline) return ''
  let key = timelineKeys.get(timeline)
  if (key === undefined) {
    key = [...timeline.cuts, ...timeline.speeds].map((c) => `${c.start}:${c.end}${'rate' in c ? `x${c.rate}` : ''}`).join('|')
    timelineKeys.set(timeline, key)
  }
  return key
}

/** How much of a place in the picture lies on text, on average from one moment of the finished video to another. */
function textUnder({ looks }: NonNullable<RecordingMeta['layout']>, path: CameraPath, screen: ScreenSize, timeline: TimelineMap | null, aspect: number | null) {
  return (place: Rect, start: number, end: number): number => {
    let [sum, sec] = [0, 0]
    for (const look of looks) {
      const from = Math.max(start, timeline?.toNew(look.start) ?? look.start)
      const to = Math.min(end, timeline?.toNew(look.end) ?? look.end)
      if (to - from < 0.1) continue
      const cam = cameraAt(path, (from + to) / 2)
      const view = aspect ? portraitRect(cam.cx, cam.cy, cam.zoom, screen, aspect) : visibleRect(cam, screen)
      const at = { x: view.x + place.x * view.w, y: view.y + place.y * view.h, w: place.w * view.w, h: place.h * view.h }
      const on = look.lines.reduce((n, l) => n + Math.max(0, Math.min(at.x + at.w, l.x + l.w) - Math.max(at.x, l.x)) * Math.max(0, Math.min(at.y + at.h, l.y + l.h) - Math.max(at.y, l.y)), 0)
      sum += (to - from) * (on / (at.w * at.h))
      sec += to - from
    }
    return sec > 0 ? sum / sec : 0
  }
}

/** Everything about the finished video that does not change from frame to frame. */
export function planScene(meta: RecordingMeta, opts: ScenePlanOptions): ScenePlan {
  const screen: ScreenSize = { width: meta.manifest.screen.width, height: meta.manifest.screen.height }
  const { out } = opts
  const viewAspect = viewAspectOf(opts.aspect)
  const { project } = meta
  const timeline = opts.timeline ?? null
  const duration = timeline?.durationNew ?? meta.manifest.durationSec
  const tlKey = timelineKeyOf(timeline)

  let memo = planMemos.get(meta.events.events)
  if (!memo) {
    memo = {
      camKey: '', pointerTlKey: '__init__', zoomsRef: null, zoomsStr: '[]', zooms: [], pointer: meta.events.events, base: { version: 1, screen, durationSec: duration, keyframes: [] },
      vertKey: '', path: { version: 1, screen, durationSec: duration, keyframes: [] },
      glassKey: '', glasses: [],
      viewsKey: '', viewsRef: null, viewsStr: '[]', busyRef: null, busyStr: '[]', stretches: [],
      bubbleKey: '', movesRef: null, movesStr: '[]', movesTlKey: '', moves: [], bubble: null
    }
    planMemos.set(meta.events.events, memo)
  }

  if (memo.pointerTlKey !== tlKey) {
    memo.pointer = timeline ? finishedPointer(meta.events.events, timeline) : meta.events.events
    memo.pointerTlKey = tlKey
  }

  const motionKey = project.motion ? `${project.motion.speed ?? ''}:${project.motion.leadSec ?? ''}:${project.motion.staySec ?? ''}` : ''
  const rawZooms = project.zooms
  if (rawZooms !== memo.zoomsRef) {
    memo.zoomsRef = rawZooms
    memo.zoomsStr = rawZooms && rawZooms.length > 0 ? JSON.stringify(rawZooms) : '[]'
  }
  const zoomsKey = memo.zoomsStr
  const camKey = `${screen.width}x${screen.height}|${meta.manifest.durationSec}|${tlKey}|${project.autoZoom !== false}|${project.zoomStrength ?? 1}|${motionKey}|${zoomsKey}`
  if (memo.camKey !== camKey) {
    memo.zooms = finishedZooms(meta, timeline)
    memo.base = cameraPathFromFinished(meta, timeline, memo.zooms, memo.pointer)
    memo.camKey = camKey
    // Downstream caches depend on base/zooms/pointer
    memo.vertKey = ''
    memo.glassKey = ''
    memo.bubbleKey = ''
  }
  const { zooms, pointer, base } = memo

  const vertKey = `${camKey}|${viewAspect ?? ''}`
  if (memo.vertKey !== vertKey) {
    memo.path = viewAspect ? followVertically(base, pointer, viewAspect) : base
    memo.vertKey = vertKey
    memo.bubbleKey = ''
  }
  const { path } = memo

  const style: RenderStyle = {
    ...defaultRenderStyle(),
    ...(viewAspect ? (viewAspect < 0.7 ? VERTICAL_STYLE : SQUARE_STYLE) : {}),
    ...styleFromProject(project),
    ...(opts.style ?? {})
  }
  style.cursorScalePx *= project.cursor?.size ?? 1
  style.captionFontPx *= project.captions?.size ?? 1
  const uiScale = uiScaleFor(out, screen, viewAspect !== null)

  let bubble: BubblePath | null = null
  let views: ScenePlan['views'] = null
  const rawMoves = project.cameraMoves
  if (rawMoves !== memo.movesRef || tlKey !== memo.movesTlKey) {
    if (rawMoves !== memo.movesRef) {
      memo.movesRef = rawMoves
      memo.movesStr = rawMoves && rawMoves.length > 0 ? JSON.stringify(rawMoves) : '[]'
    }
    memo.movesTlKey = tlKey
    memo.moves = finished(rawMoves ?? [], timeline)
  }
  const moves = memo.moves
  const moveSec = VIEW_MOVE_SEC[project.motion?.speed ?? 'normal']
  const camera: ScenePlan['camera'] = { moves, cuts: moves.some((m) => m.closer) ? (timeline?.cuts.map((x) => timeline.toNew(x.end)) ?? []) : [], moveSec }
  if (opts.webcam && opts.webcam.width > 0 && opts.webcam.height > 0) {
    const nominalAspect = viewAspect ?? screen.width / screen.height
    const c = contentRect(out, nominalAspect, style.paddingPx * uiScale)
    const shape = style.webcamCircle ? 1 : opts.webcam.width / opts.webcam.height
    const normal = defaultWebcamBubbleOptions(screen, duration, nominalAspect, shape)
    const width = viewAspect ? (viewAspect < 0.7 ? 0.36 : 0.3) : normal.widthFrac
    const widthFrac = width * (style.webcamCircle ? 0.72 : 1) * (project.webcamBubble?.size ?? 1)
    const homeCorner = project.webcamBubble?.corner ?? 'br'
    // Use nominalAspect rather than rounded c.w/c.h so dragging paddingPx does not bust the 60 Hz bubble path cache
    const bubbleKey = `${vertKey}|${nominalAspect.toFixed(5)}|${shape.toFixed(5)}|${widthFrac.toFixed(5)}|${homeCorner}|${memo.movesStr}`
    if (memo.bubbleKey !== bubbleKey) {
      memo.bubble = planWebcamBubble(path, zooms, {
        ...normal,
        // a circle as wide as the normal bubble would be much taller than it
        widthFrac,
        homeCorner,
        moves,
        normalSize: project.webcamBubble?.size ?? 1,
        ...(meta.layout ? { covered: textUnder(meta.layout, path, screen, timeline, viewAspect) } : {}),
        ...(viewAspect ? { viewAspect } : {})
      })
      memo.bubbleKey = bubbleKey
    }
    bubble = memo.bubble

    const rawViews = project.views
    if (rawViews !== memo.viewsRef) {
      memo.viewsRef = rawViews
      memo.viewsStr = rawViews && rawViews.length > 0 ? JSON.stringify(rawViews) : '[]'
    }
    const rawBusy = meta.manifest.busy
    if (rawBusy !== memo.busyRef) {
      memo.busyRef = rawBusy
      memo.busyStr = rawBusy && rawBusy.length > 0 ? JSON.stringify(rawBusy) : '[]'
    }
    const viewsKey = `${tlKey}|${meta.manifest.durationSec}|${meta.manifest.webcamEndSec ?? ''}|${project.autoViews === true}|${memo.viewsStr}|${zoomsKey}|${memo.busyStr}`
    if (memo.viewsKey !== viewsKey) {
      memo.stretches = plannedViews(meta, timeline)
      memo.viewsKey = viewsKey
    }
    const { stretches } = memo
    if (stretches.some((v) => v.view !== 'screen')) {
      const rectsFor = (corner: Corner): LayoutRects => layoutRects({
        out, frame: c, screenAspect: screen.width / screen.height, reshaped: viewAspect !== null, paddingPx: style.paddingPx, uiScale, corner
      })
      // one side for the whole time that both are next to each other: the one chosen for most of it
      const sides = moves.some((m) => m.corner)
        ? stretches.filter((v) => v.view === 'side').map((v) => {
            const shared = (m: CameraMove): number => Math.min(m.end, v.end) - Math.max(m.start, v.start)
            const own = moves.filter((m) => m.corner && shared(m) > (v.end - v.start) / 2)[0]
            return { start: v.start, end: v.end, rects: rectsFor(own?.corner ?? homeCorner) }
          })
        : []
      views = { stretches, rects: rectsFor(homeCorner), moveSec, sides }
    }
  }
  const captions = opts.captions ?? meta.project.captions?.enabled ?? false
  const glassKey = `${camKey}|${project.motion?.speed === 'instant'}`
  if (memo.glassKey !== glassKey) {
    memo.glasses = planGlasses(zooms, pointer, { screen, durationSec: duration, instant: project.motion?.speed === 'instant' })
    memo.glassKey = glassKey
  }
  const { glasses } = memo
  const overlays = planOverlays(project.overlays ?? [], timeline, duration)
  const texts = planned(project.texts ?? [], timeline, duration)
  const marks = planned(project.marks ?? [], timeline, duration)
  const shutterSec = SHUTTER_SEC * (project.motion?.blur ?? 1)
  const rawCaptions = meta.project.captions
  const captionSettings = captions && rawCaptions
    ? (timeline ? { ...rawCaptions, segments: captionsInVideo(rawCaptions.segments, timeline.unheard) } : rawCaptions)
    : null
  const cursorTrack = meta.manifest.cursorInVideo || project.cursor?.hidden
    ? null
    : cursorTrackFor(meta.events.events, DEFAULT_CURSOR_OPTS)
  return { meta, screen, out, viewAspect, path, timeline, style, uiScale, bubble, views, camera, glasses, overlays, texts, marks, shutterSec, captions, captionSettings, cursorTrack }
}

/** The moment of the finished video that shows moment t of the recording. */
const finishedTime = (plan: ScenePlan, t: number): number => plan.timeline?.toNew(t) ?? t

/** The part of the screen the camera shows at original-timeline time t. */
export const viewAt = (plan: ScenePlan, t: number): Rect => viewIn(plan, finishedTime(plan, t))

/** The same for a moment of the finished video. */
function viewIn(plan: ScenePlan, t: number, aspect = plan.viewAspect): Rect {
  const cam = cameraAt(plan.path, t)
  return aspect
    ? portraitRect(cam.cx, cam.cy, cam.zoom, plan.screen, aspect)
    : visibleRect(cam, plan.screen)
}

/** Where screen and camera are at moment t of the finished video; null = in their normal places. */
function layoutAt(plan: ScenePlan, t: number, b: Rect | null): Layout | null {
  if (!plan.views || !b) return null
  const { stretches, moveSec, sides } = plan.views
  let rects = plan.views.rects
  if (sides.length > 0) {
    let best = sides[0]!
    let bestDist = Math.max(best.start - t, t - best.end, 0)
    for (let i = 1; i < sides.length; i++) {
      const s = sides[i]!
      const d = Math.max(s.start - t, t - s.end, 0)
      if (d < bestDist) {
        best = s
        bestDist = d
      }
    }
    rects = best.rects
  }
  const { frame } = rects
  return layoutFrom(rects, viewShares(stretches, t, moveSec), { x: frame.x + b.x * frame.w, y: frame.y + b.y * frame.h, w: b.w * frame.w, h: b.h * frame.h })
}

/** What is on top at original-timeline time t; whoever draws the scene has to have these pictures ready. */
export const shownOverlays = (plan: ScenePlan, t: number): ShownOverlay[] => (plan.overlays.length > 0 ? overlaysAt(plan.overlays, finishedTime(plan, t)) : [])

/** Those that are seen at moment t of the finished video, and how much of them. */
const seenAt = <T>(all: Array<Planned<T>>, t: number): Array<T & { alpha: number }> | null => {
  if (all.length === 0) return null
  const now = all.flatMap((p) => {
    const alpha = shareAt(p, t)
    return alpha > 0 ? [{ ...p.one, alpha }] : []
  })
  return now.length > 0 ? now : null
}

/** Describe the video frame at original-timeline time t, ready for drawScene. */
export function sceneAt(
  plan: ScenePlan,
  t: number,
  picture: Picture,
  webcam: Picture | null = null,
  backdropImage: SceneFrame['backdropImage'] = null,
  /** the picture of something on top; null when it is not there yet */
  onTop: (shown: ShownOverlay) => Picture | null = () => null
): SceneFrame {
  const { meta } = plan
  if (t > (meta.manifest.webcamEndSec ?? Infinity)) webcam = null // or its last picture would stay
  const clickWindow = Math.max(0.25, plan.style.clickEffectSec)
  const cursor = plan.cursorTrack ? cursorStateFromTrack(plan.cursorTrack, t, clickWindow) : null
  const hidden = hiddenAt(meta.project.hidden, t)
  const finT = finishedTime(plan, t)
  const bubble = plan.bubble ? bubbleAt(plan.bubble, finT) : null
  const layout = webcam ? layoutAt(plan, finT, bubble) : null
  const { camera } = plan
  const near = camera.moves.length > 0 ? closenessAt(camera.moves, camera.cuts, finT, camera.moveSec) : null
  // next to the camera, a reshaped video shows a part of the screen that has the shape of its place there
  const aspect = plan.viewAspect && layout ? layout.screen.w / layout.screen.h : plan.viewAspect
  const view = viewIn(plan, finT, aspect)
  const overlays = plan.overlays.length > 0
    ? shownOverlays(plan, t).flatMap((shown) => {
        const { overlay, alpha } = shown
        const own = onTop(shown)
        return own ? [{ id: overlay.id, picture: own, rect: overlayRect(overlay, plan.out), alpha, transparent: overlay.transparent === true, underCamera: overlay.camera === true }] : []
      })
    : null
  const texts = seenAt(plan.texts, finT)
  const marks = seenAt(plan.marks, finT)
  const half = plan.shutterSec * 0.5
  let motion: SceneFrame['motion']
  let trail: SceneFrame['trail']
  if (half > 0) {
    let opens = finT - half
    let closes = finT + half
    const cuts = plan.path.cuts
    if (cuts) {
      for (let i = 0; i < cuts.length; i++) {
        const c = cuts[i]!
        if (c <= finT) {
          if (c > opens) opens = c
        } else {
          const lim = c - 1e-4
          if (lim < closes) closes = lim
        }
      }
    }
    motion = cameraStillOver(plan.path, opens, closes)
      ? { from: view, to: view }
      : { from: viewIn(plan, opens, aspect), to: viewIn(plan, closes, aspect) }
    if (cursor?.visible) {
      const before = cursorPosFromTrack(plan.cursorTrack, t - (finT - opens))
      trail = { from: before.visible ? before : cursor, to: cursorPosFromTrack(plan.cursorTrack, t + (closes - finT)) }
    }
  }
  const frame: SceneFrame = {
    out: plan.out,
    screen: plan.screen,
    view,
    layout,
    glass: plan.glasses.length > 0 ? glassAt(plan.glasses, finT) : null,
    style: plan.style,
    uiScale: plan.uiScale,
    t,
    picture,
    cursor,
    caption: plan.captionSettings ? captionStateAt(plan.captionSettings, t, true) : null,
    webcam: webcam && bubble && (layout || bubble.w > GONE_WIDTH) ? { picture: webcam, rect: bubble, ...(near && near.closer > 1 ? { near } : {}) } : null,
    backdropImage
  }
  if (motion) frame.motion = motion
  if (trail) frame.trail = trail
  if (hidden.length > 0) frame.hidden = hidden
  if (overlays && overlays.length > 0) frame.overlays = overlays
  if (texts) frame.texts = texts
  if (marks) frame.marks = marks
  return frame
}
