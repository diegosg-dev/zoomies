import { desktopCapturer, screen, type DesktopCapturerSource, type Display } from 'electron'
import { rm } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import type { CaptureBackend, CaptureSettings, CaptureSource, Recorder } from '../../shared/capture/capture'
import { CAMERA_SCREEN, partOf } from '../../shared/capture/source'
import { partsOf } from '../../shared/planner/frames'
import type { LiveInput } from '../../shared/planner/liveCamera'
import type { ScreenTarget } from '../../shared/capture/screenArgs'
import { CAPTURE_FILES, finalizeCapture, writeCaptureInfo, type CaptureInfo } from '../../shared/recorder/finalize'
import { RECORDING_FILES, writeRecordingMeta } from '../../shared/recording/io'
import { defaultProjectFile, type Rect } from '../../shared/recording/types'
import type { EngineClient } from '../engineClient'
import { startInputRecording, type WindowFinder } from './inputRecorder'
import type { WindowPlace } from '../../shared/recorder/windowLog'
import { startScreenRecording, type ScreenRecording } from './screenRecorder'
import { windowsApi } from './windowsApi'
import { nativeHelper, type NativeThumbTarget } from '../nativeHelper'

const CAPTURE_FPS = totalmem() <= 4.5 * 1024 ** 3 || cpus().length <= 2 ? 30 : 60
const isWindows = process.platform === 'win32'

/** A display's place on the desktop in physical pixels, which is what capture and input use. */
function physicalArea(d: Display): Rect {
  const b = isWindows
    ? screen.dipToScreenRect(null, d.bounds)
    : {
        x: d.bounds.x * d.scaleFactor,
        y: d.bounds.y * d.scaleFactor,
        width: d.bounds.width * d.scaleFactor,
        height: d.bounds.height * d.scaleFactor
      }
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
}

const evenArea = (a: Rect): Rect => ({ ...a, w: a.w - (a.w % 2), h: a.h - (a.h % 2) })
const hwndOf = (id: string): string => id.split(':')[1] ?? ''

export interface BackendDeps {
  ffmpeg: string
  engine: EngineClient
  /** true while the user is operating Zoomies itself */
  busyWithApp: () => boolean
  /** names of Zoomies' own windows, which are no use as a source */
  isOwnWindow: (name: string) => boolean
  /** what the user does in the filmed area while it is recorded */
  onInput?: (e: LiveInput) => void
  /** the capture stopped by itself */
  onEnded: () => void
}

