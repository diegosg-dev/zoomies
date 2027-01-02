import type { LivePicture } from '../ipc'
import { PictureScreen } from './pictureScreen'

type Running = Exclude<LivePicture, string>

/**
 * Shows pictures of the running screen on a canvas, one per refresh of the
 * display. They arrive unevenly, two at once and then none; one may wait for
 * its turn, which makes the movement even and costs a sixtieth of a second.
 */
export class LivePictureView {
  private line: Running[] = []
  private raf = 0

  constructor(private readonly canvas: HTMLCanvasElement, private readonly onShown: () => void = () => undefined) {}

  add(p: Running): void {
    while (this.line.length > 1) this.line.shift()
    this.line.push(p)
    if (this.raf === 0) this.raf = requestAnimationFrame(this.show)
  }

  /** a single picture, where running ones do not exist */
  still(image: ImageBitmap): void {
    const screen = PictureScreen.on(this.canvas)
    if (screen) screen.showImage(image)
    else this.draw(image, image.width, image.height)
    this.onShown()
  }

  close(): void {
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.line = []
    PictureScreen.dispose(this.canvas)
  }

  private show = (): void => {
    const p = this.line.shift()!
    const screen = PictureScreen.on(this.canvas)
    if (screen) screen.show(p)
    else {
      const f = new VideoFrame(p.data as Uint8Array<ArrayBuffer>, {
        format: 'NV12', codedWidth: p.width, codedHeight: p.height, timestamp: 0,
        colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false }
      })
      this.draw(f, p.width, p.height)
      f.close()
    }
    this.raf = this.line.length > 0 ? requestAnimationFrame(this.show) : 0
    this.onShown()
  }

  /** without a graphics card */
  private draw(image: CanvasImageSource, width: number, height: number): void {
    const c = this.canvas
    if (c.width !== width || c.height !== height) {
      c.width = width
      c.height = height
    }
    c.getContext('2d', { alpha: false })!.drawImage(image, 0, 0)
  }
}
