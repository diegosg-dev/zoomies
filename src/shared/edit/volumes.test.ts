import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import { sanitizeProject } from '../recording/project'
import { defaultProjectFile } from '../recording/types'
import { audioMixGraph, MIX_RATE } from '../render/audioMix'
import { addVolume, setVolume, volumeAt, volumeFormula } from './volumes'

describe('quieter and louder parts', () => {
  it('replace what was there and join with equal neighbours', () => {
    const one = addVolume([], { start: 2, end: 6, mic: 0 })
    expect(addVolume(one, { start: 6, end: 8, mic: 0 })).toEqual([{ start: 2, end: 8, mic: 0 }])
    expect(addVolume(one, { start: 3, end: 4, mic: 1 })).toEqual([{ start: 2, end: 3, mic: 0 }, { start: 4, end: 6, mic: 0 }])
  })

  it('change one track and leave the other', () => {
    const p = setVolume({ ...defaultProjectFile(), volumes: [{ start: 2, end: 6, mic: 0 }] }, { start: 4, end: 8 }, { system: 0.5 })
    expect(p.volumes).toEqual([{ start: 2, end: 4, mic: 0 }, { start: 4, end: 6, mic: 0, system: 0.5 }, { start: 6, end: 8, system: 0.5 }])
    expect(setVolume(p, { start: 0, end: 10 }, { mic: 1, system: 1 }).volumes).toEqual([])
  })

  it('survive a round through the file, without nonsense', () => {
    const v = [{ start: 1, end: 2, mic: 0 }, { start: 3, end: 4, mic: 9 }, { start: 5, end: 6 }, { start: 8, end: 7, mic: 0 }, null, 'x']
    expect(sanitizeProject({ ...defaultProjectFile(), volumes: v }).volumes).toEqual([{ start: 1, end: 2, mic: 0 }, { start: 3, end: 4, mic: 2 }])
  })

  it('sound the same in the preview and in the export', () => {
    const all = [{ start: 1, end: 2, mic: 0.25 }, { start: 2, end: 3, mic: 0 }, { start: 3.5, end: 4, mic: 1.5, system: 0 }]
    expect(volumeFormula([{ start: 1, end: 2, mic: 0 }], 'system')).toBeNull()
    expect([0, 1.5, 2, 2.5, 3.2, 3.7].map((t) => volumeAt(all, 'mic', t))).toEqual([1, 0.25, 0.125, 0, 1, 1.5])
    const out = execFileSync(resolveFfmpegPath(), [
      '-loglevel', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.4':s=48000:d=5", '-filter_complex',
      audioMixGraph(1, 5, [Math.SQRT2], [volumeFormula(all, 'mic')]), '-map', '[aout]', '-f', 'f32le', 'pipe:1'
    ], { maxBuffer: 64 * 1024 * 1024 })
    const pcm = new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength))
    expect(pcm.length / 2).toBe(5 * MIX_RATE)
    for (const t of [0.5, 1.5, 2.5, 3.2, 3.7, 4.5]) expect(pcm[Math.round(t * MIX_RATE) * 2]! / 0.4).toBeCloseTo(volumeAt(all, 'mic', t), 1)
    // no step that could be heard as a click; the first 5 ms are the limiter's
    let most = 0
    for (let i = 0.01 * MIX_RATE * 2; i < pcm.length; i += 2) most = Math.max(most, Math.abs(pcm[i]! - pcm[i - 2]!))
    expect(most).toBeLessThan(0.06)
  })

  it('may be many', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, mic: 0.5 }))
    const formula = volumeFormula(many, 'mic')!
    expect(formula.length).toBeLessThan(8000)
    execFileSync(resolveFfmpegPath(), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', '-filter_complex', audioMixGraph(1, 2, [1], [formula]), '-map', '[aout]', '-f', 'null', '-'])
  })
})