/** Records the real screen, on Windows and (for development) on Linux with X11. */
export function createCaptureBackend(deps: BackendDeps): CaptureBackend {
  const displaySource = (d: Display, displays: Display[]): CaptureSource => ({
    id: `screen:${d.id}`,
    kind: 'screen',
    name: displays.length === 1 ? 'Entire screen' : d.id === screen.getPrimaryDisplay().id ? 'Main screen' : `Screen ${displays.indexOf(d) + 1}`,
    rect: physicalArea(d)
  })
  /** Asked of Windows directly: Electron looks at every window first, which took seconds on a busy computer. */
  const names = async (): Promise<CaptureSource[]> => {
    const displays = screen.getAllDisplays()
    const { windows, windowArea } = await windowsApi()
    return [
      ...displays.map((d) => displaySource(d, displays)),
      ...windows().flatMap(({ hwnd, title }): CaptureSource[] => {
        const rect = deps.isOwnWindow(title) ? null : windowArea(hwnd)
        return rect ? [{ id: `window:${hwnd}:0`, kind: 'window', name: title, rect }] : []
      })
    ]
  }
  return {
    async listSources(pictures = true) {
      if (!pictures && isWindows) return names()
      if (pictures && isWindows) {
        const helper = nativeHelper()
        if (helper) {
          try {
            const displays = screen.getAllDisplays()
            const winApi = await windowsApi()
            const base: Array<{ source: CaptureSource; target: NativeThumbTarget }> = []
            for (const d of displays) {
              const src = displaySource(d, displays)
              const r = src.rect!
              base.push({
                source: src,
                target: {
                  id: src.id,
                  kind: 'monitor',
                  hmonitor: winApi.monitorAt(r.x + Math.floor(r.w / 2), r.y + Math.floor(r.h / 2)),
                  rect: r
                }
              })
            }
            for (const { hwnd, title } of winApi.windows()) {
              const area = deps.isOwnWindow(title) ? null : winApi.windowArea(hwnd)
              if (!area) continue
              const id = `window:${hwnd}:0`
              base.push({
                source: { id, kind: 'window', name: title, rect: area },
                target: { id, kind: 'window', hwnd, icon: true }
              })
            }
            const thumbs = await helper.listThumbnails({
              width: 320,
              height: 200,
              quality: 75,
              items: base.map((b) => b.target)
            })
            const byId = new Map(thumbs.map((t) => [t.id, t]))
            return base.map(({ source }) => {
              const hit = byId.get(source.id)
              return {
                ...source,
                ...(hit?.jpegBase64 ? { thumbnail: `data:image/jpeg;base64,${hit.jpegBase64}` } : {}),
                ...(hit?.iconBase64 ? { icon: `data:image/png;base64,${hit.iconBase64}` } : {})
              }
            })
          } catch (e) {
            console.warn('native thumbnails unavailable, falling back to desktopCapturer:', e)
          }
        }
      }
      const displays = screen.getAllDisplays()
      const [found, winApi] = await Promise.all([
        desktopCapturer.getSources({
          types: isWindows ? ['screen', 'window'] : ['screen'],
          thumbnailSize: { width: 320, height: 200 },
          fetchWindowIcons: isWindows
        }),
        isWindows ? windowsApi() : Promise.resolve(null)
      ])
      const out: CaptureSource[] = []
      const thumbOf = (s: DesktopCapturerSource): string | undefined =>
        s.thumbnail.isEmpty() ? undefined : `data:image/jpeg;base64,${s.thumbnail.toJPEG(75).toString('base64')}`
      for (const [i, s] of found.entries()) {
        if (s.id.startsWith('screen:')) {
          const d = displays.find((x) => String(x.id) === s.display_id) ?? displays[i] ?? displays[0]!
          out.push({ ...displaySource(d, displays), thumbnail: thumbOf(s) })
        } else if (!deps.isOwnWindow(s.name)) {
          const area = winApi!.windowArea(hwndOf(s.id))
          if (!area) continue
          const icon = s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: 32 }).toDataURL() : undefined
          out.push({ id: s.id, kind: 'window', name: s.name, rect: area, thumbnail: thumbOf(s), icon })
        }
      }
      return out
    },
    createRecorder: () => createRecorder(deps)
  }
}

/** Electron's own entry for a source. Null when it is gone. */
export async function capturable(id: string, thumbnailSize = { width: 0, height: 0 }): Promise<DesktopCapturerSource | null> {
  const isScreen = id.startsWith('screen:')
  const found = await desktopCapturer.getSources({
    types: [isScreen ? 'screen' : 'window'],
    thumbnailSize
  })
  const displays = screen.getAllDisplays()
  return found.find((s, i) =>
    isScreen ? `screen:${(displays.find((d) => String(d.id) === s.display_id) ?? displays[i])?.id}` === id : s.id === id
  ) ?? null
}

/** The picture of one source, for the start screen. Null when it is gone. */
export async function sourcePicture(id: string): Promise<Buffer | null> {
  if (isWindows) {
    const helper = nativeHelper()
    if (helper) {
      try {
        const winApi = await windowsApi()
        let target: NativeThumbTarget | null = null
        if (id.startsWith('screen:')) {
          const d = screen.getAllDisplays().find((x) => `screen:${x.id}` === id)
          if (d) {
            const r = physicalArea(d)
            target = { id, kind: 'monitor', hmonitor: winApi.monitorAt(r.x + Math.floor(r.w / 2), r.y + Math.floor(r.h / 2)), rect: r }
          }
        } else {
          const hwnd = hwndOf(id)
          if (hwnd && winApi.windowArea(hwnd)) target = { id, kind: 'window', hwnd }
        }
        if (target) {
          const [hit] = await helper.listThumbnails({ width: 1280, height: 1280, quality: 82, items: [target] })
          if (hit?.jpegBase64) return Buffer.from(hit.jpegBase64, 'base64')
        }
      } catch (e) {
        console.warn('native sourcePicture fallback:', e)
      }
    }
  }
  const one = await capturable(id, { width: 1280, height: 1280 })
  return one && !one.thumbnail.isEmpty() ? one.thumbnail.toJPEG(82) : null
}

