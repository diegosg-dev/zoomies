import type { Rect } from '../recording/types'

/**
 * FFmpeg command lines that record the screen WITHOUT the mouse pointer, which
 * Zoomies draws itself. Electron's own capture cannot leave the pointer out: it
 * accepts `cursor: 'never'` and ignores it (checked on Electron 45).
 */

export interface ScreenTarget {
  platform: 'win32' | 'linux'
  fps: number
  /** the captured area in physical pixels of the whole desktop */
  area: Rect
  /** only a part of a monitor is captured: all of the monitor, in the same pixels */
  within?: Rect
  /** Windows: handle of the monitor to capture */
  hmonitor?: string
  /** Windows: handle of the window to capture (instead of a monitor) */
  hwnd?: string
  /** Windows: the machine has one monitor, so "the first one" is unambiguous */
  singleMonitor?: boolean
  /** Linux: X display, e.g. ":0" */
  display?: string
}

export interface CaptureMethod {
  name: string
  input: string[]
  /** filters that turn the input into plain frames; starts at the capture source */
  filter: string
}

/** Ways to capture this target, best first. The recorder uses the first one that delivers a picture. */
export function captureMethods(t: ScreenTarget): CaptureMethod[] {
  const { x, y, w, h } = t.area
  if (t.platform === 'linux') {
    return [
      {
        name: 'x11grab',
        input: ['-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(t.fps), '-video_size', `${w}x${h}`,
          '-i', `${t.display ?? ':0'}+${x},${y}`],
        filter: '[0:v]null'
      }
    ]
  }
  // these always deliver the whole monitor
  const { within } = t
  const download = `hwdownload,format=bgra${within ? `,crop=${w}:${h}:${x - within.x}:${y - within.y}` : ''}`
  const methods: CaptureMethod[] = []
  const target = t.hwnd ? `hwnd=${t.hwnd}` : t.hmonitor ? `hmonitor=${t.hmonitor}` : null
  if (target) {
    // Windows skips a picture that comes sooner than this allows. On a 75 Hz screen a limit
    // of 60 lost a quarter of every movement, so there is room for faster screens; on very
    // large ones that would be more than encoders and players can take
    const rate = (within ?? t.area).w * (within ?? t.area).h <= 2560 * 1600 ? t.fps * 2 : t.fps
    // a window that is resized while recording is scaled to fit its first size
    const fit = t.hwnd ? `:width=${w}:height=${h}:resize_mode=scale_aspect` : ''
    // Windows hands over a picture only when something changes. They are taken as they
    // come: evening them out (`fps`) holds each one back until the next change, so with
    // a still screen the start seemed seconds late and the last change was lost
    methods.push({
      name: 'gfxcapture',
      input: [],
      filter: `gfxcapture=${target}:capture_cursor=0:max_framerate=${rate}${fit},${download}`
    })
  }
  // the older ways capture a monitor area; for a window they would also record
  // whatever covers it, so a window has no fallback
  if (!t.hwnd) {
    if (t.singleMonitor) {
      methods.push({ name: 'ddagrab', input: [], filter: `ddagrab=draw_mouse=0:framerate=${t.fps},${download},fps=${t.fps}` })
    }
    methods.push({
      name: 'gdigrab',
      input: ['-f', 'gdigrab', '-draw_mouse', '0', '-framerate', String(t.fps), '-offset_x', String(x), '-offset_y', String(y),
        '-video_size', `${w}x${h}`, '-i', 'desktop'],
      filter: '[0:v]null'
    })
  }
  return methods
}

/** Live pictures have at most this many pixels: more would come late, and too seldom. */
const LIVE_PIXELS = 1280 * 720

export interface LivePictureLimits {
  maxPixels?: number
  maxFps?: number
}

/**
 * Pictures of the running screen for Zoomies' own windows, as plain NV12 on
 * the standard output, shrunk while they are still on the graphics chip. With
 * the pointer, unlike the recording. Null where this way does not exist.
 */
