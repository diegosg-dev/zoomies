import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { CAPTURE_ENCODERS, REPEAT_SEC, screenRecordArgs } from './screenArgs'

/** The real command line, with a made-up screen in place of the capture. */
describe('recording a screen that stands still', () => {
  const ffmpeg = resolveFfmpegPath()
  let dir = ''
  let times: number[] = []
  let keys: number[] = []

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'punchin-still-'))
    const out = join(dir, 'screen.mkv')
    // two pixels change after 3.5 s, and everything moves during the last second
    const screen = "color=c=gray:s=320x240:r=30:d=8,drawbox=x=100:y=60:w=2:h=2:color=red:t=fill:enable='gte(t,3.5)'[bg];" +
      "color=c=white:s=40x40:r=30:d=8[box];[bg][box]overlay=x='if(gte(t,7),(t-7)*100,-100)':y=100"
    execFileSync(ffmpeg, screenRecordArgs({ name: 'fake', input: [], filter: screen }, CAPTURE_ENCODERS.at(-1)!, 30, out), { stdio: 'ignore' })
    const packets = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', out, '-c', 'copy', '-f', 'framecrc', '-'], { encoding: 'utf8' })
    const base = /#tb 0: (\d+)\/(\d+)/.exec(packets)!
    const rows = packets.split('\n').filter((l) => /^0,/.test(l)).map((l) => l.split(',').map((x) => x.trim()))
    const sec = (r: string[]): number => (Number(r[2]) * Number(base[1])) / Number(base[2])
    times = rows.map(sec).sort((a, b) => a - b)
    keys = rows.filter((r) => !r.includes('F=0x0')).map(sec)
  }, 60000)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('writes few pictures while nothing changes, but never pauses for long', () => {
    expect(times.filter((t) => t < 3).length).toBeLessThanOrEqual(3 / REPEAT_SEC + 2)
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeLessThanOrEqual(REPEAT_SEC + 0.002)
    expect(times.at(-1)).toBeGreaterThan(7.9)
  })

  it('writes the smallest change at the moment it happens, and every picture of a movement', () => {
    expect(times.some((t) => Math.abs(t - 3.5) < 0.002)).toBe(true)
    expect(times.filter((t) => t > 7.02).length).toBeGreaterThanOrEqual(28)
  })

  it('still has a complete picture every two seconds, where playing and exporting can start', () => {
    expect(keys.length).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < keys.length; i++) expect(keys[i]! - keys[i - 1]!).toBeLessThanOrEqual(2 + REPEAT_SEC + 0.01)
  })
})