/** The display a source is on; its countdown and recorder bar appear there. */
export function displayOf(source: CaptureSource): Display {
  const exact = screen.getAllDisplays().find((d) => `screen:${d.id}` === source.id)
  if (exact) return exact
  const r = source.rect
  if (!r || !isWindows) return screen.getPrimaryDisplay()
  return screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) }))
}

/** Where the picture of a source is on the desktop right now, in Electron's units. Null when it cannot be seen. */
export async function placeOf(source: CaptureSource): Promise<() => Electron.Rectangle | null> {
  if (source.kind === 'camera') return () => null
  if (source.kind === 'screen') {
    return () => {
      const b = screen.getAllDisplays().find((d) => `screen:${d.id}` === source.id)?.bounds
      const { part } = source
      if (!b || !part) return b ?? null
      return { x: Math.round(b.x + part.x * b.width), y: Math.round(b.y + part.y * b.height), width: Math.round(part.w * b.width), height: Math.round(part.h * b.height) }
    }
  }
  const { windowArea } = await windowsApi()
  return () => {
    const a = windowArea(hwndOf(source.id))
    return a && screen.screenToDipRect(null, { x: a.x, y: a.y, width: a.w, height: a.h })
  }
}

function createRecorder(deps: BackendDeps): Recorder {
  let dir = ''
  let info: CaptureInfo | null = null
  /** the notes go into one file, so they are written one after another */
  let writing: Promise<void> = Promise.resolve()
  let video: ScreenRecording | null = null
  let stopInput: (() => Promise<void>) | null = null
  let watcher: NodeJS.Timeout | null = null

  const release = async (): Promise<void> => {
    if (watcher) clearInterval(watcher)
    // stop everything even if one part fails: a microphone must never stay on
    const results = await Promise.allSettled([video?.stop(), deps.engine.stopTracks(), stopInput?.()])
    video = null
    stopInput = null
    for (const r of results) if (r.status === 'rejected') console.error('stopping the capture:', r.reason)
  }

  return {
    async start(s: CaptureSettings) {
      dir = s.outDir
      const { ffmpeg } = deps // fails here, before anything is on disk, if it is missing
      const cameraOnly = s.source.kind === 'camera'
      if (cameraOnly && !s.webcam) throw new Error('Switch the camera on first.')
      const { target, scaleFactor } = cameraOnly ? { target: null, scaleFactor: 1 } : await resolveTarget(s.source)
      const createdAt = new Date().toISOString()
      const size = target ? { width: target.area.w, height: target.area.h } : CAMERA_SCREEN
      await writeRecordingMeta(dir, {
        manifest: {
          version: 1, app: 'zoomies', createdAt, durationSec: 0, status: 'recording',
          screen: { ...size, scaleFactor },
          files: { video: RECORDING_FILES.video, micAudio: null, systemAudio: null, webcam: null, events: RECORDING_FILES.events }
        },
        events: { version: 1, clock: 'seconds-since-record-start', events: [] },
        project: defaultProjectFile()
      })
      try {
        const tracksOf = () => deps.engine.startTracks(dir, {
          mic: s.mic ? (s.micId ?? 'default') : null,
          webcam: s.webcam ? (s.webcamId ?? 'default') : null,
          systemAudio: s.systemAudio
        })
        if (!target) {
          const tracks = await tracksOf()
          if (!tracks.webcam) throw new Error('The camera could not be started.')
          // its first picture is where the recording begins
          info = { version: 1, createdAt, startedAtMs: tracks.webcam.startedAtMs, scaleFactor, fps: 30, cameraOnly: true, ...tracks }
          await writeCaptureInfo(dir, info)
          return
        }
        let area = target.area
        stopInput = await startInputRecording(
          join(dir, CAPTURE_FILES.events),
          () => ({ area, video: size }),
          deps.busyWithApp,
          (e) => {
            if (e.type === 'typing') deps.onInput?.({ type: 'active' })
            else if (e.type === 'scroll') deps.onInput?.({ type: 'scroll' })
            else if (e.type === 'window') deps.onInput?.({ type: 'window', areas: partsOf([e.bounds, ...(e.control ? [e.control] : [])], size) })
            else if (e.type === 'move' || e.type === 'click') deps.onInput?.({ type: e.type, x: e.x / size.width, y: e.y / size.height })
          },
          isWindows ? await windowFinder(target.hwnd) : null
        )
        if (target.hwnd) {
          // a window can be moved while it is being recorded
          const { windowArea } = await windowsApi()
          watcher = setInterval(() => (area = windowArea(target.hwnd!) ?? area), 100)
        }
        // devices first: if the microphone is missing the user should hear about
        // it now, not after ten minutes of talking
        const tracks = await tracksOf()
        video = await startScreenRecording(ffmpeg, target, join(dir, CAPTURE_FILES.video), deps.onEnded)
        info = { version: 1, createdAt, startedAtMs: video.startedAtMs, scaleFactor, fps: target.fps, ...tracks }
        await writeCaptureInfo(dir, info)
      } catch (e) {
        await release()
        // the user is told that it did not start, so there is nothing to recover
        await rm(dir, { recursive: true, force: true })
        throw e
      }
    },
    async mark(marks) {
      if (!info) return
      const now = (info = { ...info, ...marks })
      const written = writing.then(() => writeCaptureInfo(dir, now))
      writing = written.catch(() => undefined)
      await written
    },
    async discard() {
      await release()
      await writing
      await rm(dir, { recursive: true, force: true })
    },
    async stop(endAtMs) {
      if (!info) throw new Error('recorder was not started')
      const done = { ...info, endAtMs: endAtMs ?? Date.now() }
      await release()
      await writing
      await writeCaptureInfo(dir, done)
      return finalizeCapture(dir, deps.ffmpeg)
    }
  }
}

