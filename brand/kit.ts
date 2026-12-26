/** The pictures of the brand, drawn with the website's own lettering and dog (`art.ts`). Runs in a browser, started by `make.mjs`. */
import { C, FONT, WORD_TALL, WORD_WIDE, box, disc, drawBall, drawDog, drawLettering, drawPointer, track, type Ctx, type Lettering, type Pt } from './art'

export const LINE = ['Press stop.', 'That’s the video.']

const type = (c: Ctx, px: number, weight = 850): void => {
  c.font = `${weight} ${px}px ${FONT}`
  c.fontStretch = 'semi-expanded'
  c.letterSpacing = `${-0.025 * px}px`
  c.textBaseline = 'alphabetic'
}
const words = (c: Ctx, lines: string[], x: number, y: number, px: number, color: string, align: CanvasTextAlign = 'left'): void => {
  type(c, px)
  c.fillStyle = color
  c.textAlign = align
  lines.forEach((l, i) => c.fillText(l, x, y + i * px * 1.04))
}

/** The Z and the ball, in a square of 512. */
function drawMark(c: Ctx, letter: string, ball: string | null): void {
  c.strokeStyle = letter
  c.lineWidth = 60
  c.lineCap = c.lineJoin = 'round'
  c.stroke(new Path2D('M148 158H352L160 354H254'))
  if (ball) disc(c, 354, 354, 50, ball)
  else drawBall(c, 354, 354, 50, 0.5)
}

/** The lettering with the dog on its lap: through the first "o" and over the top. */
function drawWord(c: Ctx, word: Lettering, x: number, y: number, k: number, letters: string, run = 1, head = 660): void {
  const ring = word.ring
  const pose = {
    track: track(word.lap, true), head, length: 800, size: 46, run, gait: 1.1,
    hidden: (q: Pt) => Math.abs(q.x - ring.x) < 62 && q.y < ring.y + 2 && q.y > ring.y - 118
  }
  c.save()
  c.translate(x, y)
  c.scale(k, k)
  drawDog(c, pose, true)
  drawLettering(c, word, letters)
  drawDog(c, pose)
  c.restore()
}

/** The "o" as a magnifier: whatever the video is about goes inside it. */
function drawRing(c: Ctx, x: number, y: number, r: number, inside: () => void): void {
  c.save()
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.fillStyle = C.sky
  c.fill()
  c.clip()
  inside()
  c.restore()
  c.strokeStyle = C.white
  c.lineWidth = r * 0.34
  c.beginPath()
  c.arc(x, y, r * 1.1, 0, Math.PI * 2)
  c.stroke()
}

/** Stand-in for real footage of the app: a window with one button being clicked. */
function stand(c: Ctx, x: number, y: number, r: number): void {
  box(c, x - r * 0.68, y - r * 0.56, r * 2, r * 1.12, r * 0.1, C.white)
  for (const [i, w] of [0.95, 0.62].entries()) box(c, x - r * 0.5, y - r * 0.36 + i * r * 0.2, r * w, r * 0.1, r * 0.05, '#e7ddd6')
  box(c, x - r * 0.5, y + r * 0.06, r * 1.02, r * 0.36, r * 0.18, C.ink)
  type(c, r * 0.18, 750)
  c.fillStyle = C.white
  c.textAlign = 'center'
  c.fillText('Export', x, y + r * 0.305)
  drawPointer(c, x + r * 0.36, y + r * 0.27, r * 0.46)
}

const ground = (c: Ctx, w: number, h: number, color: string): void => {
  c.fillStyle = color
  c.fillRect(0, 0, w, h)
}
/** A dog flat out along the bottom, after the ball. */
function chase(c: Ctx, w: number, floor: number, size: number, head: number): void {
  const line = track([{ x: 0, y: floor }, { x: w * 0.3, y: floor - size * 0.25 }, { x: w * 0.6, y: floor }, { x: w * 1.05, y: floor - size * 0.2 }], false)
  drawDog(c, { track: line, head, length: size * 6.5, size, run: 1, gait: 1.1 })
}

type Draw = (c: Ctx, w: number, h: number) => void
const tile = (letter: string, back: string | null, ball: string | null): Draw => (c, w) => {
  c.scale(w / 512, w / 512)
  if (back) box(c, 16, 16, 480, 480, 112, back)
  drawMark(c, letter, ball)
}

export const PICTURES: Record<string, [number, number, Draw]> = {
  'mark': [1024, 1024, tile(C.white, C.ember, null)],
  'mark-32': [32, 32, (c, w) => { c.scale(w / 480, w / 480); c.translate(-16, -16); box(c, 16, 16, 480, 480, 112, C.ember); drawMark(c, C.white, C.ball) }],
  'mark-one-colour': [1024, 1024, tile(C.ink, null, C.ink)],
  'avatar': [800, 800, (c, w, h) => { ground(c, w, h, C.ember); c.translate(w * 0.1, h * 0.1); c.scale((w * 0.8) / 512, (h * 0.8) / 512); drawMark(c, C.white, null) }],
  'share': [1200, 630, (c, w, h) => { ground(c, w, h, C.ember); drawWord(c, WORD_WIDE, 106, 300, 0.735, C.white); words(c, [LINE.join(' ')], 86, 545, 62, C.ink) }],
  // everything that matters inside the 1546 x 423 that every device shows
  'youtube-banner': [2560, 1440, (c, w, h) => { ground(c, w, h, C.ember); drawWord(c, WORD_WIDE, 555, 715, 0.62, C.white); words(c, LINE, 1475, 700, 62, C.ink) }],
  'video-title': [1920, 1080, (c, w, h) => {
    ground(c, w, h, C.sky)
    words(c, ['You click.', 'It’s already there.'], 130, 400, 168, C.ink)
    chase(c, w, 880, 84, 1130)
    drawBall(c, 1660, 800, 74, 0.6)
  }],
  'thumbnail': [1280, 720, (c, w, h) => {
    ground(c, w, h, C.ember)
    drawRing(c, 965, 360, 236, () => stand(c, 965, 360, 236))
    words(c, ['It zooms', 'by itself.'], 62, 270, 122, C.white)
    chase(c, w, 610, 46, 390)
    drawBall(c, 560, 592, 34, 0.6)
  }],
  // on ember, not ink: the dog is dark
  'end-card': [1920, 1080, (c, w, h) => { ground(c, w, h, C.ember); drawWord(c, WORD_WIDE, 285, 500, 0.99, C.white); words(c, [LINE.join(' ')], w / 2, 850, 92, C.ink, 'center') }],
  'vertical': [1080, 1920, (c, w, h) => { ground(c, w, h, C.ember); drawWord(c, WORD_TALL, 190, 720, 0.98, C.white, 1, 640); words(c, LINE, 105, 1540, 108, C.ink) }]
}

export async function drawAll(font: string): Promise<Record<string, string>> {
  const face = new FontFace('Mona Sans', `url(${font})`, { weight: '200 900', stretch: '75% 125%' })
  document.fonts.add(await face.load())
  const out: Record<string, string> = {}
  for (const [name, [w, h, draw]] of Object.entries(PICTURES)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h })
    draw(canvas.getContext('2d')!, w, h)
    out[name] = canvas.toDataURL('image/png')
  }
  return out
}
