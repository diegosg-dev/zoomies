import type { LivePicture } from '../ipc'

/**
 * Shows pictures of the running screen on a canvas, one per refresh of the
 * display. They arrive unevenly, two at once and then none; one may wait for
 * its turn, which makes the movement even and costs a sixtieth of a second.
 */
export class LivePictureView {
  private line: VideoFrame[] = []
  private raf = 0

  constructor(private readonly canvas: HTMLCanvasElement, private readonly onShown: () => void = () => undefined) {}

  add({ width, height, data }: Exclude<LivePicture, string>): void {
    while (this.line.length > 1) this.line.shift()!.close()
    this.line.push(
      new VideoFrame(data as Uint8Array<ArrayBuffer>, {
        format: 'NV12', codedWidth: width, codedHeight: height, timestamp: 0,
        colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false }
      })
    )
    if (this.raf === 0) this.raf = requestAnimationFrame(this.show)
  }

  close(): void {
    cancelAnimationFrame(this.raf)
    for (const f of this.line) f.close()
    this.line = []
  }

  private show = (): void => {
    const f = this.line.shift()!
    const c = this.canvas
    if (c.width !== f.displayWidth || c.height !== f.displayHeight) {
      c.width = f.displayWidth
      c.height = f.displayHeight
    }
    c.getContext('2d', { alpha: false })!.drawImage(f, 0, 0)
    f.close()
    this.raf = this.line.length > 0 ? requestAnimationFrame(this.show) : 0
    this.onShown()
  }
}
