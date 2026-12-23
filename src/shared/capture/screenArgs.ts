import type { Rect } from '../recording/types'

/**
 * FFmpeg command lines that record the screen WITHOUT the mouse pointer, which
 * PunchIn draws itself. Electron's own capture cannot leave the pointer out: it
 * accepts `cursor: 'never'` and ignores it (checked on Electron 45).
 */

export interface ScreenTarget {
  platform: 'win32' | 'linux'
  fps: number
  /** the captured area in physical pixels of the whole desktop */
  area: Rect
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
  const download = `hwdownload,format=bgra,fps=${t.fps}`
  const methods: CaptureMethod[] = []
  const target = t.hwnd ? `hwnd=${t.hwnd}` : t.hmonitor ? `hmonitor=${t.hmonitor}` : null
  if (target) {
    // a window that is resized while recording is scaled to fit its first size
    const fit = t.hwnd ? `:width=${w}:height=${h}:resize_mode=scale_aspect` : ''
    methods.push({
      name: 'gfxcapture',
      input: [],
      filter: `gfxcapture=${target}:capture_cursor=0:max_framerate=${t.fps}${fit},${download}`
    })
  }
  // the older ways capture a monitor area; for a window they would also record
  // whatever covers it, so a window has no fallback
  if (!t.hwnd) {
    if (t.singleMonitor) {
      methods.push({ name: 'ddagrab', input: [], filter: `ddagrab=draw_mouse=0:framerate=${t.fps},${download}` })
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

/** H.264 encoders to try for live capture, fastest first, tuned for near-lossless quality. */
export const CAPTURE_ENCODERS: ReadonlyArray<{ name: string; args: string[] }> = [
  { name: 'h264_nvenc', args: ['-preset', 'p3', '-rc', 'vbr', '-cq', '18', '-b:v', '0', '-forced-idr', '1'] },
  { name: 'h264_qsv', args: ['-preset', 'veryfast', '-global_quality', '19', '-forced_idr', '1'] },
  { name: 'h264_amf', args: ['-quality', 'speed', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-forced_idr', '1'] },
  { name: 'libx264', args: ['-preset', 'ultrafast', '-crf', '16', '-forced-idr', '1'] }
]

/** While nothing changes on the screen, a picture is still written this often. */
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
    '-map', '[v]', '-c:v', encoder.name, ...encoder.args, '-fps_mode:v:0', 'vfr',
    // complete pictures by time, not by count, because the count varies now
    '-g', String(fps * 2), '-force_key_frames:v:0', 'expr:gte(t,n_forced*2)',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    // Matroska stays readable when the program or the computer stops midway
    '-f', 'matroska', '-flush_packets', '1', '-cluster_time_limit', '1000', outPath,
    '-map', '[n]', '-f', 'null', '-'
  ]
}
