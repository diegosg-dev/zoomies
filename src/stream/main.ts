import type { StreamMessage, StreamWindowApi } from '../shared/ipc'
import { defaultProjectFile, type Rect, type SceneView, type ScreenSize, type ZoomSpeed } from '../shared/recording/types'
import { browserKit } from '../shared/render/browserKit'
import { drawScene, type Picture } from '../shared/render/scene'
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
const ctx = canvas.getContext('2d', { alpha: false })!
const kit = browserKit()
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
  face = new LiveFace({ out: out(), screen, webcam: cam.size, paddingPx: style.paddingPx, uiScale: uiScale(), circle: style.webcamCircle, speed })
  if (early) face.show(early.view, early.t)
  camera = cam
}

const onMessage = (m: StreamMessage): void => {
  clockOffset = Math.max(clockOffset, m.now - performance.now() / 1000)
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
    video.configure({
      codec: m.packet.codec,
      description: m.packet.description,
      optimizeForLatency: true,
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    })
  } else {
    video.add({ t: m.t, key: m.packet.key, data: m.packet.data })
  }
}

const tick = (): void => {
  requestAnimationFrame(tick)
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
  drawScene(ctx, kit, {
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

api.onMessage(onMessage)
requestAnimationFrame(tick)
setInterval(() => {
  api.fps(ticks)
  ticks = 0
}, 1000)
api.ready()
