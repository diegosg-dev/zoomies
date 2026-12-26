import type { Rect } from '../recording/types'

/**
 * What stands on one picture of the screen: lines of text (and icons, buttons: whatever stands out) and cards
 * (areas with a colour of their own). Browsers do not say what a page consists of, so it is read from the picture.
 * All of it in pixels of the small picture; plain numbers in, plain numbers out.
 */
export interface Gray {
  width: number
  height: number
  data: Uint8Array
}

/** the picture is looked at in squares of this many of its pixels; 8 pixels of a 1080p screen */
export const CELL = 4
/** between the darkest and the brightest pixel of a square with text in it; pictures behind a page mostly have less */
const TEXT_CONTRAST = 48
/** and of one that is plain */
const PLAIN_CONTRAST = 10

export interface Grid {
  cols: number
  rows: number
  /** 1 = something stands out here */
  ink: Uint8Array
  /** brightness of plain squares, -1 for others */
  plain: Int16Array
}

export function gridOf({ width, height, data }: Gray): Grid {
  const n = CELL
  const cols = Math.floor(width / n)
  const rows = Math.floor(height / n)
  const ink = new Uint8Array(cols * rows)
  const plain = new Int16Array(cols * rows)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let lo = 255
      let hi = 0
      let sum = 0
      for (let y = r * n; y < (r + 1) * n; y++) {
        const from = y * width + c * n
        for (let i = from; i < from + n; i++) {
          const v = data[i]!
          sum += v
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
      }
      const at = r * cols + c
      ink[at] = hi - lo >= TEXT_CONTRAST ? 1 : 0
      plain[at] = hi - lo <= PLAIN_CONTRAST ? Math.round(sum / (n * n)) : -1
    }
  }
  return { cols, rows, ink, plain }
}

/** Boxes around marked squares, those with at most `gapX`, `gapY` empty squares between them together. */
export function clusters(mark: Uint8Array, cols: number, rows: number, gapX: number, gapY: number): Array<Rect & { count: number }> {
  const seen = new Uint8Array(mark.length)
  const out: Array<Rect & { count: number }> = []
  const stack: number[] = []
  for (let i = 0; i < mark.length; i++) {
    if (!mark[i] || seen[i]) continue
    seen[i] = 1
    stack.push(i)
    let [x0, x1, y0, y1, count] = [cols, 0, rows, 0, 0]
    while (stack.length > 0) {
      const at = stack.pop()!
      const c = at % cols
      const r = (at - c) / cols
      count++
      if (c < x0) x0 = c
      if (c > x1) x1 = c
      if (r < y0) y0 = r
      if (r > y1) y1 = r
      for (let y = Math.max(0, r - gapY - 1); y <= Math.min(rows - 1, r + gapY + 1); y++) {
        for (let x = Math.max(0, c - gapX - 1); x <= Math.min(cols - 1, c + gapX + 1); x++) {
          const n = y * cols + x
          if (mark[n] && !seen[n]) {
            seen[n] = 1
            stack.push(n)
          }
        }
      }
    }
    out.push({ x: x0 * CELL, y: y0 * CELL, w: (x1 - x0 + 1) * CELL, h: (y1 - y0 + 1) * CELL, count })
  }
  return out
}

/** Words of one line are this close, in squares; columns are further apart. */
const WORD_GAP = 2
/** a single speck is no text */
const FEWEST_SQUARES = 3

/** Lines of text, and pictures, icons and buttons, each with a box of its own. */
export const linesIn = ({ ink, cols, rows }: Grid): Rect[] =>
  clusters(ink, cols, rows, WORD_GAP, 0).filter((b) => b.count >= FEWEST_SQUARES).map(({ x, y, w, h }) => ({ x, y, w, h }))

/** of the picture; smaller ones are buttons, larger ones the page itself */
const SMALLEST_CARD = 0.012
const LARGEST_CARD = 0.6
/** so much of its edge has to have its colour */
const CARD_EDGE = 0.75
const SAME_COLOUR = 2
/** a row with less of it than this is no edge of the card yet */
const STRAY = 0.2

/** Areas with a colour of their own: cards, dialogs, menus. */
export function cardsIn({ plain, cols, rows }: Grid): Rect[] {
  const seen = new Uint8Array(plain.length)
  const out: Rect[] = []
  const stack: number[] = []
  for (let i = 0; i < plain.length; i++) {
    const colour = plain[i]!
    if (colour < 0 || seen[i]) continue
    const mine = new Set<number>([i])
    seen[i] = 1
    stack.push(i)
    let [x0, x1, y0, y1] = [cols, 0, rows, 0]
    while (stack.length > 0) {
      const at = stack.pop()!
      const c = at % cols
      const r = (at - c) / cols
      if (c < x0) x0 = c
      if (c > x1) x1 = c
      if (r < y0) y0 = r
      if (r > y1) y1 = r
      for (const n of [c > 0 ? at - 1 : -1, c < cols - 1 ? at + 1 : -1, at - cols, at + cols]) {
        if (n < 0 || n >= plain.length || seen[n] || plain[n]! < 0 || Math.abs(plain[n]! - colour) > SAME_COLOUR) continue
        seen[n] = 1
        mine.add(n)
        stack.push(n)
      }
    }
    const inRow = (r: number): number => { let k = 0; for (let c = x0; c <= x1; c++) if (mine.has(r * cols + c)) k++; return k / (x1 - x0 + 1) }
    const inColumn = (c: number): number => { let k = 0; for (let r = y0; r <= y1; r++) if (mine.has(r * cols + c)) k++; return k / (y1 - y0 + 1) }
    // a square or two that stick out are where the edge falls between squares, not a part of the card
    if (x1 - x0 >= 8 && y1 - y0 >= 5) {
      if (inRow(y0) < STRAY) y0++
      if (inRow(y1) < STRAY) y1--
      if (inColumn(x0) < STRAY) x0++
      if (inColumn(x1) < STRAY) x1--
    }
    const [w, h] = [x1 - x0 + 1, y1 - y0 + 1]
    const part = (w * h) / (cols * rows)
    if (part < SMALLEST_CARD || part > LARGEST_CARD || w < 8 || h < 5) continue
    let edge = 0
    for (let c = x0; c <= x1; c++) edge += (mine.has(y0 * cols + c) ? 1 : 0) + (mine.has(y1 * cols + c) ? 1 : 0)
    for (let r = y0; r <= y1; r++) edge += (mine.has(r * cols + x0) ? 1 : 0) + (mine.has(r * cols + x1) ? 1 : 0)
    if (edge >= CARD_EDGE * 2 * (w + h)) out.push({ x: x0 * CELL, y: y0 * CELL, w: w * CELL, h: h * CELL })
  }
  return out
}
