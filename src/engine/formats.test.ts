import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BufferSource, Input } from 'mediabunny'
import { afterAll, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import { INPUT_FORMATS } from './formats'

const dir = mkdtempSync(join(tmpdir(), 'zoomies-formats-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('what the exporter can open', () => {
  // the last two are files with a wrong name, which the app copies as they are
  it.each([['mp4', 'libx264'], ['webm', 'libvpx-vp9'], ['mov', 'libx264'], ['matroska', 'libvpx-vp9']])('a video in %s', async (format, codec) => {
    const file = join(dir, `a.${format}`)
    execFileSync(resolveFfmpegPath(), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=10:d=0.5', '-c:v', codec, '-pix_fmt', 'yuv420p', '-f', format, file])
    const input = new Input({ formats: INPUT_FORMATS, source: new BufferSource(readFileSync(file)) })
    expect(await input.getPrimaryVideoTrack()).not.toBeNull()
    input.dispose()
  })
})
