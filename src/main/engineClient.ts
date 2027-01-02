import { BrowserWindow, desktopCapturer, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { appendFile, open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { EncoderFormat, EngineMethods, EngineSink, RenderRequest, StartedTracks, StillsRequest, TrackName, TrackRequest } from '../shared/engineApi'
import { cameraPiece } from '../shared/recorder/cameraPieces'
import type { CapturedTrack } from '../shared/recorder/finalize'

const TRACK_FILES: Record<TrackName, string> = {
  mic: 'mic.part.webm',
  systemAudio: 'system.part.webm',
  webcam: 'webcam.part.mkv'
}

export type RenderProgress = (done: number, total: number, picture?: Uint8Array) => void

type Result<M extends keyof EngineMethods> = Awaited<ReturnType<EngineMethods[M]>>

/** Longer than encoders are kept for an export (engine/encoders.ts). */
const IDLE_MS = 40_000
/** Short rest once an export, recording or still job has already released its encoders. */
const SHORT_IDLE_MS = 5_000

const ticksMinusWall = (): number => Number(process.hrtime.bigint()) / 1e6 - (performance.timeOrigin + performance.now())

/** Runs the hidden engine window and writes what it produces to disk. */
export class EngineClient {
  private win: BrowserWindow | null = null
  private ready: Promise<BrowserWindow> | null = null
  private nextId = 1
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
  private trackDir: string | null = null
  private video: FileHandle | null = null
  private onProgress: RenderProgress | null = null
  private idle: NodeJS.Timeout | null = null
  /** loudness of the microphone while it is recorded */
  onLevel: ((value: number) => void) | null = null

  constructor(private readonly load: (win: BrowserWindow) => Promise<void>, private readonly idleMs = IDLE_MS) {
    const mine = (e: IpcMainEvent | IpcMainInvokeEvent): boolean => e.sender === this.win?.webContents
    ipcMain.on('engine:result', (e, id: number, r: { value?: unknown; error?: string }) => {
      if (!mine(e)) return
      const call = this.calls.get(id)
      this.calls.delete(id)
      this.restLater()
      if (r.error !== undefined) call?.reject(new Error(r.error))
      else call?.resolve(r.value)
    })
    ipcMain.on('engine:progress', (e, done: number, total: number, picture?: Uint8Array) => {
      if (mine(e)) this.onProgress?.(done, total, picture)
    })
    ipcMain.on('engine:level', (e, value: number) => {
      if (mine(e)) this.onLevel?.(value)
    })
    ipcMain.handle('engine:write', async (e, sink: EngineSink, data: Uint8Array) => {
      if (!mine(e)) throw new Error('not allowed')
      if ('track' in sink) {
        // the time is in the name, so that it is still known after a crash
        const name = sink.track === 'webcam' && Number.isSafeInteger(sink.from) ? cameraPiece(sink.from!) : TRACK_FILES[sink.track]
        if (this.trackDir && name) await appendFile(join(this.trackDir, name), data)
      } else {
        await this.video?.write(data, 0, data.length, sink.position)
      }
    })
  }

  private window(): Promise<BrowserWindow> {
    if (this.ready) return this.ready
    if (this.idle) clearTimeout(this.idle) // it was meant for the window before
    const ready = (async () => {
      const win = new BrowserWindow({
        width: 16,
        height: 16,
        show: false,
        webPreferences: {
          preload: join(__dirname, '../preload/engine.js'),
          contextIsolation: true,
          nodeIntegration: false,
          // hidden windows are slowed down by default; this one does all the work
          backgroundThrottling: false
        }
      })
      this.win = win
      // system audio: no picker, the whole computer's sound (offered on Windows only)
      win.webContents.session.setDisplayMediaRequestHandler((_req, respond) => {
        desktopCapturer
          .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
          .then((s) => respond(s[0] ? { video: s[0], ...(process.platform === 'win32' ? { audio: 'loopback' as const } : {}) } : {}))
          .catch(() => respond({}))
      })
      const lost = (why: string): void => {
        if (this.win !== win) return
        this.win = null
        this.ready = null
        for (const c of this.calls.values()) c.reject(new Error(why))
        this.calls.clear()
        if (!win.isDestroyed()) win.destroy()
      }
      win.webContents.on('render-process-gone', (_e, d) => lost(`The video engine stopped unexpectedly (${d.reason}).`))
      win.on('closed', () => lost('The video engine was closed.'))
      // a window that goes away while starting must not leave anyone waiting
      const { webContents } = win
      const started = new Promise<void>((res, rej) => {
        const onReady = (e: IpcMainEvent): void => {
          if (e.sender !== webContents) return
          ipcMain.off('engine:ready', onReady)
          res()
        }
        ipcMain.on('engine:ready', onReady)
        win.once('closed', () => {
          ipcMain.off('engine:ready', onReady)
          rej(new Error('The video engine was closed.'))
        })
      })
      started.catch(() => {}) // load() below may fail first
      await this.load(win)
      await started
      this.restLater()
      return win
    })()
    this.ready = ready
    ready.catch(() => {
      if (this.ready === ready) this.ready = null
    })
    return ready
  }

  private async call<M extends keyof EngineMethods>(
    method: M,
    ...arg: Parameters<EngineMethods[M]>
  ): Promise<Result<M>> {
    const win = await this.window()
    const id = this.nextId++
    return new Promise<Result<M>>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject })
      win.webContents.send('engine:call', id, method, arg[0])
    })
  }

  /** Start the window early, so the first recording does not wait for it. */
  warmUp(): void {
    void this.window().catch((e) => console.error('engine:', e))
  }

  /** Close the window once nothing has been asked of it for a while; whoever needs it next opens it again. */
  private restLater(ms = this.idleMs): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.rest(), Math.min(ms, this.idleMs))
    this.idle.unref()
  }

  /** Close the window until it is needed again, unless it is at work. */
  rest(): void {
    if (this.calls.size === 0 && !this.trackDir && !this.video) this.win?.destroy()
  }

  async startTracks(dir: string, req: Omit<TrackRequest, 'ticksMinusWallMs'>): Promise<Partial<Record<TrackName, CapturedTrack>>> {
    if (req.mic === null && req.webcam === null && !req.systemAudio) return {}
    this.trackDir = dir
    const started: StartedTracks = await this.call('startTracks', { ...req, ticksMinusWallMs: ticksMinusWall() })
    return Object.fromEntries(
      Object.entries(started).map(([name, startedAtMs]) => [name, { file: TRACK_FILES[name as TrackName], startedAtMs }])
    )
  }

  async stopTracks(): Promise<void> {
    if (!this.trackDir) return
    try {
      await this.call('stopTracks')
    } finally {
      this.trackDir = null
      this.restLater(SHORT_IDLE_MS)
    }
  }

  /** Render the picture of a video into `path`. */
  async render(path: string, req: RenderRequest, onProgress: RenderProgress): Promise<void> {
    this.video = await open(path, 'w')
    this.onProgress = onProgress
    try {
      await this.call('render', req)
    } finally {
      this.onProgress = null
      await this.video.close()
      this.video = null
      this.restLater(SHORT_IDLE_MS)
    }
  }

  /** An export of this format will probably come soon. */
  async prepare(format: EncoderFormat): Promise<void> {
    await this.call('prepare', format)
  }

  stills(req: StillsRequest): Promise<Uint8Array[]> {
    return this.call('stills', req)
  }

  cancelRender(): Promise<void> {
    return this.win ? this.call('cancelRender') : Promise.resolve()
  }
}
