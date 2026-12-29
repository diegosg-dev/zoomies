/** Runs in a browser for check-picture.ts: every scene drawn by the graphics card and by an ordinary canvas. */
import type { CaptionOverlay } from '../src/shared/captions/captions'
import { browserKit } from '../src/shared/render/browserKit'
import { composeScene, drawScene, type Picture, type SceneFrame } from '../src/shared/render/scene'
import { defaultRenderStyle, type RenderStyle } from '../src/shared/render/style'

// this computer draws in software, which the app itself would rather not use
const getContext = OffscreenCanvas.prototype.getContext as (this: OffscreenCanvas, kind: string, how?: object) => RenderingContext | null
OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, kind: string, how?: object) {
  return getContext.call(this, kind, { ...how, failIfMajorPerformanceCaveat: false })
} as typeof OffscreenCanvas.prototype.getContext

const W = 1280
const H = 720
const screen = { width: 1920, height: 1080 }

function made(width: number, height: number, key: string, paint: (c: OffscreenCanvasRenderingContext2D) => void): Picture {
  const canvas = new OffscreenCanvas(width, height)
  const c = canvas.getContext('2d')!
  paint(c)
  return {
    width, height,
    texture: () => ({ width, height, key, send: (take) => take(canvas) }),
    draw: (ctx, ...r) => ctx.drawImage(canvas, ...r)
  }
}
/** text, thin lines, colours and soft shades: where a wrong filter shows */
const page = made(screen.width, screen.height, 'screen', (c) => {
  const g = c.createLinearGradient(0, 0, 1920, 1080)
  g.addColorStop(0, '#f4f6fb')
  g.addColorStop(1, '#8fa3c8')
  c.fillStyle = g
  c.fillRect(0, 0, 1920, 1080)
  for (let i = 0; i < 24; i++) {
    c.fillStyle = `hsl(${i * 40} 70% 45%)`
    c.fillRect(60 + (i % 6) * 310, 60 + Math.floor(i / 6) * 260, 260, 36)
    c.fillStyle = '#16181d'
    c.font = `${14 + (i % 4) * 6}px sans-serif`
    for (let l = 0; l < 6; l++) c.fillText(`Line ${l} of the box ${i}: quick brown fox`, 60 + (i % 6) * 310, 130 + Math.floor(i / 6) * 260 + l * 26, 280)
  }
  c.strokeStyle = '#000'
  for (let x = 0; x < 1920; x += 160) c.strokeRect(x + 0.5, 0.5, 1, 1080)
})
const face = made(960, 720, 'face', (c) => {
  const g = c.createRadialGradient(480, 300, 40, 480, 300, 600)
  g.addColorStop(0, '#f3c9a5')
  g.addColorStop(1, '#27405e')
  c.fillStyle = g
  c.fillRect(0, 0, 960, 720)
  c.fillStyle = '#222'
  c.fillRect(390, 260, 40, 24)
  c.fillRect(530, 260, 40, 24)
})

const whole = { x: 0, y: 0, w: 1920, h: 1080 }
const near = (zoom: number, x = 700, y = 420) => ({ x, y, w: 1920 / zoom, h: 1080 / zoom })
const bubble = { x: 0.76, y: 0.68, w: 0.21, h: 0.28 }
const caption: CaptionOverlay = {
  lines: [{ text: 'press this button', words: [{ text: 'press', colStart: 0, colEnd: 5 }, { text: 'this', colStart: 6, colEnd: 10 }, { text: 'button', colStart: 11, colEnd: 17 }] }],
  activeWord: { line: 0, word: 1 }
}
const scene = (style: Partial<RenderStyle>, more: Partial<SceneFrame> = {}): SceneFrame => ({
  out: { width: W, height: H }, screen, view: whole, uiScale: H / 1080, t: 2, picture: page, cursor: null, caption: null, webcam: null, style: { ...defaultRenderStyle(), ...style }, ...more
})
const plain = { backdrop: 'solid', paddingPx: 0, cornerRadiusPx: 0 } as const
const moved = (zoom: number, by: number): Partial<SceneFrame> => ({ view: near(zoom), motion: { from: near(zoom, 700 - by, 420 - by / 3), to: near(zoom, 700 + by, 420 + by / 3) } })
const frame = { x: 32, y: 18, w: 1216, h: 684 }

