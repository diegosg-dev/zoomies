/** What is filmed for the pictures of the app: a made-up program on the pretend PC. Runs in the browser, see make.mjs. */
import { C, box, disc, drawBall, drawHead, type Ctx } from '../src/art'
import { drawDesk, text } from '../src/desktop'

const WIN = { x: 90, y: 50, w: 1420, h: 690 }
const INSTALL = { x: 180, y: 520, w: 380, h: 96 }
const KEY = { x: 180, y: 372, w: 860, h: 92 }
const COPY = { x: 1070, y: 372, w: 210, h: 92 }
const THROW = { x: 224, y: 440, w: 352, h: 96 }

const button = (c: Ctx, r: { x: number; y: number; w: number; h: number }, label: string, fill: string, ink: string): void => {
  box(c, r.x, r.y, r.w, r.h, 24, fill)
  text(c, label, r.x + r.w / 2, r.y + r.h / 2 + 13, 38, 750, ink, 'center')
}

export function drawScreen(c: Ctx, t: number): void {
  c.setTransform(1, 0, 0, 1, 0, 0)
  drawDesk(c, [], t)
  box(c, WIN.x + 8, WIN.y + 14, WIN.w, WIN.h, 26, 'rgb(29 10 3 / 0.16)')
  box(c, WIN.x, WIN.y, WIN.w, WIN.h, 26, C.white)
  box(c, WIN.x, WIN.y, WIN.w, 70, 26, '#f6ebe5')
  c.fillRect(WIN.x, WIN.y + 40, WIN.w, 30)
  drawBall(c, WIN.x + 48, WIN.y + 35, 17)
  text(c, 'Ball Machine', WIN.x + 80, WIN.y + 45, 27, 700, C.ink)

  const title = (s: string, sub: string, x = 180): void => {
    text(c, s, x, 260, 76, 850, C.ink)
    text(c, sub, x + 2, 326, 33, 500, '#6b4a3d')
  }
  if (t < 8) {
    title('Throws balls. All day.', 'You need a free USB port and a patient dog.')
    button(c, INSTALL, 'Install it', C.ember, C.ink)
    for (let i = 0; i < 6; i++) drawBall(c, 1120 + (i % 3) * 110, 480 + Math.floor(i / 3) * 110, 46, i)
  } else if (t < 21) {
    const done = Math.min(1, (t - 8) / 12.6)
    title('Installing…', `Ball ${Math.max(1, Math.round(done * 48))} of 48. This takes a while.`)
    box(c, 180, 440, 1240, 44, 22, '#f3e4dc')
    box(c, 180, 440, Math.max(44, 1240 * done), 44, 22, C.ember)
    drawBall(c, 180 + Math.max(22, 1240 * done - 22), 462, 40, done * 20)
  } else if (t < 31) {
    title('Your key', 'Anybody who has it can throw balls at your dog.')
    box(c, KEY.x, KEY.y, KEY.w, KEY.h, 22, '#f3e4dc')
      text(c, 'woof-2046-good-boy-7391', KEY.x + 34, KEY.y + 60, 42, 650, C.ink)
    button(c, COPY, t > 25 && t < 28 ? 'Copied' : 'Copy', C.ink, C.white)
    text(c, 'Paste it into the machine, and press the red button.', 182, 560, 33, 500, '#6b4a3d')
  } else {
    title('Ready.', 'Stand back.', 262)
    button(c, THROW, 'Throw the ball', C.ember, C.ink)
    const u = Math.max(0, Math.min(1, (t - 34.5) / 1.6))
    drawBall(c, 760 + 560 * u, 488 - Math.sin(u * Math.PI) * 170, 46, u * 9)
  }
}

export function drawFace(c: Ctx, w: number, h: number, t: number, loud: number): void {
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.fillStyle = C.ball
  c.fillRect(0, 0, w, h)
  disc(c, w * 0.82, h * 0.2, h * 0.34, '#f3fa8a')
  box(c, w * 0.3, h * 0.62, w * 0.3, h, h * 0.16, C.coat)
  box(c, w * 0.3, h * 0.72, w * 0.3, h * 0.075, 6, C.ember)
  c.translate(w * 0.45, h * (0.46 + Math.sin(t * 1.7) * 0.012 - loud * 0.02))
  c.rotate(Math.sin(t * 0.9) * 0.06 - loud * 0.05)
  drawHead(c, h * 0.34, loud * 0.35, t * 3)
}
