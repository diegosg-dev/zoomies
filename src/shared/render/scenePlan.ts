import { captionStateAt } from '../captions/captions'
import { effectiveCameraPath, effectiveZoomSegments } from '../planner/projectEdits'
import { followVertically, portraitRect } from '../planner/verticalPlanner'
import { bubbleAt, defaultWebcamBubbleOptions, planWebcamBubble, type BubblePath } from '../planner/webcamBubble'
import { cameraAt, visibleRect, type CameraPath } from '../planner/zoomPlanner'
import type { RecordingMeta } from '../recording/io'
import type { Rect, ScreenSize } from '../recording/types'
import { cursorStateAt, defaultCursorOptions } from './cursor'
import { contentRect, type Picture, type SceneFrame } from './scene'
import { defaultRenderStyle, styleFromProject, type RenderStyle } from './style'

export type VideoAspect = '16:9' | '9:16'
export const PORTRAIT = 9 / 16

export interface ScenePlan {
  meta: RecordingMeta
  screen: ScreenSize
  out: ScreenSize
  vertical: boolean
  path: CameraPath
  style: RenderStyle
  uiScale: number
  bubble: BubblePath | null
  captions: boolean
}

export interface ScenePlanOptions {
  out: ScreenSize
  aspect?: VideoAspect
  /** size of the webcam picture; null or absent = no webcam */
  webcam?: ScreenSize | null
  style?: Partial<RenderStyle>
  captions?: boolean
}

/** Style sizes are pixels of a 1080p video; this converts them to output pixels. */
export const uiScaleFor = (out: ScreenSize, screen: ScreenSize, vertical: boolean): number =>
  vertical ? out.width / 1080 : out.height / Math.min(1080, screen.height)

const even = (n: number): number => Math.max(2, 2 * Math.round(n / 2))

/** Output size of an export; h264 needs even dimensions. */
export function outputSize(screen: ScreenSize, aspect: VideoAspect = '16:9', scale = 1): ScreenSize {
  const height = even(screen.height * scale)
  return { width: aspect === '9:16' ? even(height * PORTRAIT) : even(screen.width * scale), height }
}

/** Size used by the app: vertical videos are always full 1080x1920, whatever the screen. */
export function appOutputSize(screen: ScreenSize, aspect: VideoAspect): ScreenSize {
  if (aspect === '9:16') return { width: 1080, height: 1920 }
  // encoders and YouTube both stop being comfortable above 4K
  return outputSize(screen, aspect, Math.min(1, 3840 / screen.width, 2160 / screen.height))
}

/** Everything about the finished video that does not change from frame to frame. */
/**
 * Vertical videos are watched on a phone held at arm's length: bigger letters
 * and pointer. The captions sit above the webcam and above the title and
 * buttons that Shorts and TikTok put over the bottom of the picture.
 */
const VERTICAL_STYLE: Partial<RenderStyle> = { captionFontPx: 66, captionBottomMarginPx: 330, cursorScalePx: 54 }

export function planScene(meta: RecordingMeta, opts: ScenePlanOptions): ScenePlan {
  const screen: ScreenSize = { width: meta.manifest.screen.width, height: meta.manifest.screen.height }
  const { out } = opts
  const vertical = opts.aspect === '9:16'
  const base = effectiveCameraPath(meta)
  const path = vertical ? followVertically(base, meta.events.events, PORTRAIT) : base
  const style: RenderStyle = {
    ...defaultRenderStyle(),
    ...(vertical ? VERTICAL_STYLE : {}),
    ...styleFromProject(meta.project),
    ...(opts.style ?? {})
  }
  const uiScale = uiScaleFor(out, screen, vertical)

  let bubble: BubblePath | null = null
  if (opts.webcam && opts.webcam.width > 0 && opts.webcam.height > 0) {
    const c = contentRect(out, vertical ? PORTRAIT : screen.width / screen.height, style.paddingPx * uiScale)
    bubble = planWebcamBubble(path, effectiveZoomSegments(meta), {
      ...defaultWebcamBubbleOptions(
        screen,
        meta.manifest.durationSec,
        c.w / c.h,
        opts.webcam.width / opts.webcam.height
      ),
      ...(vertical ? { viewAspect: PORTRAIT, widthFrac: 0.36 } : {})
    })
  }
  const captions = opts.captions ?? meta.project.captions?.enabled ?? false
  return { meta, screen, out, vertical, path, style, uiScale, bubble, captions }
}

/** The part of the screen the camera shows at original-timeline time t. */
export function viewAt(plan: ScenePlan, t: number): Rect {
  const cam = cameraAt(plan.path, t)
  return plan.vertical
    ? portraitRect(cam.cx, cam.cy, cam.zoom, plan.screen, PORTRAIT)
    : visibleRect(cam, plan.screen)
}

/** Describe the video frame at original-timeline time t, ready for drawScene. */
export function sceneAt(plan: ScenePlan, t: number, picture: Picture, webcam: Picture | null = null): SceneFrame {
  const { meta } = plan
  const { captions } = meta.project
  return {
    out: plan.out,
    screen: plan.screen,
    view: viewAt(plan, t),
    style: plan.style,
    uiScale: plan.uiScale,
    t,
    picture,
    cursor: meta.manifest.cursorInVideo ? null : cursorStateAt(meta.events.events, t, defaultCursorOptions()),
    caption: plan.captions && captions ? captionStateAt({ ...captions, enabled: true }, t) : null,
    webcam: webcam && plan.bubble ? { picture: webcam, rect: bubbleAt(plan.bubble, t) } : null
  }
}
