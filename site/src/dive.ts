/** The big scroll: five scenes, each one hidden inside the one before, played in a frame like a video. */
import {
  C, LETTER, WORD_TALL, WORD_WIDE, box, disc, drawBall, drawDog, drawHead, drawLettering, drawPointer, track,
  type Ctx, type Lettering, type Pt, type Track
} from './art'
import { DESK, THROW_BALL, drawDesk, exampleRecording, text } from './desktop'
import { dwell, portalScale, shotAt, spring, type Portal } from './zoom'

interface View {
  w: number
  h: number
  tall: boolean
  /** centre of the picture part, next to (or above) the words */
  art: Pt
  reach: number
  scale: number
}

interface Scene {
  ground: string
  portal(v: View): Portal
  draw(c: Ctx, v: View): void
}

const example = exampleRecording()
const laps = new Map<Lettering, Track>()
const lapOf = (w: Lettering): Track => {
  let t = laps.get(w)
  if (!t) laps.set(w, (t = track(w.lap, true)))
  return t
}

/** where the big word sits */
function wordPlace(v: View): { word: Lettering; x: number; y: number; k: number } {
  const word = v.tall ? WORD_TALL : WORD_WIDE
  const b = word.bounds
  // never so tall that the dog runs over the words below
  const k = Math.min(1.12, (v.w - (v.tall ? 60 : 110)) / (b.x1 - b.x0), (v.h * (v.tall ? 0.4 : 0.58)) / (b.y1 - b.y0))
  const x = -((b.x0 + b.x1) / 2) * k
  const y = v.tall ? -v.h / 2 + 88 / v.scale - b.y0 * k : -v.h / 2 + 14 - b.y0 * k
  return { word, x, y, k }
}

const dog = { lap: 0, gait: 0, run: 0 }

const SCREEN_W = (v: View): number => (v.tall ? 860 : Math.min(840, v.w * 0.52))

/* ---------- the sound picture of scene 3 ---------- */
const PARTS = [
  { n: 9, loud: true }, { n: 6, loud: false }, { n: 12, loud: true }, { n: 9, loud: false }, { n: 7, loud: true }, { n: 5, loud: false }, { n: 8, loud: true }
]
const BARS = PARTS.reduce((s, p) => s + p.n, 0)
const LOUD = PARTS.reduce((s, p) => s + (p.loud ? p.n : 0), 0)
const loudness = (i: number): number => 0.3 + 0.7 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.63 + 1))
const soundLayout = (v: View): { x: number; gap: number; top: number; low: number; high: number } => {
  const width = v.tall ? 840 : Math.min(800, v.w * 0.52)
  return { x: v.art.x - width / 2, gap: width / BARS, top: v.art.y - 150, low: v.art.y + 170, high: 105 }
}

/* ---------- the finished video of scene 4 ---------- */
const videoBox = (v: View): { x: number; y: number; w: number; h: number } => {
  const w = v.tall ? 760 : Math.min(780, v.w * 0.48)
  const h = (w * 9) / 16
  // the upright version sticks out at the right
  return { x: v.art.x - w / 2 - w * 0.05, y: v.art.y - h / 2 - 40, w, h }
}

function film(c: Ctx, x: number, y: number, w: number, h: number, focus: Pt, zoom: number, wide: boolean): void {
  c.save()
  c.beginPath()
  c.roundRect(x, y, w, h, 26)
  c.clip()
  const g = c.createLinearGradient(x, y, x + w, y + h)
  g.addColorStop(0, '#ff9a5c')
  g.addColorStop(1, '#c2185b')
  c.fillStyle = g
  c.fillRect(x, y, w, h)
  const pad = wide ? w * 0.05 : w * 0.07
  const [iw, ih] = [w - pad * 2, h - pad * 2]
  box(c, x + pad + 4, y + pad + 12, iw, ih, 18, 'rgb(29 10 3 / 0.3)')
  c.beginPath()
  c.roundRect(x + pad, y + pad, iw, ih, 16)
  c.clip()
  const k = (ih / DESK.height) * zoom
  c.translate(x + w / 2, y + h / 2)
  c.scale(k, k)
  const [mx, my] = [iw / k / 2, ih / k / 2]
  c.translate(-Math.max(mx, Math.min(DESK.width - mx, focus.x)), -Math.max(my, Math.min(DESK.height - my, focus.y)))
  drawDesk(c, example.events, 1.62)
  drawPointer(c, 400, 414, (wide ? 0.19 * h : 0.13 * h) / k)
  c.restore()
}

