import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { gradientOf, hexToRgb, type RenderStyle, type Rgb } from '../shared/render/style'
import { wallpaperOf } from '../shared/render/wallpapers'

export const FRAME_JSON = 1
export const FRAME_NV12 = 2

export interface NativeRectF {
  x: number
  y: number
  w: number
  h: number
}

export interface NativeRectI {
  x: number
  y: number
  w: number
  h: number
}

export interface NativeThumbTarget {
  id: string
  kind: 'monitor' | 'window'
  hwnd?: string
  hmonitor?: string
  rect?: NativeRectI
  icon?: boolean
}

export interface NativeThumbResult {
  id: string
  jpegBase64?: string
  iconBase64?: string
}

export interface NativePreviewStart {
  hwnd?: string
  hmonitor?: string
  width: number
  height: number
  maxFps: number
  cursor?: boolean
  once?: boolean
  crop?: NativeRectF
}

export interface NativeWallpaperLight {
  x: number
  y: number
  rx: number
  ry: number
  r: number
  g: number
  b: number
}

export interface NativeLiveStyle {
  backdropMode: 0 | 1 | 2 | 3
  bgRgb: [number, number, number]
  gradFrom: [number, number, number]
  gradTo: [number, number, number]
  wallpaperBase: [number, number, number]
  wallpaperLights: NativeWallpaperLight[]
  backdropDarken: number
  cornerRadiusPx: number
  shadowRgb: [number, number, number]
  shadowAlpha: number
  shadowBlurPx: number
  shadowOffsetYPx: number
  clickRgb: [number, number, number]
  webcamBorderRgb: [number, number, number]
  webcamBorderAlpha: number
  webcamBorderPx: number
  webcamMirror: boolean
}

export interface NativePoseClick {
  x: number
  y: number
  radius: number
  alpha: number
}

export interface NativePoseWebcam {
  rect: NativeRectF
  uv: NativeRectF
  radius: number
  borderPx: number
  borderAlpha: number
  shadowAlpha: number
  mirror: boolean
}

export interface NativePoseCursor {
  visible: boolean
  a: [number, number]
  m: [number, number]
  b: [number, number]
  size: number
}

export interface NativePoseUpdate {
  delaySec: number
  content: NativeRectF
  radius: number
  covered: boolean
  view: NativeRectF
  opens: NativeRectF
  closes: NativeRectF
  screenWidth: number
  screenHeight: number
  clicks: NativePoseClick[]
  cursor: NativePoseCursor | null
  webcam: NativePoseWebcam | null
}

export interface NativeLiveStart {
  title: string
  x: number
  y: number
  width: number
  height: number
  captureWidth: number
  captureHeight: number
  fps: number
  delayMs?: number
  hwnd?: string
  hmonitor?: string
  crop?: NativeRectF
  webcam?: string | null
  style: NativeLiveStyle
}

export interface NativeLiveHandlers {
  onFps?: (fps: number) => void
  onWebcamSize?: (width: number, height: number) => void
  onNoCamera?: (message?: string) => void
  onFailed?: (message: string) => void
}

export interface NativeLiveHandle {
  hwnd: string
  sendPose(pose: NativePoseUpdate): void
  stop(): Promise<void>
}

interface HelperResponse {
  req?: number
  ok?: boolean
  error?: string
  version?: string
  items?: NativeThumbResult[]
  hwnd?: string
  event?: string
  id?: number
  reason?: string
  fps?: number
  level?: number
  width?: number
  height?: number
  message?: string
}

const rgb01 = (c: Rgb): [number, number, number] => [c.r / 255, c.g / 255, c.b / 255]

