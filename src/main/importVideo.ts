import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { probeMediaInfo } from '../shared/ffmpeg'
import { busyFrom } from '../shared/recorder/busy'
import { RECORDING_FILES, writeRecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { defaultProjectFile, type RecordingManifest, type TimeRange } from '../shared/recording/types'
import { isReadable } from '../shared/screen/layout'
import { readLayout } from '../shared/screen/read'

/**
 * Makes a recording out of a video that was made somewhere else: a phone, a meeting, another recorder. The file itself
 * is only read. There was no mouse to listen to, so nothing is zoomed by itself, but everything else works.
 */

export const IMPORT_TYPES = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv']

/** a video where more than this part of the time moves was filmed with a camera; there, movement says nothing */
const MOSTLY_MOVING = 0.6
const LONGEST_SEC = 6 * 3600
/** what every player and encoder likes; larger than this Zoomies would only be slow */
const LARGEST = 3840

export interface ImportOptions {
  title?: string
  onProgress?(part: number): void
  signal?: AbortSignal
  now?: Date
}

/** Whether the picture of a file can be taken as it is, from what FFmpeg says about it. */
export function takenAsItIs(about: string): boolean {
  const line = /Stream .*Video:.*/.exec(about)?.[0] ?? ''
  const size = /,\s(\d{1,5})x(\d{1,5})/.exec(line)
  const [w, h] = size ? [Number(size[1]), Number(size[2])] : [0, 0]
  const square = !/SAR (\d+):(\d+)/.test(line) || /SAR (\d+):\1\b/.test(line)
  // a phone that was held upright only notes that its picture has to be turned
  const turned = /rotation of -?0*[1-9]/.test(about)
  return /Video: h264\b/.test(line) && /\byuvj?420p\b/.test(line) && square && !turned && w % 2 === 0 && h % 2 === 0 && Math.max(w, h) <= LARGEST
}

/** Run FFmpeg and hear how far it is. */
function run(ffmpeg: string, args: string[], { signal, onTime }: { signal?: AbortSignal; onTime?(sec: number): void } = {}): Promise<string> {
  return new Promise((res, rej) => {
    const proc = spawn(ffmpeg, ['-y', '-hide_banner', ...(onTime ? ['-loglevel', 'error', '-progress', 'pipe:1'] : []), ...args], { windowsHide: true, ...(signal ? { signal } : {}) })
    let said = ''
    proc.stderr.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-20_000)))
    proc.stdout.on('data', (d: Buffer) => {
      const us = [...d.toString().matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1]
      if (us) onTime?.(Number(us) / 1e6)
    })
    proc.on('error', rej)
    proc.on('close', (code) => (code === 0 ? res(said) : rej(new Error(said.trim().split('\n').pop() || `FFmpeg ended with ${code}`))))
  })
}

const total = (all: TimeRange[]): number => all.reduce((n, r) => n + r.end - r.start, 0)

