import { open } from 'node:fs/promises'
import { makeTimelineMap, type CutRange, type TimelineMap } from '../audio/silence'
import { parseWav } from '../audio/wav'

/**
 * A speech program that hears nothing for a while makes something up, and takes the wrong language for the
 * whole recording when that is how it begins. So it only gets to hear the parts in which somebody speaks.
 */

/** pauses up to this long tell it where sentences end */
const KEPT_SEC = 1
const PIECE = 1 << 20

/** What is left out of long pauses, on whole samples. */
export function longPauses(pauses: CutRange[], durationSec: number, rate = 16000): CutRange[] {
  const whole = (t: number): number => Math.round(t * rate) / rate
  return pauses.flatMap((p) => {
    // nothing is said before the beginning or after the end that a pause would have to be kept for
    const start = whole(p.start < 0.05 ? 0 : p.start + KEPT_SEC / 2)
    const end = whole(p.end > durationSec - 0.05 ? durationSec : p.end - KEPT_SEC / 2)
    return end - start > 0.2 ? [{ start, end }] : []
  })
}

/** Copy a WAV file without `cuts`. Returns the way back from its times to those of the original. */
export async function writeSpeechOnly(from: string, to: string, cuts: CutRange[]): Promise<TimelineMap> {
  const source = await open(from, 'r')
  const target = await open(to, 'w')
  try {
    const { size } = await source.stat()
    const head = Buffer.alloc(Math.min(size, 4096))
    await source.read(head, 0, head.length, 0)
    const { channels, sampleRate, frameBytes, dataStart, frames } = parseWav(head, size)
    const map = makeTimelineMap(cuts, frames / sampleRate)
    let at = 44
    const buf = Buffer.alloc(PIECE - (PIECE % frameBytes))
    for (const k of map.kept) {
      const end = dataStart + Math.min(frames, Math.round(k.end * sampleRate)) * frameBytes
      for (let p = dataStart + Math.round(k.start * sampleRate) * frameBytes; p < end; ) {
        const { bytesRead } = await source.read(buf, 0, Math.min(buf.length, end - p), p)
        if (bytesRead === 0) break
        await target.write(buf, 0, bytesRead, at)
        p += bytesRead
        at += bytesRead
      }
    }
    const h = Buffer.alloc(44)
    h.write('RIFF', 0)
    h.writeUInt32LE(at - 8, 4)
    h.write('WAVEfmt ', 8)
    h.writeUInt32LE(16, 16)
    h.writeUInt16LE(1, 20)
    h.writeUInt16LE(channels, 22)
    h.writeUInt32LE(sampleRate, 24)
    h.writeUInt32LE(sampleRate * frameBytes, 28)
    h.writeUInt16LE(frameBytes, 32)
    h.writeUInt16LE(16, 34)
    h.write('data', 36)
    h.writeUInt32LE(at - 44, 40)
    await target.write(h, 0, 44, 0)
    return map
  } finally {
    await Promise.all([source.close(), target.close()])
  }
}
