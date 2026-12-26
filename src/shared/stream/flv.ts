/**
 * Minimal reader for the H.264-in-FLV stream FFmpeg writes to stdout. FLV is
 * used because it is trivial to split while streaming, keeps a timestamp on
 * every frame, survives being cut off mid-write, and carries H.264 in exactly
 * the form the browser's VideoDecoder wants.
 */
export type FlvPacket =
  | { kind: 'config'; description: Uint8Array; codec: string }
  | { kind: 'frame'; key: boolean; ptsMs: number; data: Uint8Array }

const hex2 = (n: number): string => n.toString(16).padStart(2, '0')

const EMPTY = new Uint8Array(0)

export class FlvParser {
  private buf: Uint8Array = EMPTY
  private headerDone = false

  push(chunk: Uint8Array): FlvPacket[] {
    if (this.buf.length === 0) this.buf = chunk
    else {
      const joined = new Uint8Array(this.buf.length + chunk.length)
      joined.set(this.buf)
      joined.set(chunk, this.buf.length)
      this.buf = joined
    }
    const out: FlvPacket[] = []
    let o = 0
    const b = this.buf
    if (!this.headerDone) {
      if (b.length < 13) return out
      if (b[0] !== 0x46 || b[1] !== 0x4c || b[2] !== 0x56) throw new Error('not an FLV stream')
      o = 13 // 9-byte header + first back-pointer
      this.headerDone = true
    }
    while (b.length - o >= 11) {
      const size = (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!
      const end = o + 11 + size
      if (b.length < end + 4) break
      const dts = ((b[o + 7]! << 24) | (b[o + 4]! << 16) | (b[o + 5]! << 8) | b[o + 6]!) >>> 0
      if ((b[o]! & 0x1f) === 9 && size >= 5 && (b[o + 11]! & 0x0f) === 7) {
        const key = b[o + 11]! >> 4 === 1
        const packetType = b[o + 12]!
        const cts = (((b[o + 13]! << 16) | (b[o + 14]! << 8) | b[o + 15]!) << 8) >> 8
        const data = b.slice(o + 16, end)
        if (packetType === 0) {
          out.push({ kind: 'config', description: data, codec: `avc1.${hex2(data[1]!)}${hex2(data[2]!)}${hex2(data[3]!)}` })
        } else if (packetType === 1) {
          out.push({ kind: 'frame', key, ptsMs: dts + cts, data })
        }
      }
      o = end + 4
    }
    this.buf = o === b.length ? EMPTY : b.slice(o)
    return out
  }
}

/**
 * Converts stream timestamps to the shared clock. Frames can only arrive late,
 * never early, so the smallest (arrival - timestamp) seen is the best estimate
 * of the stream's start; `latencySec` is the fixed cost of grab + encode.
 */
export class StreamClock {
  private offset = Infinity
  constructor(private readonly latencySec: number) {}

  observe(ptsMs: number, arrivalSec: number): number {
    this.offset = Math.min(this.offset, arrivalSec - ptsMs / 1000)
    return this.toClock(ptsMs)
  }

  /** Best estimate so far; the first frames are often late, so ask again later. */
  toClock(ptsMs: number): number {
    return this.offset - this.latencySec + ptsMs / 1000
  }
}
