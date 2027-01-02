import { createCanvas, GlobalFonts, ImageData } from '@napi-rs/canvas'
import { createRequire } from 'node:module'
import type { CaptionOverlay } from '../captions/captions'
import { portraitRect } from '../planner/verticalPlanner'
import { cameraAt, visibleRect, type CameraPath } from '../planner/zoomPlanner'
import type { Rect, ScreenSize } from '../recording/types'
import type { CursorState } from './cursor'
import { CAPTION_FONT, drawScene, SceneKit, type Ctx2D, type Picture, type SceneFrame } from './scene'
import { uiScaleFor } from './scenePlan'
import type { RenderStyle } from './style'

export { defaultRenderStyle, type RenderStyle, type Rgb } from './style'

/**
 * Runs the shared scene drawing without a browser, on plain RGBA buffers. Used
 * by the tests and the development scripts only; the app draws the same scene
 * on Chromium's own canvas and does not ship this module.
 */

const require = createRequire(import.meta.url)
if (!GlobalFonts.has(CAPTION_FONT)) {
  GlobalFonts.registerFromPath(require.resolve('@fontsource/inter/files/inter-latin-700-normal.woff2'), CAPTION_FONT)
}

export interface RenderOptions {
  screen: ScreenSize
  out: ScreenSize
  style: RenderStyle
  /** portrait view aspect (w/h) for vertical exports; omit for landscape */
  viewAspect?: number
}

export interface FrameInput {
  width: number
  height: number
  data: Uint8Array
}

export interface FrameOutput {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface WebcamOverlay {
  input: FrameInput
  rect: Rect
}

export const nodeKit = (): SceneKit =>
  new SceneKit((w, h) => {
    const c = createCanvas(w, h)
    return { ctx: c.getContext('2d') as unknown as Ctx2D, image: c as unknown as CanvasImageSource }
  })

/** A picture backed by an RGBA buffer that can be refilled for every frame. */
export function bufferPicture(input: FrameInput): Picture & { update(): void } {
  const c = createCanvas(input.width, input.height)
  const ctx = c.getContext('2d')
  const update = (): void => {
    const d = input.data
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(d.buffer, d.byteOffset, d.byteLength), input.width, input.height),
      0,
      0
    )
  }
  update()
  return {
    width: input.width,
    height: input.height,
    // Expose backing canvas so drawWebcam uses fast pattern fill instead of slow per-frame clip()
    image: () => c as unknown as CanvasImageSource,
    update,
    draw: (target, ...rect) => target.drawImage(c as unknown as CanvasImageSource, ...rect)
  }
}

/** Draws scenes on one reused canvas and hands back their pixels. */
export function createRasterizer(width: number, height: number): (frame: SceneFrame) => Uint8ClampedArray {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const kit = nodeKit()
  return (frame) => {
    drawScene(ctx as unknown as Ctx2D, kit, frame)
    return ctx.getImageData(0, 0, width, height).data as Uint8ClampedArray
  }
}

export function renderFrame(
  input: FrameInput,
  path: CameraPath,
  t: number,
  cursor: CursorState,
  opts: RenderOptions,
  out: FrameOutput,
  caption?: CaptionOverlay | null,
  webcam?: WebcamOverlay | null
): void {
  const cam = cameraAt(path, t)
  const data = createRasterizer(out.width, out.height)({
    out: { width: out.width, height: out.height },
    screen: opts.screen,
    view: opts.viewAspect
      ? portraitRect(cam.cx, cam.cy, cam.zoom, opts.screen, opts.viewAspect)
      : visibleRect(cam, opts.screen),
    style: opts.style,
    uiScale: uiScaleFor(out, opts.screen, opts.viewAspect !== undefined),
    t,
    picture: bufferPicture(input),
    cursor,
    caption: caption ?? null,
    webcam: webcam ? { picture: bufferPicture(webcam.input), rect: webcam.rect } : null
  })
  out.data.set(data)
}
