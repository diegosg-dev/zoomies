/** Record yourself on the pretend PC, then watch it through the app's own camera. */
import { C, box, drawBall, drawPointer, type Ctx } from './art'
import { DESK, drawDesk, exampleRecording, text } from './desktop'
import {
  buildPathFromSegments, cameraAt, collectClickActions, defaultPlannerOptions, planZoomSegments, visibleRect, withMotion,
  type CameraPath
} from './engine/planner/zoomPlanner'
import type { RecordedEvent, ZoomSpeed } from './engine/recording/types'
import { cursorStateAt, defaultCursorOptions } from './engine/render/cursor'

export const RECORD_SEC = 10

export interface Take {
  events: RecordedEvent[]
  durationSec: number
}

export interface Plan {
  path: CameraPath
  clicks: number
  /** how often the picture goes in, as a viewer would count it */
  zooms: number
  /** the closest it gets */
  peak: number
}

/** The app's strongest setting of "zoom strength". */
export const INSANE = 2

/**
 * Exactly what the app does with a recording: events in, camera out.
 * `strength` multiplies every automatic zoom, like the app's own setting.
 */
export function planTake(take: Take, speed: ZoomSpeed, strength = 1): Plan {
  const opts = withMotion(defaultPlannerOptions(DESK, take.durationSec), { speed })
  const segments = planZoomSegments(collectClickActions(take.events, opts), opts, take.events)
  const path = buildPathFromSegments(
    segments.map((s) => ({ ...s, zoom: Math.min(8, Math.max(1, s.zoom * strength)) })),
    take.events,
    opts
  )
  let zooms = 0
  let peak = 1
  let inside = false
  for (let t = 0; t <= take.durationSec; t += 1 / 60) {
    const z = cameraAt(path, t).zoom
    peak = Math.max(peak, z)
    if (!inside && z > 1.05) zooms++
    inside = z > 1.05
  }
  return { path, clicks: take.events.filter((e) => e.type === 'click').length, zooms, peak }
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
export function summary(p: Plan): string {
  if (p.clicks === 0) return 'No clicks, so nothing to zoom in on. Record again and press some buttons.'
  return `${plural(p.clicks, 'click')}, ${plural(p.zooms, 'zoom')}, 0 edits by you.`
}

const PAD = 60

/** One finished picture: background, rounded frame, zoomed content, click glow, big pointer. */
function drawFilm(c: Ctx, take: Take, path: CameraPath, t: number): void {
  const g = c.createLinearGradient(0, 0, DESK.width, DESK.height)
  g.addColorStop(0, '#ffb27a')
  g.addColorStop(1, '#c2185b')
  c.fillStyle = g
  c.fillRect(0, 0, DESK.width, DESK.height)
  const k0 = (DESK.width - PAD * 2) / DESK.width
  const [w, h] = [DESK.width * k0, DESK.height * k0]
  const [x, y] = [PAD, (DESK.height - h) / 2]
  for (let i = 5; i > 0; i--) box(c, x - i * 3, y + 14 - i * 3, w + i * 6, h + i * 6, 24 + i * 3, 'rgb(29 10 3 / 0.07)')
  const cam = cameraAt(path, t)
  const vis = visibleRect(cam, DESK)
  const k = w / vis.w
  c.save()
  c.beginPath()
  c.roundRect(x, y, w, h, 24)
  c.clip()
  c.translate(x, y)
  c.scale(k, k)
  c.translate(-vis.x, -vis.y)
  drawDesk(c, take.events, t)
  const cursor = cursorStateAt(take.events, t, defaultCursorOptions())
  for (const click of cursor.clicks) {
    const u = (t - click.t) / 0.45
    if (u >= 1) continue
    c.globalAlpha = (1 - u) * 0.75
    c.strokeStyle = C.ball
    c.lineWidth = 12 * (1 - u) + 2
    c.beginPath()
    c.arc(click.x, click.y, 14 + 46 * (1 - (1 - u) ** 2), 0, Math.PI * 2)
    c.stroke()
    c.globalAlpha = 1
  }
  if (cursor.visible) drawPointer(c, cursor.x, cursor.y, 66 / Math.sqrt(cam.zoom))
  c.restore()
}

export function startDemo(root: HTMLElement, calm: MediaQueryList): void {
  const $ = <T extends HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!
  const canvas = $<HTMLCanvasElement>('pc')
  const strip = $<HTMLCanvasElement>('curve')
  const recordBtn = $<HTMLButtonElement>('record')
  const replayBtn = $<HTMLButtonElement>('replay')
  const exampleBtn = $<HTMLButtonElement>('example')
  const insane = $<HTMLInputElement>('insane')
  const status = $('demo-status')
  const speeds = [...root.querySelectorAll<HTMLInputElement>('input[name=speed]')]
  const c = canvas.getContext('2d')!

  let mode: 'still' | 'recording' | 'playing' = 'still'
  let take: Take = exampleRecording()
  let own = false
  let speed: ZoomSpeed = 'normal'
  let plan = planTake(take, speed)
  let started = 0
  let at = 1.9
  let frame = 0
  let touched = false

  const size = (el: HTMLCanvasElement): void => {
    const r = el.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    el.width = Math.max(1, Math.round(r.width * dpr))
    el.height = Math.max(1, Math.round(r.height * dpr))
  }

  const drawStrip = (): void => {
    const s = strip.getContext('2d')!
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const [w, h] = [strip.width / dpr, strip.height / dpr]
    s.setTransform(dpr, 0, 0, dpr, 0, 0)
    s.clearRect(0, 0, w, h)
    const pad = 12
    const span = mode === 'recording' ? RECORD_SEC : take.durationSec
    const X = (t: number): number => pad + (t / span) * (w - pad * 2)
    box(s, 0, h - 26, w, 26, 13, '#c93511')
    if (mode === 'recording') {
      box(s, 0, h - 26, Math.max(26, X(at) + pad), 26, 13, C.ink)
    } else {
      const Y = (z: number): number => h - 26 - ((z - 1) / Math.max(0.5, plan.peak - 1)) * (h - 34)
      s.beginPath()
      s.moveTo(X(0), h - 14)
      for (let i = 0; i <= 240; i++) s.lineTo(X((span * i) / 240), Y(cameraAt(plan.path, (span * i) / 240).zoom))
      s.lineTo(X(span), h - 14)
      s.fillStyle = C.ink
      s.fill()
    }
    for (const e of take.events) if (e.type === 'click' && e.t <= span) drawBall(s, X(e.t), h - 13, 8, 0.5)
    if (mode !== 'recording') box(s, X(at) - 2, 0, 4, h, 2, C.white)
  }

  const draw = (): void => {
    const k = canvas.width / DESK.width
    c.setTransform(k, 0, 0, k, 0, 0)
    if (mode === 'recording') {
      drawDesk(c, take.events, at)
      box(c, DESK.width / 2 - 92, 18, 184, 52, 26, C.ink)
      disc(c, DESK.width / 2 - 62, 44, at % 1 < 0.6 ? 10 : 7)
      text(c, `${Math.max(0, RECORD_SEC - at).toFixed(1)} s left`, DESK.width / 2 - 40, 52, 24, 650, C.white)
    } else drawFilm(c, take, plan.path, at)
    drawStrip()
  }
  const disc = (x: Ctx, px: number, py: number, r: number): void => {
    x.fillStyle = C.ember
    x.beginPath()
    x.arc(px, py, r, 0, Math.PI * 2)
    x.fill()
  }

  const wake = (): void => {
    if (!frame) frame = requestAnimationFrame(tick)
  }
  const tick = (now: number): void => {
    frame = 0
    if (mode === 'still') return
    at = (now - started) / 1000
    if (mode === 'recording' && at >= RECORD_SEC) return finish()
    if (mode === 'playing' && at >= take.durationSec) {
      at = take.durationSec
      mode = 'still'
      labels()
    }
    draw()
    if (mode !== 'still') wake()
  }

  const labels = (): void => {
    root.dataset.mode = mode
    recordBtn.textContent = mode === 'recording' ? 'Stop' : own ? 'Record again' : 'Record'
    replayBtn.disabled = mode === 'recording'
    exampleBtn.disabled = mode === 'recording'
    exampleBtn.hidden = !own
    for (const s of [...speeds, insane]) s.disabled = mode === 'recording'
  }
  const play = (): void => {
    plan = planTake(take, speed, insane.checked ? INSANE : 1)
    status.textContent = own ? summary(plan) : `An example: ${summary(plan)}`
    mode = 'playing'
    started = performance.now()
    labels()
    wake()
  }
  const finish = (): void => {
    if (mode !== 'recording') return
    // leave time for the last zoom to be seen
    take.durationSec = Math.max(2, Math.min(RECORD_SEC, at) + 1)
    own = true
    play()
  }
  const record = (): void => {
    take = { events: [], durationSec: RECORD_SEC }
    mode = 'recording'
    started = performance.now()
    status.textContent = 'Recording. Click anything on the pretend PC.'
    labels()
    wake()
    canvas.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' })
  }

  const where = (e: PointerEvent): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * DESK.width, y: ((e.clientY - r.top) / r.height) * DESK.height }
  }
  let lastMove = -1
  canvas.addEventListener('pointermove', (e) => {
    if (mode !== 'recording') return
    const t = (performance.now() - started) / 1000
    if (t - lastMove < 1 / 60 && t >= lastMove) return
    lastMove = t
    take.events.push({ t, type: 'move', ...where(e) })
  })
  canvas.addEventListener('pointerdown', (e) => {
    if (mode !== 'recording') return
    e.preventDefault()
    const t = (performance.now() - started) / 1000
    take.events.push({ t, type: 'move', ...where(e) }, { t, type: 'click', ...where(e), button: 'left' })
  })
  recordBtn.addEventListener('click', () => {
    touched = true
    if (mode === 'recording') finish()
    else record()
  })
  replayBtn.addEventListener('click', () => {
    touched = true
    play()
  })
  exampleBtn.addEventListener('click', () => {
    take = exampleRecording()
    own = false
    play()
  })
  for (const s of speeds) {
    s.addEventListener('change', () => {
      speed = s.value as ZoomSpeed
      touched = true
      play()
    })
  }

  insane.addEventListener('change', () => {
    touched = true
    play()
  })

  status.textContent = `An example: ${summary(plan)}`
  labels()
  new ResizeObserver(() => {
    size(canvas)
    size(strip)
    draw()
  }).observe(canvas)
  void document.fonts.load('750 20px "Mona Sans"').then(draw)
  const seen = new IntersectionObserver(
    (entries) => {
      if (!entries[0]?.isIntersecting) return
      seen.disconnect()
      if (!touched && !calm.matches) play()
    },
    { threshold: 0.6 }
  )
  seen.observe(canvas)
}
