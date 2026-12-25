import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Zoomies calls FFmpeg as a separate program (never a library). For development
 * and tests on machines whose `ffmpeg` on PATH is too limited, run
 * `node scripts/ensure-ffmpeg.mjs` once (also runs automatically before
 * `npm test`); it places a full build in `.tools/`.
 */

export function isCapableFfmpeg(bin: string): boolean {
  try {
    const run = (args: string[]): string =>
      execFileSync(bin, ['-hide_banner', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const encoders = run(['-encoders'])
    return (
      encoders.includes('libx264') &&
      encoders.includes('pcm_s16le') &&
      /\bmp4\b/.test(run(['-muxers'])) &&
      run(['-devices']).includes('lavfi')
    )
  } catch {
    return false
  }
}

const EXE = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
let resolved: string | null = null

/**
 * The FFmpeg to use: an explicit override, the copy shipped inside the app, the
 * development copy, then whatever is on PATH. Checking a candidate starts it
 * several times, so the answer is remembered.
 */
export function resolveFfmpegPath(projectRoot = process.cwd()): string {
  if (resolved) return resolved
  const { resourcesPath } = process as { resourcesPath?: string }
  const shipped = resourcesPath && resolve(resourcesPath, 'ffmpeg', EXE)
  // Zoomies' own copy was checked when it was packed. Trying it out took a third of a
  // second at every start, longer on a busy computer, and nothing else could happen meanwhile.
  if (!process.env.ZOOMIES_FFMPEG && shipped && existsSync(shipped)) return (resolved = shipped)
  const candidates = [
    process.env.ZOOMIES_FFMPEG,
    shipped,
    resolve(projectRoot, '.tools', process.platform === 'win32' ? `win/ffmpeg/${EXE}` : EXE),
    'ffmpeg'
  ].filter((c): c is string => typeof c === 'string' && c.length > 0 && (c === 'ffmpeg' || existsSync(c)))
  for (const c of candidates) if (isCapableFfmpeg(c)) return (resolved = c)
  throw new Error(
    app()
      ? 'Zoomies could not start its video engine (FFmpeg). Reinstalling Zoomies should fix this.'
      : 'No capable ffmpeg found (need mp4+wav muxers, libx264, pcm_s16le, lavfi). ' +
        'Run `node scripts/ensure-ffmpeg.mjs` or set ZOOMIES_FFMPEG.'
  )
}

/** true inside the packaged app, where a development hint would help nobody */
const app = (): boolean => 'resourcesPath' in process && !('defaultApp' in process)

export interface MediaInfo {
  durationSec: number
  width: number
  height: number
  hasAudio: boolean
  fps: number
}

export function probeMediaInfo(bin: string, file: string): MediaInfo {
  const r = spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8', windowsHide: true })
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
