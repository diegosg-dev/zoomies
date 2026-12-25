/** Only the part of the app's `scene.ts` that the copied files ask for. */
import type { Rect } from '../recording/types'

export function contentRect(out: { width: number; height: number }, aspect: number, padding: number): Rect {
  const pad = Math.max(0, Math.min(padding, out.width / 2 - 1, out.height / 2 - 1))
  const maxW = out.width - 2 * pad
  const maxH = out.height - 2 * pad
  let w = Math.min(maxW, maxH * aspect)
  let h = w / aspect
  // absorb rounding, so an unpadded video covers the canvas to the last pixel
  if (out.width - w < 2 && pad === 0) w = out.width
  if (out.height - h < 2 && pad === 0) h = out.height
  return { x: Math.round((out.width - w) / 2), y: Math.round((out.height - h) / 2), w: Math.round(w), h: Math.round(h) }
}
