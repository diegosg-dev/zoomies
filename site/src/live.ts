/** Take the wheel: what the visitor does on one screen, and what OBS gets from it a second later. */
import { C, box, disc, drawHead, drawPointer, type Ctx } from './art'
import { DESK, drawDesk } from './desktop'
import { zoomOnArea, type HeldZoom } from './engine/planner/liveCamera'
import type { Rect, SceneView } from './engine/recording/types'
import { WIDE, drawBackdrop, drawScreen, drawShadow } from './film'
import { Live, type OnAir, type Spot } from './onair'

/** The one who streams, looking at the screen. */
function drawFace(c: Ctx, r: Rect, radius: number, t: number): void {
  c.save()
  c.beginPath()
  c.roundRect(r.x, r.y, r.w, r.h, radius)
  c.clip()
  c.fillStyle = C.ball
  c.fillRect(r.x, r.y, r.w, r.h)
  const T = Math.min(r.h * (r.h < 260 ? 0.42 : 0.34), r.w * 0.3)
  c.translate(r.x + r.w * 0.56, r.y + r.h * 0.5 + Math.sin(t * 3.1) * T * 0.04)
  c.scale(-1, 1)
  disc(c, 0, 0, T * 1.55, '#d3e024')
  box(c, -T * 0.72, T * 0.1, T * 0.95, r.h, T * 0.42, C.coat)
  box(c, -T * 0.78, T * 0.62, T * 1.07, T * 0.2, T * 0.06, C.ember)
  c.rotate(Math.sin(t * 2.3) * 0.05)
  drawHead(c, T, 0, 0)
  c.restore()
}

function drawOnAir(c: Ctx, live: Live, p: OnAir): void {
  drawBackdrop(c, WIDE.w, WIDE.h)
  const { layout, rect } = p.face
  const s = WIDE.screen
  if (!layout?.covered) {
    const place = layout?.screen ?? s
    drawShadow(c, place)
    drawScreen(c, place, p.view, p.zoom, live.clicks, p.t, p.cursor)
  }
  const cam = layout?.webcam ?? { x: s.x + rect.x * s.w, y: s.y + rect.y * s.h, w: rect.w * s.w, h: rect.h * s.h }
  drawShadow(c, cam)
  drawFace(c, cam, 24, p.t)
}

/** What happens by itself until somebody takes over. Places in pixels of the pretend PC. */
interface Cue {
  t: number
  /** the pointer arrives here */
  to?: Spot
  act?: (g: Ghost) => void
  say?: string
}
interface Ghost {
  live: Live
  keys(on: boolean): void
  area(a: Spot, b: Spot | null): void
}
const THROW = { x: 330, y: 410 }
const [CORNER_A, CORNER_B] = [{ x: 905, y: 400 }, { x: 1495, y: 712 }]
const press = (p: Spot) => (g: Ghost): void => {
  g.live.down(p)
  g.live.up(p)
}
const SQUARES = [[1038, 547], [1146, 547], [984, 601], [1092, 655]].map(([x, y]) => ({ x: x!, y: y! }))
export const CUES: Cue[] = [
  { t: 0, say: 'You click, and it zooms in by itself.' },
  { t: 1.4, to: THROW, act: press(THROW) },
  { t: 4, to: THROW },
  { t: 5, to: CORNER_A, act: (g) => { g.keys(true); g.area(CORNER_A, null) }, say: 'You hold Ctrl + Alt and drag: it shows exactly that part.' },
  { t: 6.4, to: CORNER_B, act: (g) => { g.area(CORNER_A, CORNER_B); g.keys(false) } },
  ...SQUARES.map((p, i): Cue => ({ t: 7.6 + i * 0.7, to: p, act: press(p) })),
  { t: 11, act: (g) => g.live.show('side'), say: 'You press Ctrl + Alt + Left: your face gets more room.' },
  { t: 13.6, act: (g) => g.live.whole(), say: 'You hold Ctrl + Alt and click: back to the whole screen.' },
  { t: 14.6, act: (g) => g.live.show('screen') },
  { t: 17, to: { x: 800, y: 560 } }
]

