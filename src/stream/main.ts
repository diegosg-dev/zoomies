import type { StreamMessage, StreamWindowApi } from '../shared/ipc'
import { defaultProjectFile, type ScreenSize } from '../shared/recording/types'
import { browserKit } from '../shared/render/browserKit'
import { drawScene, type Picture } from '../shared/render/scene'
import { uiScaleFor } from '../shared/render/scenePlan'
import { defaultRenderStyle, styleFromProject } from '../shared/render/style'
import { STREAM_DELAY_SEC, StreamDirector, type StreamPicture } from '../shared/stream/director'

/**
 * The window OBS captures. It draws the same scene as the editor and the
 * export, STREAM_DELAY_SEC behind reality. The delay is held as compressed
 * video and only unpacked just before it is shown, so it costs next to no memory.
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
/** Unpack this far ahead of showing. */
const DECODE_AHEAD_SEC = 0.2

let director: StreamDirector | null = null
let blur = true
let screen: ScreenSize = { width: 1, height: 1 }
let decoder: VideoDecoder | null = null
let config: VideoDecoderConfig | null = null
let needKey = true
let waiting: { t: number; key: boolean; data: Uint8Array }[] = []
let decoded: VideoFrame[] = []
let frame: VideoFrame | null = null
let frames = 0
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

const openDecoder = (): void => {
  if (decoder && decoder.state !== 'closed') decoder.close()
  needKey = true
  decoder = new VideoDecoder({
    output: (f) => decoded.push(f),
    error: () => {
      decoder = null // reopened at the next complete picture, at most 2 s away
      needKey = true
    }
  })
  if (config) decoder.configure(config)
}

const onMessage = (m: StreamMessage): void => {
  clockOffset = Math.max(clockOffset, m.now - performance.now() / 1000)
  if (m.type === 'init') {
    // the window's real pixel size, so nothing is scaled twice
    canvas.width = m.picture.width
    canvas.height = m.picture.height
    screen = m.screen
    blur = m.look.motion.blur !== 0
    director = new StreamDirector(m.screen, { auto: m.look.autoZoom, speed: m.look.motion.speed ?? 'normal' })
  } else if (m.type === 'input') {
    director?.push([m.event])
  } else if (m.packet.kind === 'config') {
    config = {
      codec: m.packet.codec,
      description: m.packet.description,
      optimizeForLatency: true,
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    }
    openDecoder()
  } else {
    waiting.push({ t: m.t, key: m.packet.key, data: m.packet.data })
  }
}

const tick = (): void => {
  requestAnimationFrame(tick)
  if (!director) return
  const t = performance.now() / 1000 + clockOffset - STREAM_DELAY_SEC

  while (waiting[0] && waiting[0].t <= t + DECODE_AHEAD_SEC) {
    const p = waiting.shift()!
    if (needKey && !p.key) continue
    if (!decoder) openDecoder()
    needKey = false
    decoder!.decode(new EncodedVideoChunk({ type: p.key ? 'key' : 'delta', timestamp: Math.round(p.t * 1e6), data: p.data }))
  }
  while (decoded[0] && decoded[0].timestamp <= t * 1e6) {
    frame?.close()
    frame = decoded.shift()!
    frames++
  }
  ticks++
  const now = director.step(t)
  const last = before ?? now
  before = now
  if (!frame) return
  const glowing = now.cursor.clicks.some((c) => t - c.t < style.clickEffectSec)
  const round = (p: StreamPicture): string => [p.view.x, p.view.y, p.view.w, p.cursor.x, p.cursor.y].map((n) => n.toFixed(1)).join() + p.cursor.visible
  const look = `${frames} ${round(last)} ${round(now)}`
  if (!glowing && look === shown) return
  shown = look
  drawScene(ctx, kit, {
    out: { width: canvas.width, height: canvas.height },
    screen,
    view: now.view,
    motion: blur ? { from: last.view, to: now.view } : null,
    trail: blur && last.cursor.visible && now.cursor.visible ? { from: last.cursor, to: now.cursor } : null,
    style,
    uiScale: uiScaleFor(canvas, { width: canvas.width, height: 1080 }, false),
    t,
    picture: picture(frame, String(frames)),
    cursor: now.cursor,
    caption: null,
    webcam: null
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