/** Of a filmed window only itself is in the picture, not the dialogs and menus over it. */
export async function windowFinder(only: ScreenTarget['hwnd']): Promise<WindowFinder> {
  const { windowAt, windowInFront } = await windowsApi()
  const seen = (w: WindowPlace | null): WindowPlace | null => (!w || (only !== undefined && w.hwnd !== String(only)) ? null : w)
  return { windowAt: (x, y) => seen(windowAt(x, y)), windowInFront: () => seen(windowInFront()) }
}

/** What a source is on this computer right now; throws when it cannot be filmed. */
export async function resolveTarget(source: Pick<CaptureSource, 'id' | 'kind' | 'part'>): Promise<{ target: ScreenTarget; scaleFactor: number }> {
  if (source.kind === 'camera') throw new Error('There is no screen to show.')
  const displays = screen.getAllDisplays()
  if (source.kind === 'window') {
    const api = await windowsApi()
    const hwnd = hwndOf(source.id)
    const area = api.windowArea(hwnd)
    if (!area) throw new Error('That window is closed or minimized. Open it and try again.')
    const near = screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: area.x, y: area.y }))
    return {
      target: { platform: 'win32', fps: CAPTURE_FPS, area: evenArea(area), hwnd },
      scaleFactor: near.scaleFactor
    }
  }
  const d = displays.find((x) => `screen:${x.id}` === source.id)
  if (!d) throw new Error('That screen is no longer connected.')
  const whole = evenArea(physicalArea(d))
  const area = source.part ? partOf(whole, source.part) : whole
  const part = source.part ? { within: whole } : {}
  if (!isWindows) {
    return {
      target: { platform: 'linux', fps: 30, area, ...part, display: process.env.DISPLAY },
      scaleFactor: d.scaleFactor
    }
  }
  const hmonitor = (await windowsApi()).monitorAt(whole.x + whole.w / 2, whole.y + whole.h / 2)
  return {
    target: { platform: 'win32', fps: CAPTURE_FPS, area, ...part, hmonitor, singleMonitor: displays.length === 1 },
    scaleFactor: d.scaleFactor
  }
}