/** Convert Zoomies' RenderStyle into the numeric struct expected by `zoomies-native.exe` HLSL. */
export function buildNativeLiveStyle(style: RenderStyle, uiScale = 1): NativeLiveStyle {
  const wall = wallpaperOf(style.wallpaper)
  const grad = gradientOf(style.background)
  const backdropMode: 0 | 1 | 2 | 3 =
    style.backdrop === 'blur' ? 3 : style.backdrop === 'wallpaper' ? 2 : style.backdrop === 'gradient' ? 1 : 0
  return {
    backdropMode,
    bgRgb: rgb01(style.background),
    gradFrom: rgb01(grad.from),
    gradTo: rgb01(grad.to),
    wallpaperBase: rgb01(hexToRgb(wall.base)),
    wallpaperLights: wall.lights.slice(0, 4).map(([x, y, rx, ry, hex]) => {
      const c = rgb01(hexToRgb(hex))
      return { x, y, rx, ry, r: c[0], g: c[1], b: c[2] }
    }),
    backdropDarken: style.backdropDarken,
    cornerRadiusPx: style.cornerRadiusPx * uiScale,
    shadowRgb: rgb01(style.shadowColor),
    shadowAlpha: style.shadowAlpha,
    shadowBlurPx: style.shadowBlurPx * uiScale,
    shadowOffsetYPx: style.shadowOffsetYPx * uiScale,
    clickRgb: rgb01(style.clickColor),
    webcamBorderRgb: rgb01(style.webcamBorderColor),
    webcamBorderAlpha: style.webcamBorderAlpha,
    webcamBorderPx: style.webcamBorderPx * uiScale,
    webcamMirror: style.webcamMirror
  }
}

/** Locate `zoomies-native.exe` when enabled and present on disk. */
export function findNativeHelper(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.ZOOMIES_NATIVE_HELPER === '0') return null
  if (env.ZOOMIES_NATIVE_BIN) {
    return existsSync(env.ZOOMIES_NATIVE_BIN) ? env.ZOOMIES_NATIVE_BIN : null
  }
  if (platform !== 'win32') return null
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [join(resources, 'native', 'zoomies-native.exe')] : []),
    join(process.cwd(), '.tools', 'win', 'native', 'zoomies-native.exe'),
    join(process.cwd(), 'native', 'target', 'release', 'zoomies-native.exe'),
    join(__dirname, '../../.tools/win/native/zoomies-native.exe'),
    join(__dirname, '../../native/target/release/zoomies-native.exe')
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

const REQUEST_TIMEOUT_MS = 6000
const RESTART_COOLDOWN_MS = 5000

/**
 * Framed stdin/stdout client for `zoomies-native.exe`.
 * Supports Phase 1 (thumbnails + WGC NV12 preview) and Phase 2 (native D3D11 OBS window).
 */
