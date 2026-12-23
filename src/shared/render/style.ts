import type { Backdrop, ProjectFile } from '../recording/types'

export interface Rgb {
  r: number
  g: number
  b: number
}

/** Every size is in pixels of a 1080p video and scales with the output. */
export interface RenderStyle {
  background: Rgb
  /** 'gradient' and 'solid' are made from `background`; 'blur' = darkened blurred copy of the frame */
  backdrop: Backdrop
  /** id of the built-in wallpaper */
  wallpaper: string
  /** fraction of brightness removed from the blurred backdrop (0..1) */
  backdropDarken: number
  paddingPx: number
  cornerRadiusPx: number
  shadowColor: Rgb
  shadowAlpha: number
  shadowBlurPx: number
  shadowOffsetYPx: number
  /** height of the drawn pointer */
  cursorScalePx: number
  clickColor: Rgb
  clickEffectSec: number
  captionFontPx: number
  captionColor: Rgb
  /** color of the word being spoken */
  captionHighlightColor: Rgb
  captionBgColor: Rgb
  captionBgAlpha: number
  /** gap between the captions and the bottom edge of the video */
  captionBottomMarginPx: number
  webcamCornerRadiusPx: number
  webcamCircle: boolean
  webcamMirror: boolean
  /** 0 = no border */
  webcamBorderPx: number
  webcamBorderColor: Rgb
  webcamBorderAlpha: number
}

export const defaultRenderStyle = (): RenderStyle => ({
  background: { r: 15, g: 17, b: 21 },
  backdrop: 'blur',
  wallpaper: 'ember',
  backdropDarken: 0.45,
  paddingPx: 48,
  cornerRadiusPx: 20,
  shadowColor: { r: 0, g: 0, b: 0 },
  shadowAlpha: 0.55,
  shadowBlurPx: 28,
  shadowOffsetYPx: 14,
  cursorScalePx: 38,
  clickColor: { r: 255, g: 213, b: 79 },
  clickEffectSec: 0.45,
  captionFontPx: 44,
  captionColor: { r: 245, g: 245, b: 247 },
  captionHighlightColor: { r: 255, g: 213, b: 79 },
  captionBgColor: { r: 0, g: 0, b: 0 },
  captionBgAlpha: 0.66,
  captionBottomMarginPx: 44,
  webcamCornerRadiusPx: 18,
  webcamCircle: false,
  webcamMirror: false,
  webcamBorderPx: 2,
  webcamBorderColor: { r: 255, g: 255, b: 255 },
  webcamBorderAlpha: 0.35
})

const FALLBACK: Rgb = { r: 15, g: 17, b: 21 }

export function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return FALLBACK
  const n = parseInt(m[1]!, 16)
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

/**
 * The two ends of the gradient belonging to a color: neighbours on the color
 * wheel, one lighter and one darker, so any single choice gives a good pair.
 */
export function gradientOf(c: Rgb): { from: Rgb; to: Rgb } {
  const max = Math.max(c.r, c.g, c.b) / 255
  const min = Math.min(c.r, c.g, c.b) / 255
  const l = (max + min) / 2
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  const [r, g, b] = [c.r / 255, c.g / 255, c.b / 255]
  const h = d === 0 ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4)
  const at = (hue: number, light: number): Rgb => {
    const f = (n: number): number => {
      const k = (n + hue / 30) % 12
      return Math.round(255 * (light - s * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
    }
    return { r: f(0), g: f(8), b: f(4) }
  }
  return { from: at((h + 330) % 360, Math.min(0.94, l + 0.12)), to: at((h + 30) % 360, Math.max(0.04, l * 0.62)) }
}

/** Map the editable project.json onto renderer style overrides. */
export function styleFromProject(project: ProjectFile): Partial<RenderStyle> {
  const bg = project.background
  return {
    background: hexToRgb(bg.color),
    paddingPx: bg.paddingPx,
    cornerRadiusPx: bg.cornerRadiusPx,
    ...(bg.backdrop ? { backdrop: bg.backdrop } : {}),
    ...(bg.wallpaper ? { wallpaper: bg.wallpaper } : {}),
    ...(project.webcamBubble?.shape === 'circle' ? { webcamCircle: true } : {}),
    ...(project.webcamBubble?.mirror ? { webcamMirror: true } : {}),
    ...(project.cursor?.clicks === false ? { clickEffectSec: 0 } : {})
  }
}
