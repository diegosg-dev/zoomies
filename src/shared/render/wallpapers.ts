import type { Ctx2D } from './scene'

/**
 * Built-in backgrounds: soft lights on a base color. They are drawn, not
 * stored, so they are sharp at any size and add nothing to the download.
 */
export interface Wallpaper {
  id: string
  name: string
  base: string
  /** x, y, radius x, radius y (fractions of the picture), color */
  lights: ReadonlyArray<readonly [number, number, number, number, string]>
}

export const WALLPAPERS: readonly Wallpaper[] = [
  { id: 'ember', name: 'Ember', base: '#2a0f1f', lights: [[0.1, 0.05, 0.75, 0.8, '#ff6a3d'], [0.95, 0.15, 0.6, 0.75, '#c2255c'], [0.75, 1.05, 0.75, 0.7, '#4c1d95'], [0.15, 1.0, 0.55, 0.6, '#ffb35c']] },
  { id: 'lagoon', name: 'Lagoon', base: '#06283d', lights: [[0.05, 0.1, 0.7, 0.8, '#1fb6a6'], [0.9, 0.0, 0.6, 0.7, '#2563eb'], [0.85, 1.0, 0.7, 0.7, '#0b7285'], [0.2, 1.1, 0.6, 0.6, '#a7f3d0']] },
  { id: 'orchard', name: 'Orchard', base: '#1d3b1f', lights: [[0.1, 0.0, 0.7, 0.8, '#b7d968'], [0.95, 0.2, 0.6, 0.8, '#2f7d4f'], [0.6, 1.1, 0.8, 0.7, '#0f5257'], [0.0, 1.0, 0.5, 0.6, '#f6e27a']] },
  { id: 'peony', name: 'Peony', base: '#7a2e5d', lights: [[0.0, 0.0, 0.7, 0.8, '#ffc2d1'], [1.0, 0.1, 0.65, 0.8, '#ff8fab'], [0.9, 1.05, 0.7, 0.7, '#7b2cbf'], [0.1, 1.05, 0.6, 0.6, '#ff9e6d']] },
  { id: 'glacier', name: 'Glacier', base: '#a9c7e8', lights: [[0.1, 0.0, 0.7, 0.8, '#f1f7ff'], [1.0, 0.1, 0.6, 0.8, '#6ea8fe'], [0.8, 1.1, 0.7, 0.7, '#8f7ae5'], [0.0, 1.0, 0.6, 0.6, '#c9f2f0']] },
  { id: 'dune', name: 'Dune', base: '#b98556', lights: [[0.0, 0.0, 0.8, 0.8, '#fbe3c0'], [1.0, 0.0, 0.6, 0.8, '#e8a06a'], [0.9, 1.1, 0.7, 0.7, '#7c3f2c'], [0.2, 1.1, 0.6, 0.6, '#d9b27c']] },
  { id: 'midnight', name: 'Midnight', base: '#0a0d1f', lights: [[0.1, 0.0, 0.6, 0.7, '#27346f'], [1.0, 0.2, 0.55, 0.8, '#1a4a6e'], [0.7, 1.1, 0.7, 0.6, '#3b1f66'], [0.0, 1.0, 0.5, 0.5, '#101b46']] },
  { id: 'citrus', name: 'Citrus', base: '#f08c00', lights: [[0.0, 0.0, 0.7, 0.8, '#fff3bf'], [1.0, 0.0, 0.6, 0.8, '#ffd43b'], [1.0, 1.1, 0.7, 0.7, '#e8590c'], [0.1, 1.1, 0.6, 0.6, '#ff922b']] },
  { id: 'iris', name: 'Iris', base: '#2b2370', lights: [[0.0, 0.1, 0.7, 0.8, '#748ffc'], [1.0, 0.0, 0.6, 0.8, '#b197fc'], [0.9, 1.1, 0.7, 0.7, '#5f3dc4'], [0.1, 1.1, 0.6, 0.6, '#22b8cf']] },
  { id: 'graphite', name: 'Graphite', base: '#1b1c1f', lights: [[0.1, 0.0, 0.7, 0.8, '#4a4d55'], [1.0, 0.1, 0.6, 0.8, '#2c2e33'], [0.9, 1.1, 0.7, 0.7, '#101113'], [0.0, 1.0, 0.6, 0.6, '#33353b']] },
  { id: 'paper', name: 'Paper', base: '#e6e1d8', lights: [[0.1, 0.0, 0.7, 0.8, '#fbf9f5'], [1.0, 0.1, 0.6, 0.8, '#dcd3c4'], [0.9, 1.1, 0.7, 0.7, '#c9bfae'], [0.0, 1.0, 0.6, 0.6, '#f3eee4']] },
  { id: 'reef', name: 'Reef', base: '#0b4f6c', lights: [[0.0, 0.0, 0.65, 0.8, '#ff9a76'], [1.0, 0.0, 0.65, 0.85, '#20a4c9'], [0.8, 1.1, 0.7, 0.7, '#0a7d6c'], [0.0, 1.05, 0.6, 0.65, '#ff6f91']] }
]

export const wallpaperOf = (id: string | undefined): Wallpaper => WALLPAPERS.find((w) => w.id === id) ?? WALLPAPERS[0]!

const alpha = (hex: string, a: number): string => hex + Math.round(a * 255).toString(16).padStart(2, '0')
/** how a light fades towards its edge; more steps than a plain gradient, so no ring is visible */
const FADE: ReadonlyArray<readonly [number, number]> = [[0, 1], [0.2, 0.9], [0.4, 0.65], [0.6, 0.35], [0.8, 0.11], [1, 0]]

export function drawWallpaper(ctx: Ctx2D, w: number, h: number, wall: Wallpaper): void {
  ctx.fillStyle = wall.base
  ctx.fillRect(0, 0, w, h)
  for (const [x, y, rx, ry, color] of wall.lights) {
    ctx.save()
    ctx.translate(x * w, y * h)
    ctx.scale(rx * w, ry * h)
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    for (const [at, a] of FADE) g.addColorStop(at, alpha(color, a))
    ctx.fillStyle = g
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
}

/** The same picture as CSS, for buttons and the window's own light. */
export const wallpaperCss = (wall: Wallpaper): string =>
  [...wall.lights]
    .reverse()
    .map(([x, y, rx, ry, c]) => `radial-gradient(${rx * 100}% ${ry * 100}% at ${x * 100}% ${y * 100}%, ${FADE.map(([at, a]) => `${alpha(c, a)} ${at * 100}%`).join(', ')})`)
    .concat(wall.base)
    .join(', ')
