/** Change the finished video: by hand on its timeline, or by asking. Both can be undone. */
import { C, box, type Ctx } from './art'
import {
  REQUESTS, TAKE, UNTOUCHED, ZOOMS, bringBack, captionAt, cutsOf, lengthOf, loudnessAt, pathOf, scaleOf, shownFrom, toggleZoom,
  type Edits, type Request, type Step
} from './changes'
import { UPRIGHT, WIDE, drawFilm } from './film'

const share = (t: number): string => `${(t / TAKE.durationSec) * 100}%`

export function startEdit(root: HTMLElement, calm: MediaQueryList): void {
  const $ = <T extends HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!
  const canvas = $<HTMLCanvasElement>('film')
  const wave = $<HTMLCanvasElement>('wave')
  const line = $('lanes')
  const cutLane = $('cuts')
  const zoomLane = $('zooms')
  const head = $('playhead')
  const playBtn = $<HTMLButtonElement>('film-play')
  const undoBtn = $<HTMLButtonElement>('film-undo')
  const status = $('film-status')
  const log = $('talk-log')
  const asks = $('asks')
  const c = canvas.getContext('2d')!

  const history: Edits[] = []
  let edits = UNTOUCHED
  let path = pathOf(edits)
  let at = 5.95
  let playing = false
  let last = 0
  let frame = 0
  let near = true
  let touched = false
  /** counts up when another conversation starts, so an old one stops talking */
  let talk = 0
  let busy = false

  /* ---------- the picture ---------- */
  const paint = (x: Ctx, width: number, e: Edits, p: typeof path, t: number): void => {
    const k = width / WIDE.w
    x.setTransform(k, 0, 0, k, 0, 0)
    if (!e.upright) return drawFilm(x, TAKE, p, t, WIDE, captionAt(t))
    x.fillStyle = '#33140a'
    x.fillRect(0, 0, WIDE.w, WIDE.h)
    x.save()
    x.translate((WIDE.w - UPRIGHT.w) / 2, 0)
    x.beginPath()
    x.rect(0, 0, UPRIGHT.w, UPRIGHT.h)
    x.clip()
    drawFilm(x, TAKE, p, t, UPRIGHT, captionAt(t))
    x.restore()
  }
  const draw = (): void => {
    paint(c, canvas.width, edits, path, at)
    head.style.left = share(at)
  }
  const drawWave = (): void => {
    const x = wave.getContext('2d')!
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const [w, h] = [wave.width / dpr, wave.height / dpr]
    x.setTransform(dpr, 0, 0, dpr, 0, 0)
    x.clearRect(0, 0, w, h)
    for (let px = 2; px < w - 3; px += 5) {
      const a = Math.max(1.5, (loudnessAt((px / w) * TAKE.durationSec) * h) / 2 - 5)
      box(x, px, h / 2 - a, 3, a * 2, 1.5, C.white)
    }
  }
  const measure = (): void => {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    for (const el of [canvas, wave]) {
      const r = el.getBoundingClientRect()
      el.width = Math.max(1, Math.round(r.width * dpr))
      el.height = Math.max(1, Math.round(r.height * dpr))
    }
    drawWave()
    draw()
  }

  /* ---------- playing ---------- */
  const wake = (): void => {
    if (!frame && playing && near) frame = requestAnimationFrame(tick)
  }
  const tick = (now: number): void => {
    frame = 0
    if (!playing) return
    at = shownFrom(edits, at + Math.min(0.1, (now - last) / 1000))
    last = now
    if (at >= TAKE.durationSec) {
      at = TAKE.durationSec
      stop()
    }
    draw()
    wake()
  }
  const stop = (): void => {
    playing = false
    playBtn.textContent = 'Play'
  }
  const play = (from: number): void => {
    at = shownFrom(edits, Math.max(0, from))
    playing = true
    last = performance.now()
    playBtn.textContent = 'Pause'
    draw()
    wake()
  }

  /* ---------- the timeline ---------- */
  const block = (kind: string, start: number, end: number, text: string, label: string, act: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = kind
    b.style.left = share(start)
    b.style.width = share(end - start)
    const name = document.createElement('span')
    name.textContent = text
    b.append(name)
    b.setAttribute('aria-label', label)
    b.title = label
    b.addEventListener('click', () => {
      touched = true
      act()
    })
    return b
  }
  const show = (): void => {
    path = pathOf(edits)
    cutLane.replaceChildren(...cutsOf(edits).map((r) =>
      block('cut', r.start, r.end, r.why, `Cut out: ${r.why}, ${(r.end - r.start).toFixed(1)} seconds. Click to bring it back.`, () => {
        change(bringBack(edits, r))
        play(r.start - 0.6)
      })))
    zoomLane.replaceChildren(...ZOOMS.map((z, i) => {
      const on = !edits.off.includes(i)
      const size = `${scaleOf(edits, i).toFixed(1)}×`
      const b = block('zoom', z.start, z.end, on ? size : 'Off', `Zoom ${i + 1}, ${size}. Click to switch it ${on ? 'off' : 'on'}.`, () => {
        change(toggleZoom(edits, i))
        play(z.start - 0.6)
        zoomLane.querySelectorAll('button')[i]?.focus({ preventScroll: true })
      })
      b.setAttribute('aria-pressed', String(on))
      return b
    }))
    undoBtn.disabled = history.length === 0 || busy
    for (const [i, b] of [...asks.querySelectorAll('button')].entries()) b.disabled = busy || same(REQUESTS[i]!.apply(edits), edits)
    status.textContent = `Recorded ${TAKE.durationSec.toFixed(0)} s, the video is ${lengthOf(edits).toFixed(1)} s`
    draw()
  }
  const change = (next: Edits): void => {
    if (same(next, edits)) return
    history.push(edits)
    edits = next
    show()
  }

  /* ---------- the conversation ---------- */
  const add = (tag: string, cls: string, text: string): HTMLElement => {
    const el = document.createElement(tag)
    el.className = cls
    el.textContent = text
    log.append(el)
    return el
  }
  const step = (s: Step): void => {
    const el = add('div', 'step', '')
    const name = document.createElement('code')
    name.textContent = s.tool
    el.append(name, ` ${s.text}`)
    if (s.args) {
      const args = document.createElement('code')
      args.className = 'args'
      args.textContent = JSON.stringify(s.args, null, 1).replaceAll(/\n\s*/g, ' ')
      el.append(args)
    }
    if (s.pictures) {
      const row = document.createElement('div')
      row.className = 'looks'
      for (const t of s.pictures) {
        const pic = document.createElement('canvas')
        pic.width = 320
        pic.height = 180
        pic.setAttribute('aria-hidden', 'true')
        paint(pic.getContext('2d')!, 320, edits, path, t)
        row.append(pic)
      }
      el.append(row)
    }
  }
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, calm.matches ? 0 : ms))
  const converse = async (r: Request): Promise<void> => {
    const mine = ++talk
    busy = true
    stop()
    log.replaceChildren()
    add('p', 'mine', r.ask)
    show()
    for (const s of r.before) {
      await wait(750)
      step(s)
    }
    await wait(950)
    if (mine !== talk) return
    change(r.apply(edits))
    canvas.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' })
    if (calm.matches) at = shownFrom(edits, r.from + 1.6)
    else play(r.from)
    for (const s of r.after) {
      step(s)
      await wait(900)
    }
    add('p', 'reply', r.reply(edits))
    busy = false
    show()
  }
  for (const r of REQUESTS) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = r.ask
    b.addEventListener('click', () => {
      touched = true
      void converse(r)
    })
    asks.append(b)
  }

  playBtn.addEventListener('click', () => {
    touched = true
    if (playing) stop()
    else play(at >= TAKE.durationSec - 0.05 ? 0 : at)
  })
  undoBtn.addEventListener('click', () => {
    const before = history.pop()
    if (!before) return
    touched = true
    edits = before
    at = shownFrom(edits, at)
    log.replaceChildren()
    add('p', 'reply', 'Taken back.')
    show()
  })
  line.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return
    touched = true
    const r = line.getBoundingClientRect()
    at = shownFrom(edits, Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * TAKE.durationSec)
    draw()
  })

  show()
  new ResizeObserver(measure).observe(canvas)
  void document.fonts.load('750 20px "Mona Sans"').then(draw)
  new IntersectionObserver((e) => {
    near = e[0]?.isIntersecting ?? true
    last = performance.now()
    wake()
  }).observe(canvas)
  const seen = new IntersectionObserver((e) => {
    if (!e[0]?.isIntersecting) return
    seen.disconnect()
    if (!touched && !calm.matches) play(0)
  }, { threshold: 0.6 })
  seen.observe(canvas)
}

const same = (a: Edits, b: Edits): boolean => JSON.stringify(key(a)) === JSON.stringify(key(b))
/** two ways to the same video are the same edits */
const key = (e: Edits): unknown => [cutsOf(e), [...e.off].sort(), ZOOMS.map((_, i) => scaleOf(e, i)), e.upright]
