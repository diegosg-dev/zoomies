import { execFile } from 'node:child_process'
import { copyFile, rename, rm, stat } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { Overlay } from '../shared/recording/types'

const run = promisify(execFile)

const PICTURES = ['png', 'jpg', 'jpeg', 'webp']
const VIDEOS = ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'gif']
export const OVERLAY_TYPES = [...PICTURES, ...VIDEOS]
/** what Chromium opens as it is */
const PLAYABLE = /Video: (h264|vp8|vp9|av1)\b/
const CLEAR_FORMAT = /\b(rgba|bgra|argb|abgr|rgba64[bl]e|gbrap\w*|yuva\w+|ya8|ya16[bl]e|pal8)\b/

export type AdoptedMedia = Pick<Overlay, 'file' | 'kind' | 'width' | 'height' | 'lengthSec' | 'transparent'>

/** What ffmpeg says about a file; it ends with an error, because nothing is to be made of it. */
const about = (ffmpeg: string, args: string[]): Promise<string> =>
  run(ffmpeg, ['-hide_banner', ...args], { windowsHide: true, maxBuffer: 16e6 }).then((r) => r.stdout + r.stderr, (e: { stdout?: string; stderr?: string }) => (e.stdout ?? '') + (e.stderr ?? ''))

/**
 * Keep a copy of a picture or video in the recording's folder, so that moving
 * the original breaks nothing, in a form that Zoomies can draw. `from` is a
 * path the user or a program of theirs chose.
 */
export async function adoptMedia(ffmpeg: string, dir: string, from: string): Promise<AdoptedMedia> {
  const ext = extname(from).slice(1).toLowerCase()
  if (!isAbsolute(from)) throw new Error(`"${from}" has to be a full path.`)
  if (!OVERLAY_TYPES.includes(ext)) throw new Error(`"${from}" is not a picture or video that can go on top. Possible are ${OVERLAY_TYPES.join(', ')}.`)
  if (!(await stat(from).catch(() => null))?.isFile()) throw new Error(`There is no file "${from}".`)
  const text = await about(ffmpeg, ['-i', from])
  const line = /Stream .*Video:.*/.exec(text)?.[0] ?? ''
  const size = /,\s(\d{1,5})x(\d{1,5})/.exec(line)
  if (!size) throw new Error(`"${from}" cannot be read as a picture or video.`)
  const kind = PICTURES.includes(ext) ? 'image' : 'video'

  // VP8 and VP9 keep what can be seen through beside the picture, and only these decoders look there
  const beside = /alpha_mode\s*:\s*1/i.test(text)
  const reader = beside ? ['-c:v', /Video: vp8/.test(line) ? 'libvpx' : 'libvpx-vp9'] : []
  let transparent = false
  if (beside || CLEAR_FORMAT.test(line)) {
    // many pictures could be transparent and are not
    const seen = await about(ffmpeg, ['-loglevel', 'error', ...reader, '-i', from, '-frames:v', '40', '-vf', 'format=yuva444p,alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN:file=-', '-f', 'null', '-'])
    transparent = [...seen.matchAll(/YMIN=(\d+)/g)].some((m) => Number(m[1]) < 250)
  }

  const plain = kind === 'image' || (['mp4', 'webm', 'm4v'].includes(ext) && PLAYABLE.test(line))
  const outExt = plain ? ext.replace('jpeg', 'jpg').replace('m4v', 'mp4') : transparent ? 'webm' : 'mp4'
  const file = `overlay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${outExt}`
  const tmp = join(dir, `${file}.tmp.${outExt}`)
  try {
    if (plain) await copyFile(from, tmp)
    else {
      const code = transparent
        ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-crf', '18', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '5', '-auto-alt-ref', '0']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p']
      await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...reader, '-i', from, '-an', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2:color=black@0', ...code, tmp], { windowsHide: true })
        .catch((e: { stderr?: string }) => { throw new Error(`"${from}" cannot be converted: ${e.stderr?.trim().split('\n').pop() ?? 'unknown reason'}`) })
    }
    await rename(tmp, join(dir, file))
  } finally {
    await rm(tmp, { force: true })
  }
  const made = plain ? text : await about(ffmpeg, ['-i', join(dir, file)])
  const long = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(made)
  const lengthSec = kind === 'video' && long ? Number(long[1]) * 3600 + Number(long[2]) * 60 + Number(long[3]) : 0
  return { file, kind, width: Number(size[1]), height: Number(size[2]), ...(lengthSec > 0 ? { lengthSec } : {}), ...(transparent ? { transparent } : {}) }
}
