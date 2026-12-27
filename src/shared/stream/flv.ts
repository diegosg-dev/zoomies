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
  private len = 0
  private headerDone = false

  private saveTail(src: Uint8Array, from: number, count: number): void {
    if (count === 0) {
      this.len = 0
      return
    }
    if (this.buf.length < count) {
      let cap = Math.max(65536, this.buf.length * 2)
      while (cap < count) cap *= 2
      this.buf = new Uint8Array(cap)
    }
    this.buf.set(src.subarray(from, from + count), 0)
    this.len = count
  }

  push(chunk: Uint8Array): FlvPacket[] {
    let b: Uint8Array
    let total: number
    if (this.len === 0) {
      b = chunk
      total = chunk.length
    } else {
      total = this.len + chunk.length
      if (this.buf.length < total) {
        let cap = Math.max(65536, this.buf.length * 2)
        while (cap < total) cap *= 2
        const grown = new Uint8Array(cap)
        grown.set(this.buf.subarray(0, this.len), 0)
        this.buf = grown
      }
      this.buf.set(chunk, this.len)
      this.len = total
      b = this.buf
    }
    const out: FlvPacket[] = []
    let o = 0
    if (!this.headerDone) {
      if (total < 13) {
        if (b === chunk) this.saveTail(chunk, 0, total)
        return out
      }
      if (b[0] !== 0x46 || b[1] !== 0x4c || b[2] !== 0x56) throw new Error('not an FLV stream')
      o = 13 // 9-byte header + first back-pointer
      this.headerDone = true
    }
    while (total - o >= 11) {
      const size = (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!
      const end = o + 11 + size
      if (total < end + 4) break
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
    const rem = total - o
    if (b === chunk) {
      this.saveTail(chunk, o, rem)
    } else if (rem === 0) {
      this.len = 0
    } else if (o > 0) {
      this.buf.copyWithin(0, o, total)
      this.len = rem
    }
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