export class NativeHelperClient {
  private proc: ChildProcess | null = null
  private nextReq = 1
  private nextPreviewId = 1
  private pending = new Map<number, { ok: (r: HelperResponse) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>()
  private previews = new Map<number, { onFrame: (w: number, h: number, data: Buffer) => void; onEnded: (reason: string) => void }>()
  private liveHandlers: NativeLiveHandlers | null = null
  private micListener: ((level: number) => void) | null = null
  private rxBuf: Buffer = Buffer.alloc(0)
  private failedAt = 0
  private disposed = false

  constructor(private readonly command: string, private readonly args: string[] = []) {}

  private ensureProc(): ChildProcess {
    if (this.disposed) throw new Error('native helper disposed')
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return this.proc
    if (this.failedAt > 0 && Date.now() - this.failedAt < RESTART_COOLDOWN_MS) {
      throw new Error('native helper recently failed')
    }
    const proc = spawn(this.command, this.args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = proc
    this.rxBuf = Buffer.alloc(0)
    let errLog = ''
    proc.stderr?.on('data', (d: Buffer) => {
      errLog = (errLog + d.toString()).slice(-1000)
    })
    proc.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk))
    const onDown = (why: string): void => {
      if (this.proc !== proc) return
      this.proc = null
      this.rxBuf = Buffer.alloc(0)
      if (!this.disposed) this.failedAt = Date.now()
      const err = new Error(errLog.trim() ? `${why}: ${errLog.trim()}` : why)
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.fail(err)
      }
      this.pending.clear()
      for (const p of this.previews.values()) p.onEnded('unavailable')
      this.previews.clear()
      const lh = this.liveHandlers
      this.liveHandlers = null
      this.micListener = null
      lh?.onFailed?.(err.message)
    }
    proc.once('error', (e) => onDown(`native helper error: ${e.message}`))
    proc.once('exit', (code) => onDown(`native helper exited (${code ?? 'signal'})`))
    return proc
  }

  private onStdout(chunk: Buffer): void {
    this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk])
    let off = 0
    while (off + 5 <= this.rxBuf.length) {
      const kind = this.rxBuf[off]!
      const len = this.rxBuf.readUInt32LE(off + 1)
      if (off + 5 + len > this.rxBuf.length) break
      const payload = this.rxBuf.subarray(off + 5, off + 5 + len)
      off += 5 + len
      this.dispatchFrame(kind, payload)
    }
    if (off > 0) {
      this.rxBuf = off === this.rxBuf.length ? Buffer.alloc(0) : Buffer.from(this.rxBuf.subarray(off))
    }
  }

  private dispatchFrame(kind: number, payload: Buffer): void {
    if (kind === FRAME_JSON) {
      let msg: HelperResponse
      try {
        msg = JSON.parse(payload.toString('utf8')) as HelperResponse
      } catch {
        return
      }
      if (typeof msg.req === 'number') {
        const p = this.pending.get(msg.req)
        if (p) {
          clearTimeout(p.timer)
          this.pending.delete(msg.req)
          if (msg.ok) p.ok(msg)
          else p.fail(new Error(msg.error ?? 'native helper command failed'))
        }
        return
      }
      if (msg.event === 'preview-ended' && typeof msg.id === 'number') {
        const stream = this.previews.get(msg.id)
        this.previews.delete(msg.id)
        stream?.onEnded(msg.reason ?? 'gone')
      } else if (msg.event === 'live-fps') {
        this.liveHandlers?.onFps?.(Number(msg.fps) || 0)
      } else if (msg.event === 'mic-level') {
        this.micListener?.(Number(msg.level) || 0)
      } else if (msg.event === 'live-webcam-size' && typeof msg.width === 'number' && typeof msg.height === 'number') {
        this.liveHandlers?.onWebcamSize?.(msg.width, msg.height)
      } else if (msg.event === 'live-no-camera') {
        this.liveHandlers?.onNoCamera?.(msg.message)
      } else if (msg.event === 'live-failed') {
        const lh = this.liveHandlers
        this.liveHandlers = null
        lh?.onFailed?.(msg.message ?? 'native live window failed')
      }
    } else if (kind === FRAME_NV12 && payload.length >= 12) {
      const id = payload.readUInt32LE(0)
      const width = payload.readUInt32LE(4)
      const height = payload.readUInt32LE(8)
      const expected = (width * height * 3) / 2
      if (payload.length < 12 + expected) return
      const stream = this.previews.get(id)
      if (!stream) return
      // Copy slice so retaining the buffer across IPC never pins the larger rxBuf
      const data = Buffer.from(payload.subarray(12, 12 + expected))
      stream.onFrame(width, height, data)
    }
  }

  private sendRaw(obj: Record<string, unknown>): void {
    const proc = this.ensureProc()
    if (!proc.stdin || !proc.stdin.writable) throw new Error('native helper stdin unavailable')
    proc.stdin.write(JSON.stringify(obj) + '\n')
  }

  private request(op: string, body: Record<string, unknown> = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<HelperResponse> {
    const req = this.nextReq++
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(req)
        fail(new Error(`native helper timed out on ${op}`))
      }, timeoutMs)
      this.pending.set(req, { ok, fail, timer })
      try {
        this.sendRaw({ op, req, ...body })
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(req)
        fail(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  async ping(): Promise<string> {
    const r = await this.request('ping')
    return r.version ?? '0.0.0'
  }

  async listThumbnails(opts: {
    width: number
    height: number
    quality?: number
    items: NativeThumbTarget[]
  }): Promise<NativeThumbResult[]> {
    const r = await this.request('list-thumbnails', {
      width: opts.width,
      height: opts.height,
      quality: opts.quality ?? 75,
      items: opts.items
    })
    return r.items ?? []
  }

  async startPreview(
    opts: NativePreviewStart,
    onFrame: (width: number, height: number, data: Buffer) => void,
    onEnded: (reason: string) => void
  ): Promise<() => void> {
    const id = this.nextPreviewId++
    this.previews.set(id, { onFrame, onEnded })
    try {
      await this.request('preview-start', {
        id,
        ...(opts.hwnd ? { hwnd: opts.hwnd } : {}),
        ...(opts.hmonitor ? { hmonitor: opts.hmonitor } : {}),
        width: opts.width,
        height: opts.height,
        maxFps: opts.maxFps,
        cursor: opts.cursor ?? true,
        once: opts.once ?? false,
        ...(opts.crop ? { crop: opts.crop } : {})
      })
    } catch (e) {
      this.previews.delete(id)
      throw e
    }
    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      this.previews.delete(id)
      if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
        void this.request('preview-stop', { id }).catch(() => undefined)
      }
    }
  }

  async startLive(cfg: NativeLiveStart, handlers: NativeLiveHandlers): Promise<NativeLiveHandle> {
    this.liveHandlers = handlers
    let hwnd: string
    try {
      const r = await this.request('live-start', {
        title: cfg.title,
        x: cfg.x,
        y: cfg.y,
        width: cfg.width,
        height: cfg.height,
        captureWidth: cfg.captureWidth,
        captureHeight: cfg.captureHeight,
        fps: cfg.fps,
        delayMs: cfg.delayMs ?? 1000,
        ...(cfg.hwnd ? { hwnd: cfg.hwnd } : {}),
        ...(cfg.hmonitor ? { hmonitor: cfg.hmonitor } : {}),
        ...(cfg.crop ? { crop: cfg.crop } : {}),
        ...(cfg.webcam !== undefined ? { webcam: cfg.webcam } : {}),
        style: cfg.style
      })
      hwnd = r.hwnd ?? ''
    } catch (e) {
      this.liveHandlers = null
      throw e
    }
    let stopped = false
    return {
      hwnd,
      sendPose: (pose: NativePoseUpdate) => {
        if (stopped) return
        try {
          this.sendRaw({ op: 'live-pose', pose })
        } catch {
          // helper already exited; onFailed handles cleanup
        }
      },
      stop: async () => {
        if (stopped) return
        stopped = true
        this.liveHandlers = null
        if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
          await this.request('live-stop', {}, 2000).catch(() => undefined)
        }
      }
    }
  }

  async startMicMeter(onLevel: (level: number) => void): Promise<() => void> {
    this.micListener = onLevel
    try {
      await this.request('mic-meter-start', {}, 2500)
    } catch (e) {
      if (this.micListener === onLevel) this.micListener = null
      throw e
    }
    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      if (this.micListener === onLevel) this.micListener = null
      if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
        void this.request('mic-meter-stop', {}, 1500).catch(() => undefined)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    const proc = this.proc
    this.proc = null
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.fail(new Error('native helper disposed'))
    }
    this.pending.clear()
    this.previews.clear()
    this.liveHandlers = null
    this.micListener = null
    if (proc && !proc.killed && proc.exitCode === null) {
      try {
        proc.stdin?.write('{"op":"shutdown"}\n')
        proc.stdin?.end()
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!proc.killed && proc.exitCode === null) proc.kill()
      }, 300).unref()
    }
  }
}

let singleton: NativeHelperClient | null = null
let searched = false

/** Create a dedicated helper process (used by Live so exiting returns 100% of its D3D11/DXGI commit to Windows). */
export function createNativeHelper(): NativeHelperClient | null {
  const bin = findNativeHelper()
  return bin ? new NativeHelperClient(bin) : null
}

/** Lazily resolved singleton client for `zoomies-native.exe`, or `null` when absent/disabled. */
export function nativeHelper(): NativeHelperClient | null {
  if (!searched) {
    searched = true
    const bin = findNativeHelper()
    if (bin) singleton = new NativeHelperClient(bin)
  }
  return singleton
}

export function disposeNativeHelper(): void {
  singleton?.dispose()
  singleton = null
  searched = false
}
