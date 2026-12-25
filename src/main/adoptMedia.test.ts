import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import { sanitizeProject } from '../shared/recording/project'
import { adoptMedia } from './adoptMedia'

const ffmpeg = resolveFfmpegPath()
let from: string
let dir: string
const make = (name: string, ...args: string[]): string => {
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...args, join(from, name)])
  return join(from, name)
}
beforeAll(() => {
  from = mkdtempSync(join(tmpdir(), 'zoomies-media-'))
  dir = mkdtempSync(join(tmpdir(), 'zoomies-rec-'))
})
afterAll(() => [from, dir].forEach((d) => rmSync(d, { recursive: true, force: true })))

const still = (color: string, size = '80x40'): string[] => ['-f', 'lavfi', '-i', `color=${color}:s=${size},format=rgba`, '-frames:v', '1']
const moving = (color: string): string[] => ['-f', 'lavfi', '-i', `color=${color}:s=64x36:r=10:d=1.5,format=yuva420p`]

describe('adoptMedia', () => {
  it('copies pictures and knows which can be seen through', async () => {
    const plain = await adoptMedia(ffmpeg, dir, make('a.png', ...still('red')))
    expect(plain).toMatchObject({ kind: 'image', width: 80, height: 40 })
    expect(plain.transparent).toBeUndefined()
    expect(existsSync(join(dir, plain.file))).toBe(true)
    expect(await adoptMedia(ffmpeg, dir, make('b.png', ...still('red@0.3')))).toMatchObject({ transparent: true })
    expect((await adoptMedia(ffmpeg, dir, make('photo.jpeg', ...still('blue')))).file).toMatch(/\.jpg$/)
  })

  it('keeps videos Zoomies can play and converts the others', async () => {
    const mp4 = await adoptMedia(ffmpeg, dir, make('a.mp4', ...moving('green'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p'))
    expect(mp4).toMatchObject({ kind: 'video', width: 64, height: 36 })
    expect(mp4.lengthSec).toBeCloseTo(1.5, 1)
    const webm = await adoptMedia(ffmpeg, dir, make('a.webm', ...moving('green@0.4'), '-c:v', 'libvpx-vp9', '-auto-alt-ref', '0'))
    expect(webm).toMatchObject({ kind: 'video', transparent: true })
    const mov = await adoptMedia(ffmpeg, dir, make('a.mov', ...moving('green@0.4'), '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le'))
    expect(mov).toMatchObject({ transparent: true, file: expect.stringMatching(/\.webm$/) as string })
    const gif = await adoptMedia(ffmpeg, dir, make('a.gif', '-f', 'lavfi', '-i', 'testsrc=s=64x36:r=10:d=1'))
    expect(gif).toMatchObject({ kind: 'video', file: expect.stringMatching(/\.mp4$/) as string })
    // whatever comes out survives the check of project.json
    const overlays = [mp4, webm, mov, gif].map((m, i) => ({ id: `o${i}`, start: i, end: i + 1, ...m }))
    expect(sanitizeProject({ version: 1, overlays }).overlays).toEqual(overlays)
  })

  it('says what is wrong and leaves nothing behind', async () => {
    const before = readdirSync(dir).length
    const text = join(from, 'x.png')
    writeFileSync(text, 'no picture')
    await expect(adoptMedia(ffmpeg, dir, text)).rejects.toThrow('cannot be read')
    await expect(adoptMedia(ffmpeg, dir, join(from, 'gone.png'))).rejects.toThrow('There is no file')
    await expect(adoptMedia(ffmpeg, dir, 'a.png')).rejects.toThrow('full path')
    await expect(adoptMedia(ffmpeg, dir, '/etc/passwd')).rejects.toThrow('not a picture or video')
    expect(readdirSync(dir)).toHaveLength(before)
  })
})