/** Returns the folder of the new recording. `from` is a path that the user or a program of theirs chose. */
export async function importVideo(ffmpeg: string, root: string, from: string, { title, onProgress, signal, now = new Date() }: ImportOptions = {}): Promise<string> {
  const ext = extname(from).slice(1).toLowerCase()
  if (!isAbsolute(from)) throw new Error(`"${from}" has to be a full path.`)
  if (!IMPORT_TYPES.includes(ext)) throw new Error(`"${from}" is not a video that can be opened. Possible are ${IMPORT_TYPES.join(', ')}.`)
  if (!(await stat(from).catch(() => null))?.isFile()) throw new Error(`There is no file "${from}".`)
  const found = probeMediaInfo(ffmpeg, from)
  if (found.width === 0 || found.durationSec <= 0) throw new Error(`"${from}" cannot be read as a video.`)
  if (found.durationSec > LONGEST_SEC) throw new Error(`"${from}" is longer than ${LONGEST_SEC / 3600} hours.`)
  const about = await describeFile(ffmpeg, from)

  await mkdir(root, { recursive: true })
  const dir = join(root, `rec-${now.toISOString().replace(/[:.]/g, '-')}`)
  await mkdir(dir)
  try {
    const video = join(dir, RECORDING_FILES.video)
    const code = takenAsItIs(about)
      ? ['-c:v', 'copy']
      : [
          '-vf', `scale=w='trunc(min(1,${LARGEST}/max(iw*sar,ih))*iw*sar/2)*2':h='trunc(min(1,${LARGEST}/max(iw*sar,ih))*ih/2)*2',setsar=1,format=yuv420p`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-g', '120', '-fps_mode', 'vfr'
        ]
    const changes = join(dir, 'changes.tmp.txt')
    const copying = { ...(signal ? { signal } : {}), onTime: (sec: number) => onProgress?.(Math.min(0.99, sec / found.durationSec)) }
    const outputs = [
      '-i', from, '-map', '0:v:0', ...code, '-an', '-movflags', '+faststart', video,
      // from the first picture on, without gaps, and as long as the picture
      ...(found.hasAudio ? ['-map', '0:a:0', '-vn', '-af', `aresample=48000:async=1000:first_pts=0,apad=whole_dur=${found.durationSec.toFixed(4)},atrim=end=${found.durationSec.toFixed(4)}`, '-c:a', 'pcm_s16le', join(dir, RECORDING_FILES.micAudio)] : [])
    ]
    await run(ffmpeg, outputs, copying).catch((e: Error) => {
      signal?.throwIfAborted()
      throw new Error(`"${from}" cannot be converted: ${e.message}`)
    })
    const made = probeMediaInfo(ffmpeg, video)
    if (made.width === 0 || made.durationSec <= 0) throw new Error(`"${from}" cannot be read as a video.`)
    const { width, height } = made
    const durationSec = Math.round(made.durationSec * 1000) / 1000
    const screen = { width, height }
    await run(ffmpeg, ['-i', video, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', changes], signal ? { signal } : {}).catch(() => '')
    const busy = busyFrom(await readFile(changes, 'utf8').catch(() => ''), width * height).filter((r) => r.start < durationSec)
    await rm(changes, { force: true })
    signal?.throwIfAborted()
    const onScreen = total(busy) < durationSec * MOSTLY_MOVING
    const layout = onScreen ? await readLayout(ffmpeg, video, screen, durationSec, []).catch(() => null) : null
    signal?.throwIfAborted()
    const manifest: RecordingManifest = {
      version: 1, app: 'zoomies', createdAt: now.toISOString(), durationSec, status: 'complete', screen: { ...screen, scaleFactor: 1 },
      files: { video: RECORDING_FILES.video, micAudio: found.hasAudio ? RECORDING_FILES.micAudio : null, systemAudio: null, webcam: null, events: RECORDING_FILES.events },
      ...(made.fps > 0 ? { fps: Math.round(made.fps) } : {}),
      cursorInVideo: true, imported: true,
      ...(onScreen && busy.length > 0 ? { busy, shown: busy } : {})
    }
    const project = sanitizeProject({ ...defaultProjectFile(), title: title?.trim() || basename(from, extname(from)) })
    await writeRecordingMeta(dir, { manifest: { ...manifest, status: 'recording' }, events: { version: 1, clock: 'seconds-since-record-start', events: [] }, project, ...(layout && isReadable(layout, durationSec) ? { layout } : {}) })
    // from here on it is a recording
    await writeFile(join(dir, RECORDING_FILES.manifest), JSON.stringify(manifest, null, 2) + '\n')
    onProgress?.(1)
    return dir
  } catch (e) {
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}

/** It ends with an error, because nothing is to be made of the file. */
const describeFile = (ffmpeg: string, from: string): Promise<string> =>
  new Promise((res, rej) => {
    const proc = spawn(ffmpeg, ['-hide_banner', '-i', from], { windowsHide: true })
    let said = ''
    proc.stderr.on('data', (d: Buffer) => (said += d.toString()))
    proc.on('error', rej)
    proc.on('close', () => res(said))
  })
