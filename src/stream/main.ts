import type { StreamMessage, StreamWindowApi } from '../shared/ipc'
import { defaultProjectFile, type Rect, type SceneView, type ScreenSize, type ZoomSpeed } from '../shared/recording/types'
import { browserKit } from '../shared/render/browserKit'
import { composeScene, drawScene, type Picture, type SceneFrame } from '../shared/render/scene'
import { uiScaleFor } from '../shared/render/scenePlan'
import { defaultRenderStyle, styleFromProject } from '../shared/render/style'
import { STREAM_DELAY_SEC, StreamDirector, type StreamPicture } from '../shared/stream/director'
import { LiveFace } from '../shared/stream/face'
import { LiveCamera } from './camera'
import { DelayedVideo } from './delayed'

/**
 * The window OBS captures. It draws the same scene as the editor and the
 * export, STREAM_DELAY_SEC behind reality.
 */
declare global {
  interface Window {
    stream: StreamWindowApi
  }
}

const api = window.stream
const canvas = document.querySelector<HTMLCanvasElement>('#view')!
// Render directly onto the display canvas via WebGL2 (zero 2D Skia copy, 1 video texture slot per track)
const kit = browserKit(false, { canvas, poolSlots: 1, cacheBare: false })
const directGpu = kit.optics !== null
const ctx2d = directGpu ? null : canvas.getContext('2d', { alpha: false })
let fallback: { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } | null = null
const style = { ...defaultRenderStyle(), ...styleFromProject(defaultProjectFile()) }

let director: StreamDirector | null = null
let blur = true
let screen: ScreenSize = { width: 1, height: 1 }
const video = new DelayedVideo()
let camera: LiveCamera | null = null
let face: LiveFace | null = null
/** chosen before the camera was there */
let early: { view: SceneView; t: number } | null = null
/** main process's clock minus ours; messages can only be late, so the largest seen is the truest */
let clockOffset = -Infinity
let ticks = 0
let before: StreamPicture | null = null
/** what the window shows now; drawing it again would only cost power */
let shown = ''
let stopped = false
let raf = 0

const cleanup = (): void => {
  if (stopped) return
  stopped = true
  cancelAnimationFrame(raf)
  clearInterval(fpsTimer)
  video.close()
  camera?.close()
  camera = null
  if (fallback) {
    fallback.canvas.width = 0
    fallback.canvas.height = 0
    fallback = null
  }
  kit.dispose()
  canvas.width = 0
  canvas.height = 0
}

const picture = (f: VideoFrame, key: string): Picture => ({
  width: f.displayWidth,
  height: f.displayHeight,
  draw: (c, ...rect) => c.drawImage(f, ...rect),
  texture: () => ({ width: f.displayWidth, height: f.displayHeight, key, send: (take) => take(f) })
})

const clock = (): number => performance.now() / 1000 + clockOffset
const out = (): ScreenSize => ({ width: canvas.width, height: canvas.height })
const uiScale = (): number => uiScaleFor(canvas, { width: canvas.width, height: 1080 }, false)

/** Only a part of the picture: without the camera the stream goes on. */
const openCamera = async (id: string, speed: ZoomSpeed): Promise<void> => {
  const cam = await LiveCamera.open(id, clock)
  if (stopped) {
    cam.close()
    return
  }
  face = new LiveFace({ out: out(), screen, webcam: cam.size, paddingPx: style.paddingPx, uiScale: uiScale(), circle: style.webcamCircle, speed })
  if (early) face.show(early.view, early.t)
  camera = cam
}

