import type { RecordedEvent, Rect, ScreenSize } from '../recording/types'
import { fitting, showAll, shows, surroundings } from './frames'
import { smoothInPlace } from './smooth'
import { simplifyCurve, type CameraKeyframe, type CameraPath } from './zoomPlanner'

/**
 * The on-screen rectangle a portrait camera (e.g. 9:16 Shorts) shows:
 * full screen height divided by zoom, width derived from the aspect ratio.
 * The center is clamped so the rect never leaves the screen.
 */
export function portraitRect(
  cx: number,
  cy: number,
  zoom: number,
  screen: ScreenSize,
  aspect = 9 / 16
): Rect {
  const h = screen.height / Math.max(1, zoom)
  const w = h * aspect
  const ccx = Math.min(Math.max(cx, w / 2), screen.width - w / 2)
  const ccy = Math.min(Math.max(cy, h / 2), screen.height - h / 2)
  return { x: ccx - w / 2, y: ccy - h / 2, w, h }
}

/**
 * Re-center a landscape camera path for a portrait (Shorts) crop: same
 * keyframe times and zoom levels, but every center clamped so the portrait
 * rect stays fully inside the screen. Returns a new path; the input is
 * not mutated.
 */
export function planVerticalCamera(path: CameraPath, aspect = 9 / 16): CameraPath {
  const { screen } = path
  const keyframes = path.keyframes.map((k) => {
    const h = screen.height / Math.max(1, k.zoom)
    const w = h * aspect
    const cx = Math.min(Math.max(k.cx, w / 2), screen.width - w / 2)
    const cy = Math.min(Math.max(k.cy, h / 2), screen.height - h / 2)
    return { t: k.t, cx, cy, zoom: k.zoom }
  })
  return { version: path.version, screen: path.screen, durationSec: path.durationSec, keyframes }
}

/** A portrait crop is already a close-up; only this share of a landscape zoom is added on top. */
const PORTRAIT_ZOOM_SHARE = 0.4
const FOLLOW_SMOOTH_SEC = 0.32
const DEAD_ZONE = 0.14
const SAMPLE_HZ = 60

/**
 * Camera for the vertical version. A portrait crop shows less than a third of
 * the screen's width, so staying in the middle misses most of what happens.
 * This one travels sideways with the pointer for the whole video (dead zone,
 * averaged over past and future) and zooms more gently than the landscape camera.
 */
