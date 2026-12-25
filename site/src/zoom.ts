/**
 * The endless zoom: every scene sits inside the one before it, in a round
 * hole ("portal"). Position 0 shows scene 0, position 1.5 is halfway between
 * scene 1 and scene 2. Pure numbers, no drawing.
 */
export interface Portal {
  x: number
  y: number
  /** radius of the hole, in units of the scene it is in */
  r: number
}

export interface Shot {
  scene: number
  /** centre of the picture, in units of that scene */
  cx: number
  cy: number
  /** magnification of that scene */
  k: number
}

/** Size of the next scene relative to this one, when it has to fill `reach` units around its centre. */
export const portalScale = (p: Portal, reach: number): number => p.r / reach

export function shotAt(pos: number, portals: Portal[], reach: number): Shot {
  const scene = Math.max(0, Math.min(portals.length, Math.floor(pos)))
  const portal = portals[scene]
  const u = pos - scene
  if (!portal || u <= 0) return { scene, cx: 0, cy: 0, k: 1 }
  const s = portalScale(portal, reach)
  // a straight zoom towards one fixed point, the same speed all the way
  const w = s ** u
  const go = (1 - w) / (1 - s)
  return { scene, cx: portal.x * go, cy: portal.y * go, k: 1 / w }
}

/**
 * Scroll distance to zoom position: rest at every scene, dive in between.
 * Never goes backwards, and whole numbers map onto themselves.
 */
export function dwell(scroll: number, stops: number): number {
  const p = Math.max(0, Math.min(stops, scroll))
  const i = Math.min(stops - 1, Math.floor(p))
  const from = i === 0 ? 0.03 : 0.24
  const to = i === stops - 1 ? 0.96 : 0.8
  const u = Math.max(0, Math.min(1, (p - i - from) / (to - from)))
  return i + u * u * (3 - 2 * u)
}

/** One step of a slightly bouncy spring; stable for any frame time. */
export function spring(x: number, v: number, target: number, dt: number): [number, number] {
  const steps = Math.max(1, Math.ceil(dt / 0.008))
  const h = Math.min(dt, 0.1) / steps
  for (let i = 0; i < steps; i++) {
    v += (190 * (target - x) - 22 * v) * h
    x += v * h
  }
  return Math.abs(target - x) < 1e-4 && Math.abs(v) < 1e-3 ? [target, 0] : [x, v]
}
