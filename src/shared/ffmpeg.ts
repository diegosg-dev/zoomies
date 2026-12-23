import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * PunchIn calls FFmpeg as a separate program (never a library). For development
 * and tests on machines whose `ffmpeg` on PATH is too limited, run
 * `node scripts/ensure-ffmpeg.mjs` once (also runs automatically before
 * `npm test`); it places a full static build at `.tools/ffmpeg`.
 */

export function isCapableFfmpeg(bin: string): boolean {
  try {
    if (!existsSync(bin) && bin.includes('/') === false) {
      // bare name: only check it runs
    }
    const run = (args: string[]): string =>
      execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const muxers = run(['-hide_banner', '-muxers'])
    const encoders = run(['-hide_banner', '-encoders'])
    const devices = run(['-hide_banner', '-devices'])
    return (
      /\bmp4\b/.test(muxers) &&
      /\bwav\b/.test(muxers) &&
      encoders.includes('libx264') &&
      encoders.includes('pcm_s16le') &&
      devices.includes('lavfi')
    )
  } catch {
    return false
  }
}

export function resolveFfmpegPath(projectRoot = resolve(__dirname, '../..')): string {
  const candidates = [process.env.PUNCHIN_FFMPEG, 'ffmpeg', resolve(projectRoot, '.tools/ffmpeg')].filter(
    (c): c is string => typeof c === 'string' && c.length > 0
  )
  for (const c of candidates) {
    if (isCapableFfmpeg(c)) return c
  }
  throw new Error(
    'No capable ffmpeg found (need mp4+wav muxers, libx264, pcm_s16le, lavfi). ' +
      'Run `node scripts/ensure-ffmpeg.mjs` or set PUNCHIN_FFMPEG.'
  )
}

export interface MediaInfo {
  durationSec: number
  width: number
  height: number
  hasAudio: boolean
  fps: number
}

export function probeMediaInfo(bin: string, file: string): MediaInfo {
  const r = spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8' })
  const text = (r.stdout ?? '') + (r.stderr ?? '')
  const dur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  const durationSec = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0
  const vs = /Stream .*Video:.*?(\d{2,5})x(\d{2,5})/.exec(text)
  const fpsM = /(\d+(?:\.\d+)?) fps/.exec(text)
  return {
    durationSec,
    width: vs ? Number(vs[1]) : 0,
    height: vs ? Number(vs[2]) : 0,
    hasAudio: /Stream .*Audio:/.test(text),
    fps: fpsM ? Number(fpsM[1]) : 0
  }
}