const SCENES: Record<string, SceneFrame> = {
  'all of the screen': scene(plain),
  'a little closer': scene(plain, { view: near(1.6, 700, 380) }),
  'close': scene(plain, { view: near(3) }),
  'at the edge of the screen': scene(plain, { view: near(3, 0, 0) }),
  'at the other edge': scene(plain, { view: near(3, 1280, 720) }),
  'moving': scene(plain, moved(2.5, 25)),
  'moving slowly': scene(plain, moved(2.5, 1)),
  'much smaller': scene(plain, { out: { width: 640, height: 360 }, uiScale: 360 / 1080 }),
  'one colour behind, round': scene({ backdrop: 'solid' }),
  'wallpaper behind': scene({ backdrop: 'wallpaper' }, { view: near(2) }),
  'blur behind, round': scene({}),
  'blur behind, very round': scene({ cornerRadiusPx: 300, shadowAlpha: 1 }),
  'blur behind, square': scene({ cornerRadiusPx: 0 }),
  'blur behind, no margin, round': scene({ paddingPx: 0 }),
  'blur behind, no margin, square': scene({ paddingPx: 0, cornerRadiusPx: 0 }),
  'blur behind, close': scene({}, { view: near(3) }),
  'blur behind, moving': scene({}, moved(2.5, 25)),
  'something hidden': scene(plain, { hidden: [{ x: 370, y: 100, w: 260, h: 170 }, { x: 60, y: 60, w: 900, h: 36 }] }),
  'something hidden, close, blur behind': scene({}, { view: near(2.5, 500, 100), hidden: [{ x: 680, y: 120, w: 260, h: 170 }] }),
  'pointer, click and caption': scene({}, { cursor: { x: 900, y: 500, visible: true, clicks: [{ t: 1.85, x: 900, y: 500, button: 'left' }] }, caption }),
  'fast pointer': scene({}, { cursor: { x: 900, y: 500, visible: true, clicks: [] }, trail: { from: { x: 760, y: 420 }, to: { x: 1040, y: 640 } } }),
  'camera in the corner': scene({}, { webcam: { picture: face, rect: bubble }, cursor: { x: 900, y: 500, visible: true, clicks: [] }, caption }),
  'round mirrored camera': scene({ webcamCircle: true, webcamMirror: true }, { webcam: { picture: face, rect: { ...bubble, w: 0.16, h: 0.28 } } }),
  'camera alone, blur behind': scene({}, { webcam: { picture: face, rect: bubble }, layout: { frame, screen: frame, webcam: frame, small: 0, covered: true, still: true } as SceneFrame['layout'] }),
  'side by side': scene({}, { webcam: { picture: face, rect: bubble }, layout: { frame, screen: { x: 32, y: 120, w: 800, h: 450 }, webcam: { x: 852, y: 120, w: 396, h: 450 }, small: 0, covered: false, still: true } as SceneFrame['layout'] })
}

const pixelsOf = (paint: (c: OffscreenCanvasRenderingContext2D) => void, out: { width: number; height: number }): Uint8Array<ArrayBuffer> => {
  const c = new OffscreenCanvas(out.width, out.height).getContext('2d', { willReadFrequently: true })!
  paint(c)
  return new Uint8Array(c.getImageData(0, 0, out.width, out.height).data)
}
const tell = (path: string, body: BodyInit): Promise<Response> => fetch(path, { method: 'POST', body })

async function main(): Promise<void> {
  const card = browserKit(false)
  if (!card.optics) throw new Error('the shaders do not work, see the warning above')
  const canvas = browserKit(true)
  for (const [name, f] of Object.entries(SCENES)) {
    let done = false
    const byCard = pixelsOf((c) => {
      const picture = composeScene(card, f)
      if (picture) c.drawImage(picture, 0, 0)
      done = picture !== null
    }, f.out)
    if (!done) throw new Error(`"${name}" was not drawn by the graphics card`)
    const q = `name=${encodeURIComponent(name)}&width=${f.out.width}&height=${f.out.height}${f.style.backdrop === 'blur' ? '&blurred=1' : ''}`
    await tell(`/picture?by=card&${q}`, byCard)
    await tell(`/picture?by=canvas&${q}`, pixelsOf((c) => drawScene(c, canvas, f), f.out))
  }
  // the export's and the magnifying glass' own way of enlarging
  const shot = { view: near(3), from: near(3), to: near(3), width: W, height: H }
  for (const [name, s] of Object.entries({ 'enlarged alone': shot, 'enlarged alone, moving': { ...shot, from: near(3, 680), to: near(3, 720) } })) {
    const q = `name=${encodeURIComponent(name)}&width=${W}&height=${H}`
    await tell(`/picture?by=card&${q}`, pixelsOf((c) => {
      const image = card.optics!.draw(page.texture!()!, s)
      if (!image) throw new Error(`"${name}" was not drawn by the graphics card`)
      c.drawImage(image, 0, 0, W, H, 0, 0, W, H)
    }, { width: W, height: H }))
    const f = scene(plain, { view: s.view, motion: { from: s.from, to: s.to } })
    await tell(`/picture?by=canvas&${q}`, pixelsOf((c) => drawScene(c, canvas, f), f.out))
  }
}

const warned: string[] = []
const warn = console.warn
console.warn = (...all: unknown[]) => { warned.push(all.map(String).join(' ')); warn(...all) }
main().then(() => tell('/done', ''), (e: unknown) => tell('/done', [String(e), ...warned].join('\n')))
