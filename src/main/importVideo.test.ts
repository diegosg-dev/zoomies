import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../shared/ffmpeg'
import { readRecordingMeta } from '../shared/recording/io'
import { importVideo, takenAsItIs } from './importVideo'

let folder: string
let root: string
const ffmpeg = resolveFfmpegPath()
const make = (name: string, ...args: string[]): string => {
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...args, join(folder, name)])
  return join(folder, name)
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'zoomies-import-'))
  root = join(folder, 'recordings')
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const PICTURE = ['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=30:d=2']
const SOUND = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5']

describe('a video from somewhere else', () => {
  it('becomes a recording; its picture is taken as it is, its sound is as long as the picture', async () => {
    const from = make('My talk.mp4', ...PICTURE, ...SOUND, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac')
    const before = readFileSync(from)
    const parts: number[] = []
    const dir = await importVideo(ffmpeg, root, from, { onProgress: (p) => parts.push(p), now: new Date('2026-12-29T10:00:00Z') })
    const { manifest, project } = await readRecordingMeta(dir)
    expect(manifest).toMatchObject({ status: 'complete', imported: true, cursorInVideo: true, screen: { width: 320, height: 240, scaleFactor: 1 }, files: { micAudio: 'mic.wav', webcam: null } })
    expect(manifest.durationSec).toBeCloseTo(2, 1)
    expect(project.title).toBe('My talk')
    expect(probeMediaInfo(ffmpeg, join(dir, 'mic.wav')).durationSec).toBeCloseTo(2, 1)
    expect(parts.at(-1)).toBe(1)
    expect(readFileSync(from).equals(before)).toBe(true)
    expect(readdirSync(dir).filter((f) => f.includes('tmp'))).toEqual([])
  }, 30_000)

  it('is converted when it is of another kind, has odd sides or no sound', async () => {
    const from = make('odd.mkv', '-f', 'lavfi', '-i', 'testsrc=s=321x241:r=30:d=1', '-c:v', 'ffv1', '-pix_fmt', 'yuv444p')
    const dir = await importVideo(ffmpeg, root, from, { title: 'Odd one' })
    const { manifest, project } = await readRecordingMeta(dir)
    expect(manifest).toMatchObject({ screen: { width: 320, height: 240 }, files: { micAudio: null } })
    expect(project.title).toBe('Odd one')
  }, 30_000)

  it('leaves nothing behind when it is no video, or when the user stops it', async () => {
    const before = readdirSync(root)
    writeFileSync(join(folder, 'text.mp4'), 'hello')
    await expect(importVideo(ffmpeg, root, join(folder, 'text.mp4'))).rejects.toThrow('cannot be read as a video')
    await expect(importVideo(ffmpeg, root, join(folder, 'gone.mp4'))).rejects.toThrow('There is no file')
    await expect(importVideo(ffmpeg, root, join(folder, 'song.mp3'))).rejects.toThrow('Possible are mp4')
    await expect(importVideo(ffmpeg, root, 'video.mp4')).rejects.toThrow('full path')
    const stop = new AbortController()
    stop.abort()
    await expect(importVideo(ffmpeg, root, join(folder, 'My talk.mp4'), { signal: stop.signal })).rejects.toThrow()
    expect(readdirSync(root)).toEqual(before)
    expect(existsSync(join(folder, 'My talk.mp4'))).toBe(true)
  }, 30_000)

  it('takes a picture as it is only when every player and the editor can show it', () => {
    const line = (codec: string, rest: string): string => `  Stream #0:0[0x1](und): Video: ${codec} (High) (avc1 / 0x31637661), ${rest}, 30 fps`
    expect(takenAsItIs(line('h264', 'yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 900 kb/s'))).toBe(true)
    expect(takenAsItIs(line('hevc', 'yuv420p(tv), 1920x1080'))).toBe(false)
    expect(takenAsItIs(line('h264', 'yuv420p10le(tv), 1920x1080'))).toBe(false)
    expect(takenAsItIs(line('h264', 'yuv420p(tv), 1920x1080 [SAR 4:3 DAR 16:9]'))).toBe(false)
    expect(takenAsItIs(line('h264', 'yuv420p(tv), 7680x4320'))).toBe(false)
    expect(takenAsItIs(`${line('h264', 'yuv420p(tv), 1920x1080')}\n  displaymatrix: rotation of -90.00 degrees`)).toBe(false)
  })
})