const onMessage = (m: StreamMessage): void => {
  if (stopped) return
  clockOffset = Math.max(clockOffset, m.now - performance.now() / 1000)
  if (m.type === 'close') {
    cleanup()
    api.closed()
    return
  }
  if (m.type === 'init') {
    // the window's real pixel size, so nothing is scaled twice
    canvas.width = m.picture.width
    canvas.height = m.picture.height
    screen = m.screen
    blur = m.look.motion.blur !== 0
    const { webcam } = m.look
    if (webcam !== null) void openCamera(webcam, m.look.motion.speed ?? 'normal').catch((e: unknown) => {
      console.error('camera:', e)
      api.noCamera()
    })
    director = new StreamDirector(m.screen, { auto: m.look.autoZoom, speed: m.look.motion.speed ?? 'normal' })
  } else if (m.type === 'input') {
    director?.push([m.event])
  } else if (m.type === 'view') {
    if (face) face.show(m.view, m.t)
    else early = m
  } else if (m.packet.kind === 'config') {
    // On <=4 GB RAM PCs, software H.264 decode avoids allocating a ~150 MB DXVA GPU decode pool;
    // on larger machines hardware decode keeps CPU around ~6% so OBS/games have more headroom.
    const memGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    const preferSoftware = memGb !== undefined && memGb <= 4 && screen.width * screen.height <= 1920 * 1200
    video.configure({
      codec: m.packet.codec,
      description: m.packet.description,
      optimizeForLatency: true,
      ...(preferSoftware ? { hardwareAcceleration: 'prefer-software' } : {}),
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    })
  } else {
    video.add({ t: m.t, key: m.packet.key, data: m.packet.data })
  }
}

const drawFrame = (scene: SceneFrame): void => {
  if (directGpu) {
    if (composeScene(kit, scene)) {
      // Release any temporary transition canvas once back on the direct GPU path
      if (fallback) {
        fallback.canvas.width = 0
        fallback.canvas.height = 0
        fallback = null
      }
      return
    }
    if (!fallback || fallback.canvas.width !== scene.out.width || fallback.canvas.height !== scene.out.height) {
      const c = new OffscreenCanvas(scene.out.width, scene.out.height)
      fallback = { canvas: c, ctx: c.getContext('2d', { alpha: false })! }
    }
    drawScene(fallback.ctx, kit, scene)
    kit.optics!.presentImage(fallback.canvas, scene.out.width, scene.out.height)
  } else if (ctx2d) {
    drawScene(ctx2d, kit, scene)
  }
}

const tick = (): void => {
  if (stopped) return
  raf = requestAnimationFrame(tick)
  if (!director) return
  const t = clock() - STREAM_DELAY_SEC
  const frame = video.at(t)
  const taken = camera?.at(t) ?? null
  ticks++
  const now = director.step(t)
  const last = before ?? now
  before = now
  const place = face?.step(t, now.view, screen.width / now.view.w, now.cursor) ?? null
  if (!frame) return
  const glowing = now.cursor.clicks.some((c) => t - c.t < style.clickEffectSec)
  const round = (p: StreamPicture): string => [p.view.x, p.view.y, p.view.w, p.cursor.x, p.cursor.y].map((n) => n.toFixed(1)).join() + p.cursor.visible
  const at = (r: Rect): string => [r.x, r.y, r.w, r.h].map((n) => n.toFixed(4)).join()
  const beside = taken && place ? `${camera!.video.count} ${at(place.rect)} ${place.layout ? at(place.layout.webcam) : ''}` : ''
  const look = `${video.count} ${round(last)} ${round(now)} ${beside}`
  if (!glowing && look === shown) return
  shown = look
  drawFrame({
    out: out(),
    screen,
    view: now.view,
    motion: blur ? { from: last.view, to: now.view } : null,
    trail: blur && last.cursor.visible && now.cursor.visible ? { from: last.cursor, to: now.cursor } : null,
    style,
    uiScale: uiScale(),
    t,
    picture: picture(frame, String(video.count)),
    layout: taken && place ? place.layout : null,
    cursor: now.cursor,
    caption: null,
    webcam: taken && place ? { picture: picture(taken, `face ${camera!.video.count}`), rect: place.rect } : null
  })
}

const report = (e: unknown): void => api.failed(e instanceof Error ? e.message : String(e))
window.addEventListener('error', (e) => report(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => report(e.reason))
window.addEventListener('pagehide', cleanup)

api.onMessage(onMessage)
raf = requestAnimationFrame(tick)
const fpsTimer = setInterval(() => {
  api.fps(ticks)
  ticks = 0
}, 1000)
api.ready()
