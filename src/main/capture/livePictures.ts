import { spawn, type ChildProcess } from 'node:child_process'
import { cpus, totalmem } from 'node:os'
import type { WebContents } from 'electron'
import { livePictureArgs, type ScreenTarget } from '../../shared/capture/screenArgs'
import type { LivePicture } from '../../shared/ipc'
import { firstInLine } from '../effort'
import { nativeHelper } from '../nativeHelper'

const FIRST_PICTURE_MS = 3000
const LOOK_EVERY_MS = 1000
/** A window that does not keep up gets fewer pictures, never a growing queue of old ones. */
const MOST_WAITING = 3

interface Deps {
  ffmpeg(): string
  /** throws when the source cannot be filmed right now */
  target(): Promise<ScreenTarget>
  /** false: a filmed window was minimized or closed */
  visible(target: ScreenTarget): boolean
  to: WebContents
  /** ahead of other programs, as during a recording */
  first?: boolean
  /** lighter resolution & frame rate for the idle start-screen preview */
  preview?: boolean
  /** one picture is enough */
  once?: boolean
  /** nothing is captured any more */
  onStopped?(): void
}

/**
 * The screen as it is right now, for one of Zoomies' windows. Electron's own
 * way copies every picture through the processor and reached 24 pictures per
 * second during a recording; here the graphics chip captures and shrinks them.
 * They are only shown, never written anywhere.
 */
export class LivePictures {
  private proc: ChildProcess | null = null
  private stopNative: (() => void) | null = null
  private timers: NodeJS.Timeout[] = []
  private stopped = false
  private waiting = 0
  /** it ended by itself, and the window knows */
  ended = false

  constructor(private readonly deps: Deps) {
    void this.run()
  }

  /** the window has taken a picture */
  seen(): void {
    this.waiting = Math.max(0, this.waiting - 1)
  }

  stop(): void {
    this.stopped = true
    this.timers.forEach(clearInterval)
    this.timers = []
    this.stopNative?.()
    this.stopNative = null
    this.proc?.kill()
    this.proc = null
    this.deps.onStopped?.()
  }

  private send(p: LivePicture): void {
    const { to } = this.deps
    if (!this.stopped && !to.isDestroyed()) to.send('pictures:next', p)
  }

  /** nothing more comes */
  private finish(why: 'gone' | 'unavailable'): void {
    this.ended = true
    this.send(why)
    this.stop()
  }

  private async run(): Promise<void> {
    let target: ScreenTarget
    try {
      target = await this.deps.target()
    } catch {
      return this.finish('gone')
    }
    const lowSpec = totalmem() <= 8.5 * 1024 ** 3 || cpus().length <= 4
    const previewLimits = lowSpec ? { maxPixels: 768 * 432, maxFps: 20 } : { maxPixels: 854 * 480, maxFps: 24 }
    const how = livePictureArgs(target, this.deps.preview ? previewLimits : undefined)
    if (!how) return this.finish('unavailable')
    if (this.stopped) return
    const { width, height, args } = how
    if (target.platform === 'win32') {
      const helper = nativeHelper()
      if (helper) {
        try {
          const maxFps = this.deps.preview ? previewLimits.maxFps : Math.min(60, target.fps)
          const crop = target.within
            ? {
                x: (target.area.x - target.within.x) / target.within.w,
                y: (target.area.y - target.within.y) / target.within.h,
                w: target.area.w / target.within.w,
                h: target.area.h / target.within.h
              }
            : undefined
          let any = false
          const stopNative = await helper.startPreview(
            {
              ...(target.hwnd ? { hwnd: target.hwnd } : {}),
              ...(target.hmonitor ? { hmonitor: target.hmonitor } : {}),
              width,
              height,
              maxFps,
              cursor: true,
              once: this.deps.once ?? false,
              ...(crop ? { crop } : {})
            },
            (w, h, data) => {
              if (this.stopped) return
              any = true
              if (this.waiting >= MOST_WAITING) return
              this.waiting++
              this.send({ width: w, height: h, data })
              if (this.deps.once) this.stop()
            },
            (reason) => {
              if (this.stopped) return
              if (!any) {
                // Native preview failed before producing any frame: seamlessly fall back to FFmpeg
                this.timers.forEach(clearInterval)
                this.timers = []
                this.stopNative = null
                this.runFfmpeg(target, width, height, args)
                return
              }
              this.finish(reason === 'gone' ? 'gone' : 'unavailable')
            }
          )
          if (this.stopped) {
            stopNative()
            return
          }
          this.stopNative = stopNative
          this.timers = [
            setTimeout(() => {
              if (this.stopped || any) return
              this.stopNative?.()
              this.stopNative = null
              this.timers.forEach(clearInterval)
              this.timers = []
              this.runFfmpeg(target, width, height, args)
            }, FIRST_PICTURE_MS),
            setInterval(() => !this.deps.visible(target) && this.finish('gone'), LOOK_EVERY_MS)
          ]
          return
        } catch (e) {
          console.warn('native preview unavailable, falling back to ffmpeg:', e)
        }
      }
    }
    this.runFfmpeg(target, width, height, args)
  }

  private runFfmpeg(target: ScreenTarget, width: number, height: number, args: string[]): void {
    if (this.stopped) return
    const proc = (this.proc = spawn(this.deps.ffmpeg(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }))
    if (this.deps.first) firstInLine(proc.pid)
    const data = Buffer.allocUnsafeSlow((width * height * 3) / 2)
    let filled = 0
    let any = false
    let log = ''
    proc.stderr.on('data', (d: Buffer) => (log = (log + d.toString()).slice(-1000)))
    proc.stdout.on('data', (d: Buffer) => {
      for (let at = 0; at < d.length; ) {
        const n = Math.min(data.length - filled, d.length - at)
        // also while the window is behind: it may have caught up before this picture is complete
        d.copy(data, filled, at, at + n)
        filled += n
        at += n
        if (filled < data.length) break
        filled = 0
        any = true
        if (this.waiting >= MOST_WAITING) continue
        this.waiting++
        this.send({ width, height, data })
        if (this.deps.once) return this.stop()
      }
    })
    const over = (): void => {
      if (this.stopped) return
      if (!any) console.error('live picture:', log.trim())
      this.finish(any ? 'gone' : 'unavailable')
    }
    proc.once('error', over)
    proc.once('exit', over)
    this.timers = [
      setTimeout(() => !any && over(), FIRST_PICTURE_MS),
      setInterval(() => !this.deps.visible(target) && this.finish('gone'), LOOK_EVERY_MS)
    ]
  }
}
