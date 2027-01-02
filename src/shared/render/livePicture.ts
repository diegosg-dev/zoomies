import type { LivePicture } from '../ipc'
import { PictureScreen } from './pictureScreen'

type Running = Exclude<LivePicture, string>

export interface LivePictureOptions {
  /**
   * Use a lightweight software-backed 2D canvas instead of WebGL2 (for the small
   * 20 fps start-screen preview) so Chromium never initializes ANGLE/WebGL2 in the
   * GPU process until the editor opens.
   */
  lightweight?: boolean
}

/**
 * Fast integer BT.709 studio-swing (TV range) NV12 -> RGBA conversion matching
 * `PictureScreen` WebGL2 shader and `liveColors.test.ts` within <= 2/255.
 */
export function nv12ToRgbaBt709(nv12: Uint8Array, width: number, height: number, out: Uint8ClampedArray): void {
  const ySize = width * height
  for (let y = 0; y < height; y++) {
    const yRow = y * width
    const uvRow = ySize + (y >> 1) * width
    let dst = yRow * 4
    for (let x = 0; x < width; x += 2) {
      const u = nv12[uvRow + x]! - 128
      const v = nv12[uvRow + x + 1]! - 128
      // Fixed-point (<< 10): 1.16438=1192, 1.79274=1836, 0.21325=218, 0.53291=546, 2.11240=2163
      const rv = 1836 * v
      const guv = -218 * u - 546 * v
      const bu = 2163 * u

      const l0 = 1192 * (nv12[yRow + x]! - 16)
      out[dst] = (l0 + rv + 512) >> 10
      out[dst + 1] = (l0 + guv + 512) >> 10
      out[dst + 2] = (l0 + bu + 512) >> 10
      out[dst + 3] = 255

      const l1 = 1192 * (nv12[yRow + x + 1]! - 16)
      out[dst + 4] = (l1 + rv + 512) >> 10
      out[dst + 5] = (l1 + guv + 512) >> 10
      out[dst + 6] = (l1 + bu + 512) >> 10
      out[dst + 7] = 255
      dst += 8
    }
  }
}

/**
 * Shows pictures of the running screen on a canvas, one per refresh of the
 * display. They arrive unevenly, two at once and then none; one may wait for
 * its turn, which makes the movement even and costs a sixtieth of a second.
 */
export class LivePictureView {
  private line: Running[] = []
  private raf = 0
  private ctx2d: CanvasRenderingContext2D | null = null
  private img2d: ImageData | null = null
  private readonly lightweight: boolean

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onShown: () => void = () => undefined,
    opts?: LivePictureOptions
  ) {
    this.lightweight = opts?.lightweight === true
  }

  add(p: Running): void {
    while (this.line.length > 1) this.line.shift()
    this.line.push(p)
    if (this.raf === 0) this.raf = requestAnimationFrame(this.show)
  }

  /** a single picture, where running ones do not exist */
  still(image: ImageBitmap): void {
    const screen = this.lightweight ? null : PictureScreen.on(this.canvas)
    if (screen) screen.showImage(image)
    else this.draw(image, image.width, image.height)
    this.onShown()
  }

  close(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.line = []
    this.img2d = null
    this.ctx2d = null
    if (this.lightweight) {
      this.canvas.width = 0
      this.canvas.height = 0
    } else {
      PictureScreen.dispose(this.canvas)
    }
  }

  private show = (): void => {
    const p = this.line.shift()!
    if (this.lightweight) {
      this.drawNv12Software(p)
    } else {
      const screen = PictureScreen.on(this.canvas)
      if (screen) screen.show(p)
      else this.drawNv12Software(p)
    }
    this.raf = this.line.length > 0 ? requestAnimationFrame(this.show) : 0
    this.onShown()
  }

  private drawNv12Software({ width, height, data }: Running): void {
    const c = this.canvas
    if (c.width !== width || c.height !== height) {
      c.width = width
      c.height = height
      this.img2d = null
    }
    const ctx = (this.ctx2d ??= c.getContext('2d', { alpha: false, willReadFrequently: true }))
    if (!ctx) return
    const img = (this.img2d ??= ctx.createImageData(width, height))
    nv12ToRgbaBt709(data, width, height, img.data)
    ctx.putImageData(img, 0, 0)
  }

  /** without a graphics card */
  private draw(image: CanvasImageSource, width: number, height: number): void {
    const c = this.canvas
    if (c.width !== width || c.height !== height) {
      c.width = width
      c.height = height
      this.img2d = null
    }
    const ctx = (this.ctx2d ??= c.getContext('2d', { alpha: false, willReadFrequently: this.lightweight }))
    ctx?.drawImage(image, 0, 0)
  }
}