const SCENES: Scene[] = [
  {
    ground: C.ember,
    portal(v) {
      const p = wordPlace(v)
      return { x: p.x + p.word.portal.x * p.k, y: p.y + p.word.portal.y * p.k, r: (LETTER.r - LETTER.stroke / 2) * p.k }
    },
    draw(c, v) {
      const p = wordPlace(v)
      const lap = lapOf(p.word)
      const ring = p.word.ring
      const pose = {
        track: lap,
        head: dog.lap * lap.length + (v.tall ? 640 : 660),
        length: 800,
        size: 46,
        run: dog.run,
        gait: dog.gait,
        // in through the front of the first "o", out behind it
        hidden: (q: Pt) => Math.abs(q.x - ring.x) < 62 && q.y < ring.y + 2 && q.y > ring.y - 118
      }
      c.save()
      c.translate(p.x, p.y)
      c.scale(p.k, p.k)
      drawDog(c, pose, true)
      drawLettering(c, p.word, C.white)
      drawDog(c, pose)
      c.restore()
    }
  },
  {
    ground: C.sky,
    portal(v) {
      const k = SCREEN_W(v) / DESK.width
      return { x: v.art.x + (THROW_BALL.x - DESK.width / 2) * k, y: v.art.y + (THROW_BALL.y - DESK.height / 2) * k, r: THROW_BALL.r * k }
    },
    draw(c, v) {
      const w = SCREEN_W(v)
      const k = w / DESK.width
      const h = DESK.height * k
      const [x, y] = [v.art.x - w / 2, v.art.y - h / 2]
      // the desk and the monitor's foot
      c.fillStyle = '#5bb6ec'
      c.fillRect(-4000, y + h + 96, 8000, 4000)
      box(c, v.art.x - 60, y + h, 120, 90, 0, '#3a1a0d')
      box(c, v.art.x - 150, y + h + 78, 300, 26, 13, C.ink)
      box(c, x - 22, y - 22, w + 44, h + 44, 34, C.ink)
      c.save()
      c.beginPath()
      c.roundRect(x, y, w, h, 14)
      c.clip()
      c.translate(x, y)
      c.scale(k, k)
      drawDesk(c, [], 0)
      drawPointer(c, 505, 395, 74)
      c.restore()
    }
  },
  {
    ground: C.ball,
    portal: (v) => ({ x: v.art.x - (v.tall ? 60 : 20), y: v.art.y - (v.tall ? 90 : 100), r: 25 }),
    draw(c, v) {
      const tip = SCENES[2]!.portal(v)
      const colors = ['#d9e62a', '#cddb1c', '#bfd010']
      ;[520, 350, 190].forEach((r, i) => disc(c, tip.x, tip.y, r, colors[i]!))
      // the corners of the picture closing in on the click
      c.strokeStyle = C.ink
      c.lineWidth = 16
      c.lineCap = 'round'
      c.lineJoin = 'round'
      const [w, h] = v.tall ? [390, 270] : [Math.min(370, tip.x + v.w * 0.08), 250]
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          c.beginPath()
          c.moveTo(tip.x + sx * w, tip.y + sy * (h - 80))
          c.lineTo(tip.x + sx * w, tip.y + sy * h)
          c.lineTo(tip.x + sx * (w - 80), tip.y + sy * h)
          c.stroke()
        }
      }
      drawPointer(c, tip.x, tip.y, v.tall ? 430 : 470)
      disc(c, tip.x, tip.y, 40, C.ember)
    }
  },
  {
    ground: C.ink,
    portal(v) {
      const l = soundLayout(v)
      return { x: l.x + LOUD * l.gap + 14, y: l.low - l.high - 44, r: 20 }
    },
    draw(c, v) {
      const l = soundLayout(v)
      let i = 0
      let out = 0
      for (const part of PARTS) {
        const [x0, x1] = [l.x + i * l.gap, l.x + (i + part.n) * l.gap]
        if (part.loud) {
          const [y0, y1] = [l.x + out * l.gap, l.x + (out + part.n) * l.gap]
          c.fillStyle = '#4a1a0a'
          c.beginPath()
          c.moveTo(x0, l.top + l.high)
          c.lineTo(x1 - 6, l.top + l.high)
          c.bezierCurveTo(x1 - 6, l.top + l.high + 60, y1 - 6, l.low - l.high - 60, y1 - 6, l.low - l.high)
          c.lineTo(y0, l.low - l.high)
          c.bezierCurveTo(y0, l.low - l.high - 60, x0, l.top + l.high + 60, x0, l.top + l.high)
          c.fill()
        } else {
          box(c, x0, l.top - l.high, x1 - x0 - 6, l.high * 2, 12, '#33140a')
        }
        for (let b = 0; b < part.n; b++, i++) {
          const x = l.x + i * l.gap
          const a = part.loud ? loudness(i) * l.high * 0.9 : 5
          box(c, x, l.top - a, l.gap * 0.56, a * 2, l.gap * 0.28, part.loud ? C.white : '#a3695a')
          if (part.loud) {
            box(c, l.x + out * l.gap, l.low - a, l.gap * 0.56, a * 2, l.gap * 0.28, C.ember)
            out++
          }
        }
      }
      text(c, 'What you recorded', l.x, l.top - l.high - 24, 24, 600, C.white)
      text(c, 'What people hear', l.x, l.low + l.high + 40, 24, 600, C.white)
      const head = SCENES[3]!.portal(v)
      box(c, head.x - 3, head.y, 6, l.high * 2 + 60, 3, C.white)
    }
  },
  {
    ground: C.white,
    portal(v) {
      const f = videoBox(v)
      return { x: f.x + f.w * (v.tall ? 0.6 : 0.62), y: f.y + f.h + 62, r: 19 }
    },
    draw(c, v) {
      const f = videoBox(v)
      box(c, f.x + 10, f.y + 22, f.w, f.h, 30, '#f3e4dc')
      const focus = { x: 402, y: 330 }
      film(c, f.x, f.y, f.w, f.h, focus, 1.75, true)
      // captions
      const size = f.w * 0.042
      c.font = `750 ${size}px "Mona Sans", sans-serif`
      const [a, b] = ['and then you ', 'throw it']
      const [wa, wb] = [c.measureText(a).width, c.measureText(b).width]
      const cx = f.x + f.w * 0.46 - (wa + wb) / 2
      box(c, cx - 20, f.y + f.h * 0.83, wa + wb + 40, size * 1.7, 14, C.ink)
      text(c, a, cx, f.y + f.h * 0.83 + size * 1.2, size, 750, C.white)
      text(c, b, cx + wa, f.y + f.h * 0.83 + size * 1.2, size, 750, C.ball)
      // somebody in the corner
      const cam = { x: f.x + f.w * 0.115, y: f.y + f.h * 0.8, r: f.h * 0.135 }
      disc(c, cam.x, cam.y, cam.r + 5, C.white)
      disc(c, cam.x, cam.y, cam.r, C.sky)
      c.save()
      c.beginPath()
      c.arc(cam.x, cam.y, cam.r, 0, Math.PI * 2)
      c.clip()
      box(c, cam.x - cam.r * 0.75, cam.y + cam.r * 0.1, cam.r * 0.95, cam.r * 2, cam.r * 0.4, C.coat)
      c.translate(cam.x - cam.r * 0.2, cam.y)
      drawHead(c, cam.r * 0.78, 0, 0)
      c.restore()
      // the player's bar
      const p = SCENES[4]!.portal(v)
      box(c, f.x + 16, p.y - 6, f.w * 0.72, 12, 6, '#f0dcd2')
      box(c, f.x + 16, p.y - 6, p.x - f.x - 16, 12, 6, C.ember)
      // the same recording, upright
      const [pw, ph] = [f.h * 0.6, f.h * 1.066]
      const [px, py] = [f.x + f.w - pw * 0.72, f.y + f.h - ph * 0.62]
      box(c, px - 9, py - 9, pw + 18, ph + 18, 34, C.white)
      film(c, px, py, pw, ph, { x: 415, y: 560 }, 1.3, false)
    }
  }
]