export function followVertically(path: CameraPath, events: RecordedEvent[], aspect = 9 / 16): CameraPath {
  const { screen, durationSec } = path
  const W = screen.width
  const H = screen.height
  const pts: Array<Extract<RecordedEvent, { x: number; y: number }>> = []
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!
    if ('x' in e && 'y' in e) pts.push(e)
  }
  const n = Math.ceil(durationSec * SAMPLE_HZ) + 1
  const zooms = new Float64Array(n)
  const cys = new Float64Array(n)
  const kfs = path.keyframes
  const kfsLen = kfs.length
  const sampled = path.sampled === true
  let kIdx = 0
  for (let k = 0; k < n; k++) {
    const t = k / SAMPLE_HZ < durationSec ? k / SAMPLE_HZ : durationSec
    let baseCy: number
    let baseZoom: number
    if (kfsLen === 0) {
      baseCy = H / 2
      baseZoom = 1
    } else if (t <= kfs[0]!.t) {
      baseCy = kfs[0]!.cy
      baseZoom = kfs[0]!.zoom
    } else if (t >= kfs[kfsLen - 1]!.t) {
      const last = kfs[kfsLen - 1]!
      baseCy = last.cy
      baseZoom = last.zoom
    } else {
      while (kIdx + 1 < kfsLen - 1 && kfs[kIdx + 1]!.t <= t) kIdx++
      const a = kfs[kIdx]!
      const b = kfs[kIdx + 1]!
      const u = (t - a.t) / (b.t - a.t)
      const s = sampled ? u : u * u * u * (u * (u * 6 - 15) + 10)
      baseCy = a.cy + (b.cy - a.cy) * s
      baseZoom = a.zoom + (b.zoom - a.zoom) * s
    }
    const zoom = 1 + (baseZoom - 1) * PORTRAIT_ZOOM_SHARE
    const h = H / zoom
    const halfH = h / 2
    zooms[k] = zoom
    cys[k] = baseCy < halfH ? halfH : baseCy > H - halfH ? H - halfH : baseCy
  }
  const around = surroundings(events)
  const xs = new Float64Array(n)
  let i = 0
  let cx = pts[0]?.x ?? W / 2
  const lookAhead = 2 * FOLLOW_SMOOTH_SEC
  const hAspect = H * aspect
  for (let k = 0; k < n; k++) {
    const t = k / SAMPLE_HZ < durationSec ? k / SAMPLE_HZ : durationSec
    const w = hAspect / zooms[k]!
    const cy = cys[k]!
    while (i + 1 < pts.length && pts[i + 1]!.t <= t) i++
    const p = pts[i]
    const dead = w * DEAD_ZONE
    const area = p ? fitting(around(t + lookAhead, p), w, H) : null
    if (area && shows({ x: cx, y: cy }, { ...area, y: cy, h: 0 }, w, 1)) {
      xs[k] = cx
      continue
    }
    if (p && p.x > cx + dead) cx = p.x - dead
    else if (p && p.x < cx - dead) cx = p.x + dead
    if (area) cx = showAll({ x: cx, y: cy }, area, w, H).x
    const halfW = w / 2
    cx = cx < halfW ? halfW : cx > W - halfW ? W - halfW : cx
    xs[k] = cx
  }
  const soft = smoothInPlace(xs, FOLLOW_SMOOTH_SEC * SAMPLE_HZ)
  const round6 = (v: number): number => Math.round(v * 1e6) / 1e6
  const cutIndices = path.cuts && path.cuts.length > 0
    ? [...new Set(path.cuts.map((t) => Math.round(t * SAMPLE_HZ)).filter((k) => k > 0 && k < n))].sort((a, b) => a - b)
    : []
  const cutRaw = cutIndices.length > 0 ? new Map(cutIndices.map((k) => [k, soft[k]!])) : null
  for (let k = 0; k < n; k++) {
    const sk = soft[k]!
    const halfW = (hAspect / zooms[k]!) * 0.5
    soft[k] = round6(sk < halfW ? halfW : sk > W - halfW ? W - halfW : sk)
    cys[k] = round6(cys[k]!)
    zooms[k] = round6(zooms[k]!)
  }
  const keep = new Uint8Array(n)
  const bounds = [0, ...cutIndices, n]
  for (let s = 0; s + 1 < bounds.length; s++) {
    const first = bounds[s]!
    const end = bounds[s + 1]!
    const count = end - first
    const sx = soft.subarray(first, end)
    const sy = cys.subarray(first, end)
    const sz = zooms.subarray(first, end)
    const ks = keep.subarray(first, end)
    let idx = 0
    while (idx < count) {
      let j = idx + 1
      while (j < count && sx[j] === sx[idx] && sy[j] === sy[idx] && sz[j] === sz[idx]) j++
      if (j - idx >= 2) {
        ks[idx] = 1
        ks[j - 1] = 1
        idx = j
      } else {
        const runStart = idx > 0 ? idx - 1 : 0
        while (j < count && !(j + 1 < count && sx[j] === sx[j + 1] && sy[j] === sy[j + 1] && sz[j] === sz[j + 1])) j++
        const runEnd = j < count ? j : count - 1
        simplifyCurve(sx, sy, sz, runStart, runEnd, 0.08, 0.0002, ks)
        idx = runEnd + 1
      }
    }
  }
  const cutSet = cutIndices.length > 0 ? new Set(cutIndices) : null
  const keyframes: CameraKeyframe[] = []
  for (let k = 0; k < n; k++) {
    const isCut = cutSet !== null && cutSet.has(k)
    if (!keep[k] && !isCut) continue
    const tk = k / SAMPLE_HZ < durationSec ? k / SAMPLE_HZ : durationSec
    if (isCut && k > 0) {
      const prevHalfW = (hAspect / zooms[k - 1]!) * 0.5
      const prevSk = cutRaw!.get(k)!
      const prevCx = round6(prevSk < prevHalfW ? prevHalfW : prevSk > W - prevHalfW ? W - prevHalfW : prevSk)
      keyframes.push({ t: tk, cx: prevCx, cy: cys[k - 1]!, zoom: zooms[k - 1]! })
    }
    keyframes.push({ t: tk, cx: soft[k]!, cy: cys[k]!, zoom: zooms[k]! })
  }
  return { version: 1, screen, durationSec, keyframes, sampled: true, ...(path.cuts ? { cuts: path.cuts } : {}) }
}