export function livePictureArgs(t: ScreenTarget, limits?: LivePictureLimits): { width: number; height: number; args: string[] } | null {
  const target = t.hwnd ? `hwnd=${t.hwnd}` : t.hmonitor ? `hmonitor=${t.hmonitor}` : null
  if (t.platform !== 'win32' || !target) return null
  const { w, h } = t.area
  const maxPixels = limits?.maxPixels ?? LIVE_PIXELS
  const maxRate = limits?.maxFps ?? t.fps * 2
  const shrink = Math.min(1, Math.sqrt(maxPixels / (w * h)))
  const even = (v: number): number => Math.max(2, Math.floor((v * shrink) / 2) * 2)
  const width = even(w)
  const height = even(h)
  // of a part, the whole monitor is shrunk as much, and the part cut out of that
  const { within } = t
  const all = within ? { width: even((within.w * width) / w / shrink), height: even((within.h * height) / h / shrink) } : { width, height }
  const at = (from: number, size: number, room: number): number => Math.min(room, Math.max(0, Math.floor((from * size) / 2) * 2))
  const cut = within ? `crop=${width}:${height}:${at((t.area.x - within.x) / within.w, all.width, all.width - width)}:${at((t.area.y - within.y) / within.h, all.height, all.height - height)},` : ''
  return {
    width,
    height,
    args: [
      '-hide_banner', '-nostats', '-loglevel', 'error', '-filter_complex_threads', '1', '-filter_complex',
      // the limit is twice what is wanted, for the same reason as in captureMethods; equal pictures
      // are left out, or showing one on the filmed screen would cause the next, without end.
      // NV12 comes last: mpdecimate does not know it, and what follows it would be yuv420p
      `gfxcapture=${target}:capture_cursor=1:max_framerate=${maxRate}:width=${all.width}:height=${all.height}:resize_mode=scale_aspect,` +
        `hwdownload,format=bgra,${cut}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,mpdecimate=hi=0:lo=0:frac=0,format=nv12[v]`,
      // one thread: with more, FFmpeg keeps each picture back until the next one comes, so a
      // window that stands still was never shown, and others were always one change behind
      '-map', '[v]', '-fps_mode', 'passthrough', '-threads', '1', '-f', 'rawvideo', '-flush_packets', '1', 'pipe:1'
    ]
  }
}

/**
 * H.264 encoders to try for live capture, fastest first, tuned for near-lossless
 * quality. None may hold pictures back: on a still screen the next one can be far
 * away, and pictures still inside the encoder when the recording stops can be lost.
 */
export const CAPTURE_ENCODERS: ReadonlyArray<{ name: string; args: string[] }> = [
  { name: 'h264_nvenc', args: ['-preset', 'p3', '-rc', 'vbr', '-cq', '18', '-b:v', '0', '-delay', '0', '-forced-idr', '1'] },
  { name: 'h264_qsv', args: ['-preset', 'veryfast', '-global_quality', '19', '-async_depth', '1', '-forced_idr', '1'] },
  { name: 'h264_amf', args: ['-quality', 'speed', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-async_depth', '1', '-forced_idr', '1'] },
  { name: 'libx264', args: ['-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '16', '-forced-idr', '1'] }
]

/**
 * While nothing changes, a picture is still written this often, as long as the
 * capture delivers any: `gfxcapture` waits until something changes.
 */
export const REPEAT_SEC = 0.25

/** Printed by FFmpeg when the first frame has arrived. */
export const FIRST_FRAME = /\[Parsed_showinfo.*\bn:\s*0\b/

/**
 * Wall clock (ms) of the first frame, if the input states it: the grabbing
 * devices stamp frames with the time of day. FFmpeg's own messages can come
 * seconds late on a busy computer, which would shift every zoom by as much.
 * Null for captures that count from zero, which announce frames right away.
 */
export function statedStartMs(log: string): number | null {
  const m = /Duration: N\/A, start: (\d{9,}\.\d+)/.exec(log)
  return m ? Number(m[1]) * 1000 : null
}

export function screenRecordArgs(
  method: CaptureMethod,
  encoder: { name: string; args: string[] },
  fps: number,
  outPath: string
): string[] {
  return [
    '-y', '-hide_banner', '-nostats', '-loglevel', 'info',
    ...method.input,
    '-filter_complex',
    // even size for H.264, HD colors, and one frame on the side to announce the start;
    // pictures equal to the one before are left out: a screen stands still most of
    // the time, and what is not written need not be encoded, decoded or exported
    `${method.filter},scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709:out_range=tv,format=yuv420p,mpdecimate=hi=0:lo=0:frac=0:max=${Math.max(1, Math.floor(fps * REPEAT_SEC) - 1)},split[v][first];` +
      '[first]trim=end_frame=1,showinfo[n]',
    '-map', '[v]', '-c:v', encoder.name, ...encoder.args,
    // no reordering of pictures (B-frames): encoders on graphics chips work out the
    // times for that from a steady rate, and with gaps they put pictures up to half a second late
    '-bf', '0', '-fps_mode:v:0', 'vfr',
    // complete pictures by time, not by count, because the count varies now
    '-g', String(fps * 2), '-force_key_frames:v:0', 'expr:gte(t,n_forced*2)',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    // NUT stays readable when the program or the computer stops midway, and puts every
    // picture on disk at once; Matroska keeps the newest ones back until more arrive
    '-f', 'nut', '-flush_packets', '1', outPath,
    '-map', '[n]', '-f', 'null', '-'
  ]
}