export const STOPS = SCENES.length - 1

export function startDive(root: HTMLElement, calm: MediaQueryList): void {
  const canvas = root.querySelector('canvas')!
  const c = canvas.getContext('2d')!
  const words = [...root.querySelectorAll<HTMLElement>('[data-stop]')]
  let view: View = { w: 1, h: 1, tall: false, art: { x: 0, y: 0 }, reach: 1, scale: 1 }
  let portals: Portal[] = []
  let pos = 0
  let speed = 0
  let target = 0
  let lapStart = -1
  let last = 0
  let frame = 0
  let near = true

  const measure = (): void => {
    const r = canvas.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(r.width * dpr)
    canvas.height = Math.round(r.height * dpr)
    const tall = r.width / r.height < 0.95
    const scale = tall ? r.width / 960 : Math.min(r.height / 900, r.width / 1180)
    const [w, h] = [r.width / scale, r.height / scale]
    view = {
      w, h, tall, scale,
      art: tall ? { x: 0, y: -h * 0.15 } : { x: w * 0.19, y: 0 },
      reach: Math.hypot(w, h) * 0.56
    }
    portals = SCENES.slice(0, -1).map((s) => s.portal(view))
  }

  const draw = (): void => {
    const shot = shotAt(pos, portals, view.reach)
    const dot = canvas.width / view.w
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.fillStyle = SCENES[shot.scene]!.ground
    c.fillRect(0, 0, canvas.width, canvas.height)
    c.setTransform(dot * shot.k, 0, 0, dot * shot.k, canvas.width / 2 - shot.cx * dot * shot.k, canvas.height / 2 - shot.cy * dot * shot.k)
    c.save()
    let k = shot.k
    for (let i = shot.scene; i < SCENES.length; i++) {
      SCENES[i]!.draw(c, view)
      const p = portals[i]
      // whatever is smaller than a few dots is not worth drawing
      if (!p || p.r * k * dot < 1.5) break
      disc(c, p.x, p.y, p.r, SCENES[i + 1]!.ground)
      c.beginPath()
      c.arc(p.x, p.y, p.r, 0, Math.PI * 2)
      c.clip()
      const s = portalScale(p, view.reach)
      c.translate(p.x, p.y)
      c.scale(s, s)
      k *= s
    }
    c.restore()
    for (const el of words) {
      const off = Math.abs(pos - Number(el.dataset.stop))
      const seen = Math.max(0, Math.min(1, 1.35 - off * 7))
      el.style.opacity = String(seen)
      el.style.visibility = seen > 0 ? 'visible' : 'hidden'
      el.style.transform = `scale(${1 + (pos - Number(el.dataset.stop)) * 0.9})`
    }
  }

  const LAP_SEC = 3
  const tick = (now: number): void => {
    frame = 0
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016)
    last = now
    if (calm.matches) [pos, speed] = [Math.round(target), 0]
    else [pos, speed] = spring(pos, speed, target, dt)
    pos = Math.max(0, Math.min(STOPS, pos))
    let running = false
    if (lapStart >= 0) {
      const u = Math.min(1, (now - lapStart) / 1000 / LAP_SEC)
      const e = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2
      dog.lap = e
      dog.run = Math.min(1, Math.sin(u * Math.PI) * 2)
      dog.gait += dt * (8 + 26 * dog.run)
      if (u >= 1) [lapStart, dog.lap, dog.run] = [-1, 0, 0]
      else running = true
    }
    draw()
    if (near && (running || pos !== target || speed !== 0) && !calm.matches) wake()
  }
  const wake = (): void => {
    if (!frame) frame = requestAnimationFrame(tick)
  }
  const onScroll = (): void => {
    const r = root.getBoundingClientRect()
    const room = r.height - window.innerHeight
    target = dwell((-r.top / Math.max(1, room)) * STOPS, STOPS)
    wake()
  }
  const run = (): void => {
    if (calm.matches || lapStart >= 0 || pos > 0.2) return
    lapStart = performance.now()
    wake()
  }

  measure()
  onScroll()
  pos = target
  draw()
  new ResizeObserver(() => {
    measure()
    onScroll()
    draw()
  }).observe(canvas)
  new IntersectionObserver((e) => {
    near = e[0]?.isIntersecting ?? true
    if (near) wake()
  }).observe(root)
  window.addEventListener('scroll', onScroll, { passive: true })
  calm.addEventListener('change', onScroll)
  canvas.addEventListener('pointerdown', run)
  void document.fonts.load('750 20px "Mona Sans"').then(() => {
    draw()
    run()
  })
}
