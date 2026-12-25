import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { FlvParser, StreamClock, type FlvPacket } from '../../shared/stream/flv'
import type { ScreenSize } from '../../shared/recording/types'
import { firstInLine } from '../effort'

/** Seconds on the one clock shared by pictures and mouse. */
export const clockNow = (): number => Date.now() / 1000

/** Time from a change on screen to its compressed frame reaching us. */
const GRAB_LATENCY_SEC = 0.01
const FIRST_FRAME_TIMEOUT_MS = 6000

export type CaptureTarget = { hwnd: string } | { hmonitor: string }

export interface ScreenVideoOptions {
  ffmpeg: string
  target: CaptureTarget
  /** picture size; must be even */
  size: ScreenSize
  fps: number
  /** the video is shown and thrown away, so its size does not matter */
  passing?: boolean
  /** every packet, with the clock time each frame was on screen */
  onPacket: (packet: FlvPacket, clockSec: number) => void
  /** the untouched stream, e.g. for writing to disk */
  onBytes?: (chunk: Buffer) => void
  /** capture ended on its own (window closed, display unplugged, ...) */
  onEnded?: (reason: string) => void
}

export interface ScreenVideo {
  encoder: string
  /** clock time of the first frame; becomes more exact over the first second */
  readonly firstFrameAt: number
  stop(): Promise<void>
}

/**
 * Color conversion happens on the CPU on purpose: doing it inside Quick Sync is
 * cheaper but holds a frame back until the next change, so a screen that goes
 * still would show a stale picture (measured: up to 1.4 s late, versus 10 ms).
 */
const FILTER = 'hwdownload,format=bgra,scale=out_color_matrix=bt709:out_range=tv,format=nv12'
/** Hardware first; the software encoder at the end works everywhere. */
const ENCODERS: { name: string; args: string[] }[] = [
  { name: 'h264_qsv', args: ['-preset', 'veryfast', '-global_quality', '20', '-async_depth', '1'] },
  { name: 'h264_nvenc', args: ['-preset', 'p4', '-tune', 'll', '-rc', 'vbr', '-cq', '20', '-b:v', '0'] },
  { name: 'h264_amf', args: ['-usage', 'lowlatency', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22'] },
  { name: 'libx264', args: ['-preset', 'superfast', '-tune', 'zerolatency', '-crf', '19'] }
]

/**
 * For passing video. Takes 60 MB less than Quick Sync for about 1% more of the
 * processor, makes files four times the size, and leaves the hardware to OBS.
 */
const lightEncoder = (pixels: number): (typeof ENCODERS)[number] => ({
  name: 'libx264 (light)',
  // Single encoder thread is plenty for <=720p ultrafast and halves libx264 frame-buffer RAM
  args: [
    '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '18',
    '-threads', pixels <= 1280 * 720 ? '1' : '2',
    '-x264-params', 'rc-lookahead=0:sync-lookahead=0:ref=1:bframes=0'
  ]
})
/** Above this many pixels the processor would have to work too hard. */
const LIGHT_MAX_PIXELS = 1920 * 1200

export const ENCODER_NAMES = ENCODERS.map((e) => e.name)

const captureArgs = (o: ScreenVideoOptions, enc: (typeof ENCODERS)[number]): string[] => {
  const target = 'hwnd' in o.target ? `hwnd=${o.target.hwnd}` : `hmonitor=${o.target.hmonitor}`
  const grab =
    // twice what is wanted: Windows skips a picture that comes sooner than this allows
    `gfxcapture=${target}:capture_cursor=0:max_framerate=${o.fps * 2}` +
    `:width=${o.size.width}:height=${o.size.height}:resize_mode=scale_aspect`
  return [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-filter_complex_threads', '1',
    // as a filter source: a lavfi input would pass every frame through a decoder with threads of its own
    '-filter_complex', `${grab},${FILTER}[v]`, '-map', '[v]',
    '-fps_mode', 'passthrough', // frames only when something changed, each with its true time
    '-c:v', enc.name.split(' ')[0]!, ...enc.args,
    '-bf', '0', '-g', String(o.fps * 2),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-f', 'flv', '-flvflags', 'no_duration_filesize', '-flush_packets', '1', 'pipe:1'
  ]
}

const tryEncoder = (o: ScreenVideoOptions, enc: (typeof ENCODERS)[number]): Promise<ScreenVideo> =>
  new Promise((resolve, reject) => {
    const proc: ChildProcessByStdio<Writable, Readable, Readable> = spawn(o.ffmpeg, captureArgs(o, enc), {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    firstInLine(proc.pid)
    const parser = new FlvParser()
    const clock = new StreamClock(GRAB_LATENCY_SEC)
    let started = false
    let firstPts = 0
    let stopping = false
    let err = ''
    const closed = new Promise<void>((done) => proc.once('close', () => done()))
    const stop = async (): Promise<void> => {
      stopping = true
      if (proc.exitCode === null) proc.stdin.write('q')
      const kill = setTimeout(() => proc.kill(), 3000)
      await closed
      clearTimeout(kill)
    }
    const timer = setTimeout(() => {
      stopping = true
      proc.kill()
      reject(new Error('no picture arrived; if this is a window, make sure it is not minimized'))
    }, FIRST_FRAME_TIMEOUT_MS)

    proc.stdin.on('error', () => undefined)
    proc.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-2000)
    })
    proc.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    proc.stdout.on('data', (chunk: Buffer) => {
      const arrival = clockNow()
      o.onBytes?.(chunk)
      for (const p of parser.push(chunk)) {
        const t = p.kind === 'frame' ? clock.observe(p.ptsMs, arrival) : arrival
        o.onPacket(p, t)
        if (p.kind === 'frame' && !started) {
          started = true
          firstPts = p.ptsMs
          clearTimeout(timer)
          resolve({
            encoder: enc.name,
            get firstFrameAt() {
              return clock.toClock(firstPts)
            },
            stop
          })
        }
      }
    })
    proc.once('close', () => {
      clearTimeout(timer)
      if (!started) reject(new Error(err.trim() || `${enc.name} produced no picture`))
      else if (!stopping) o.onEnded?.(err.trim() || 'the captured window or screen went away')
    })
  })

let workingEncoder: string | null = null

/** Start grabbing. Tries each encoder until one delivers a frame, and remembers it. */
export async function startScreenVideo(o: ScreenVideoOptions, only?: string): Promise<ScreenVideo> {
  const wanted = only ?? workingEncoder
  const usual = wanted ? ENCODERS.filter((e) => e.name === wanted) : ENCODERS
  const pixels = o.size.width * o.size.height
  const light = !only && o.passing && pixels <= LIGHT_MAX_PIXELS ? lightEncoder(pixels) : null
  const list = light ? [light, ...usual] : usual
  let last: unknown = null
  for (const enc of list) {
    try {
      const v = await tryEncoder(o, enc)
      if (!only && enc !== light) workingEncoder = enc.name
      return v
    } catch (e) {
      last = e
      if (/no picture arrived/.test(String(e))) break // the source is the problem, not the encoder
      if (/No such filter: 'gfxcapture'|Unknown filter/.test(String(e))) {
        throw new Error('Screen capture needs FFmpeg 8 or newer. Update it with: winget upgrade Gyan.FFmpeg.Essentials')
      }
    }
  }
  workingEncoder = null
  throw new Error(`Could not capture that source: ${last instanceof Error ? last.message : String(last)}`)
}