export function startLive(root: HTMLElement, calm: MediaQueryList): void {
  const $ = <T extends HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!
  const mine = $<HTMLCanvasElement>('mine')
  const theirs = $<HTMLCanvasElement>('theirs')
  const keysBtn = $<HTMLButtonElement>('hold')
  const status = $('live-status')
  const [m, o] = [mine.getContext('2d')!, theirs.getContext('2d')!]
  const views = [...root.querySelectorAll<HTMLInputElement>('input[name=view]')]

  const live = new Live()
  let onAir = live.step(0)
  /** Ctrl and Alt: on the keyboard, or with the button for whoever has none */
  let [pressed, latched] = [false, false]
  let drawing: HeldZoom | null | undefined
  let ghost = true
  let near = false
  let frame = 0
  let last = 0
  let [cue, round, from] = [0, 0, { ...live.pointer }]
  /** when the ghost's drag began, to draw it growing */
  let dragFrom: Spot | null = null

  const steering = (): boolean => pressed || latched
  const tell = (s: string): void => {
    if (status.textContent !== s) status.textContent = s
  }

  /* ---------- drawing ---------- */
  const drawMine = (): void => {
    const k = mine.width / DESK.width
    m.setTransform(k, 0, 0, k, 0, 0)
    drawDesk(m, live.clicks, live.now)
    if (steering()) {
      const aim = drawing === undefined ? live.aim : drawing ? { cx: drawing.x, cy: drawing.y, zoom: drawing.zoom } : { cx: 0.5, cy: 0.5, zoom: 1 }
      if (aim.zoom > 1.01) {
        const [w, h] = [DESK.width / aim.zoom, DESK.height / aim.zoom]
        const [x, y] = [aim.cx * DESK.width - w / 2, aim.cy * DESK.height - h / 2]
        m.fillStyle = 'rgb(29 10 3 / 0.42)'
        m.beginPath()
        m.rect(0, 0, DESK.width, DESK.height)
        m.roundRect(x, y, w, h, 14)
        m.fill('evenodd')
        m.strokeStyle = C.ember
        m.lineWidth = 8
        m.beginPath()
        m.roundRect(x, y, w, h, 14)
        m.stroke()
      }
      m.strokeStyle = C.ember
      m.lineWidth = 14
      m.strokeRect(0, 0, DESK.width, DESK.height)
    }
    if (ghost) drawPointer(m, live.pointer.x, live.pointer.y, 62)
  }
  const draw = (): void => {
    drawMine()
    const k = theirs.width / WIDE.w
    o.setTransform(k, 0, 0, k, 0, 0)
    drawOnAir(o, live, onAir)
  }
  const labels = (): void => {
    keysBtn.textContent = steering() ? 'Holding Ctrl + Alt' : 'Hold Ctrl + Alt'
    keysBtn.setAttribute('aria-pressed', String(steering()))
    mine.dataset.steering = String(steering())
    for (const v of views) v.checked = v.value === live.view
  }

  /* ---------- the example ---------- */
  const g: Ghost = {
    live,
    keys(on) {
      latched = on
      labels()
    },
    area(a, b) {
      dragFrom = b ? null : a
      if (!b) return
      live.steer({ kind: 'area', zoom: areaOf(a, b) })
      drawing = undefined
    }
  }
  const haunt = (): void => {
    const t = live.now - round
    const next = CUES[cue]
    if (!next) {
      ;[cue, round] = [0, live.now]
      return
    }
    if (next.to) {
      // sets off at most a second before it has to be there
      const start = Math.max(CUES[cue - 1]?.t ?? 0, next.t - 1.1)
      const u = Math.max(0, Math.min(1, (t - start) / Math.max(0.01, next.t - start)))
      const e = u * u * (3 - 2 * u)
      if (t > start) live.move({ x: from.x + (next.to.x - from.x) * e, y: from.y + (next.to.y - from.y) * e })
      if (dragFrom) drawing = areaOf(dragFrom, live.pointer)
    }
    if (t < next.t) return
    if (next.say) tell(`Example: ${next.say}`)
    next.act?.(g)
    labels()
    if (next.to) from = { ...next.to }
    cue++
  }
  const step = (dt: number): void => {
    if (ghost) haunt()
    onAir = live.step(dt)
  }

  /* ---------- the clock ---------- */
  const wake = (): void => {
    if (!frame && near && !(calm.matches && ghost)) frame = requestAnimationFrame(tick)
  }
  const tick = (now: number): void => {
    frame = 0
    step(Math.min(0.05, Math.max(0, (now - last) / 1000)))
    last = now
    draw()
    wake()
  }

  /* ---------- the visitor ---------- */
  const takeOver = (): void => {
    if (!ghost) return
    ghost = false
    dragFrom = null
    drawing = undefined
    latched = false
    // a fresh start: nothing held by the example
    if (live.held) live.whole()
    if (live.view !== 'screen') live.show('screen')
    labels()
    tell('Your turn. Click anything on your screen, or hold Ctrl + Alt and drag.')
    last = performance.now()
    wake()
  }
  const where = (e: MouseEvent): Spot => {
    const r = mine.getBoundingClientRect()
    const part = (v: number): number => Math.max(0, Math.min(1, v))
    return { x: part((e.clientX - r.left) / r.width) * DESK.width, y: part((e.clientY - r.top) / r.height) * DESK.height }
  }
  const part = (p: Spot): Spot => ({ x: p.x / DESK.width, y: p.y / DESK.height })
  const level = (): void => tell(live.held ? `You set the zoom to ${live.aim.zoom.toFixed(1)}×. Viewers see it a second later.` : 'Back to the whole screen. From here it zooms by itself again.')

  let start: { x: number; y: number; at: Spot; far: boolean; aiming: boolean } | null = null
  mine.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    takeOver()
    const at = where(e)
    start = { x: e.clientX, y: e.clientY, at, far: false, aiming: steering() }
    mine.setPointerCapture(e.pointerId)
    if (start.aiming) return e.preventDefault()
    live.down(at)
    tell(live.held ? 'You’re holding the zoom, so a click doesn’t move it. Hold Ctrl + Alt and click to let go.' : 'You clicked, and it zooms in by itself. Viewers see it a second later.')
  })
  mine.addEventListener('pointermove', (e) => {
    // scrolling past is not taking part
    if (ghost && (e.pointerType !== 'mouse' || (e.movementX === 0 && e.movementY === 0))) return
    takeOver()
    const at = where(e)
    if (!start?.aiming) return live.move(at)
    start.far ||= Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5
    if (start.far) drawing = areaOf(start.at, at)
  })
  const release = (e: PointerEvent): void => {
    const s = start
    start = null
    drawing = undefined
    if (!s) return
    const at = where(e)
    if (!s.aiming) return live.up(at)
    if (e.type === 'pointercancel') return
    if (s.far) live.steer({ kind: 'area', zoom: areaOf(s.at, at) })
    else live.steer({ kind: 'click', ...part(at) })
    level()
  }
  mine.addEventListener('pointerup', release)
  mine.addEventListener('pointercancel', release)
  mine.addEventListener('wheel', (e) => {
    // without the keys the wheel belongs to the page
    if (!steering()) return
    e.preventDefault()
    takeOver()
    live.steer({ kind: 'wheel', steps: -e.deltaY / (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 100 : 3), ...part(where(e)) })
    level()
  }, { passive: false })

  const keys = (e: KeyboardEvent): void => {
    const on = e.ctrlKey && e.altKey && near
    if (on === pressed) return
    if (on) takeOver()
    pressed = on
    labels()
  }
  window.addEventListener('keydown', keys)
  window.addEventListener('keyup', keys)
  window.addEventListener('blur', () => {
    pressed = false
    labels()
  })
  keysBtn.addEventListener('click', () => {
    const on = !latched
    takeOver()
    latched = on
    labels()
    tell(on ? 'The mouse steers the zoom now. Drag around something on your screen, or turn the wheel.' : 'The mouse clicks on the PC again.')
  })
  for (const [id, steps] of [['closer', 1], ['wider', -1]] as const) {
    $(id).addEventListener('click', () => {
      takeOver()
      live.closer(steps)
      level()
    })
  }
  for (const v of views) {
    v.addEventListener('change', () => {
      takeOver()
      live.show(v.value as SceneView)
      labels()
      tell({ face: 'Only your webcam.', side: 'Your webcam and the screen, next to each other.', screen: 'The screen, with your webcam in the corner.' }[live.view])
    })
  }

  /* ---------- start ---------- */
  // somewhere worth looking at, also when nothing moves by itself
  for (let i = 0; i < (calm.matches ? 9.6 : 3) * 60; i++) step(1 / 60)
  labels()
  new ResizeObserver(() => {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    for (const el of [mine, theirs]) {
      const r = el.getBoundingClientRect()
      el.width = Math.max(1, Math.round(r.width * dpr))
      el.height = Math.max(1, Math.round(r.height * dpr))
    }
    draw()
  }).observe(theirs)
  void document.fonts.load('750 20px "Mona Sans"').then(draw)
  new IntersectionObserver((e) => {
    near = e.at(-1)?.isIntersecting ?? true
    last = performance.now()
    wake()
  }).observe(root.querySelector('.screens')!)
}

const areaOf = (a: Spot, b: Spot): HeldZoom | null =>
  zoomOnArea({ x: a.x / DESK.width, y: a.y / DESK.height }, { x: b.x / DESK.width, y: b.y / DESK.height })
