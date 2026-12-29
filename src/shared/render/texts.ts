import type { TextOnTop } from '../recording/types'
import type { Ctx2D, Layer } from './scene'

/** Words on top of the video, which somebody wrote and nobody says. */
export type SceneText = TextOnTop & { alpha: number }

/** letters are this part of the shorter side of the video, so that they are as easy to read in every shape */
const LETTERS = 0.054
const CARD_LETTERS = 0.1
/** nothing is wider than this part of the video */
const WIDEST = 0.86
/** what stays free at the edges */
const EDGE = 0.03
const LINE = 1.22

export interface TextLayout {
  lines: string[]
  /** pixels of the video */
  size: number
  w: number
  h: number
  pad: { x: number; y: number }
}

/** Break the words into lines, and make the letters smaller if one word alone is too wide or there are too many lines. */
export function layoutText(t: Pick<TextOnTop, 'text' | 'look' | 'size'>, out: { width: number; height: number }, measure: (text: string, size: number) => number): TextLayout {
  const card = t.look === 'card'
  const widest = out.width * WIDEST
  const highest = out.height * (card ? 0.8 : 0.6)
  let size = Math.min(out.width, out.height) * (card ? CARD_LETTERS : LETTERS) * (t.size ?? 1)
  for (let turn = 0; ; turn++) {
    const pad = t.look === 'label' ? { x: size * 0.6, y: size * 0.36 } : { x: size * 0.1, y: size * 0.1 }
    const room = widest - 2 * pad.x
    const lines = t.text.split('\n').flatMap((part) => {
      const made: string[] = []
      let now = ''
      for (const word of part.split(' ').filter(Boolean)) {
        const longer = now ? `${now} ${word}` : word
        if (now && measure(longer, size) > room) {
          made.push(now)
          now = word
        } else now = longer
      }
      return [...made, now]
    })
    const wide = Math.max(1, ...lines.map((l) => measure(l, size)))
    const high = lines.length * size * LINE
    const fits = Math.min(room / wide, (highest - 2 * pad.y) / high)
    if (fits >= 1 || turn >= 24) return { lines, size, w: wide + 2 * pad.x, h: high + 2 * pad.y, pad }
    // fewer lines may be needed with smaller letters, so go there in steps
    size *= wide > room ? fits * 0.99 : Math.max(0.85, fits)
  }
}

/** The left top corner of something this large with its middle at x, y (0..1), moved so that nothing of it is cut off. */
export function cornerOf(at: { x: number; y: number }, w: number, h: number, out: { width: number; height: number }): { x: number; y: number } {
  const edge = Math.min(out.width, out.height) * EDGE
  const within = (v: number, size: number, all: number): number => (size + 2 * edge > all ? (all - size) / 2 : Math.min(all - edge - size, Math.max(edge, v)))
  return { x: within(at.x * out.width - w / 2, w, out.width), y: within(at.y * out.height - h / 2, h, out.height) }
}

export interface TextTools {
  font(size: number): string
  /** any small canvas for measuring */
  measuring(): Ctx2D
  /** a picture that is painted once */
  kept(key: string, w: number, h: number, paint: (ctx: Ctx2D) => void): Layer
  /** what is behind everything, for a card */
  background(): Layer
  /** words on the background have to be dark */
  bright: boolean
}

const SHADOW = 0.5

/** How it is broken into lines does not change from frame to frame. */
const layouts = new WeakMap<object, Map<string, TextLayout>>()

export function drawText(ctx: Ctx2D, t: SceneText, out: { width: number; height: number }, tools: TextTools, memory: object): void {
  const { look, alpha } = t
  const key = `text\n${look}\n${t.size ?? 1}\n${out.width}x${out.height}\n${look === 'card' && tools.bright ? 1 : 0}\n${t.text}`
  let known = layouts.get(memory)
  if (!known) layouts.set(memory, known = new Map())
  let l = known.get(key)
  if (!l) {
    const m = tools.measuring()
    l = layoutText(t, out, (text, size) => {
      m.font = tools.font(size)
      return m.measureText(text).width
    })
    // someone who is typing makes a new one with every letter
    if (known.size > 200) known.clear()
    known.set(key, l)
  }
  const { lines, size, w, h, pad } = l
  /** for the shadow */
  const room = Math.ceil(size * SHADOW)
  const layer = tools.kept(key, Math.ceil(w) + 2 * room, Math.ceil(h) + 2 * room, (s) => {
    s.font = tools.font(size)
    s.textAlign = 'center'
    s.textBaseline = 'alphabetic'
    const write = (): void => lines.forEach((line, i) => s.fillText(line, room + w / 2, room + pad.y + i * size * LINE + size * 0.95))
    if (look === 'label') {
      s.fillStyle = 'rgba(16, 15, 14, 0.88)'
      s.beginPath()
      s.roundRect(room, room, w, h, Math.min(size * 0.45, h / 2))
      s.fill()
    } else if (!(look === 'card' && tools.bright)) {
      // letters without anything behind them have to be read on white, too
      s.filter = `blur(${size * 0.12}px)`
      s.fillStyle = 'rgba(0, 0, 0, 0.75)'
      write()
      if (look === 'plain') write()
      s.filter = 'none'
    }
    s.fillStyle = look === 'card' && tools.bright ? 'rgb(24, 22, 20)' : 'rgb(255, 255, 255)'
    write()
  })
  const at = cornerOf(look === 'card' ? { x: 0.5, y: 0.5 } : t, w, h, out)
  ctx.save()
  ctx.globalAlpha = alpha
  if (look === 'card') ctx.drawImage(tools.background().image, 0, 0)
  // it settles into its place from a little below
  ctx.drawImage(layer.image, Math.round(at.x) - room, Math.round(at.y) - room + (1 - alpha) * size * 0.35)
  ctx.restore()
}
