export interface WavFormat {
  channels: number
  sampleRate: number
  /** bytes of one sample of every channel */
  frameBytes: number
  /** where the sound begins in the file */
  dataStart: number
  frames: number
}

/** Reads the start of a 16-bit WAV file. `head` must reach the sound data; `fileBytes` is the whole file's size. */
export function parseWav(head: Uint8Array, fileBytes: number): WavFormat {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const tag = (at: number): string => String.fromCharCode(...head.subarray(at, at + 4))
  if (head.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file')
  let fmt: Pick<WavFormat, 'channels' | 'sampleRate' | 'frameBytes'> | null = null
  for (let at = 12; at + 8 <= head.length; ) {
    const size = v.getUint32(at + 4, true)
    const body = at + 8
    if (tag(at) === 'fmt ' && body + 16 <= head.length) {
      if (v.getUint16(body + 14, true) !== 16) throw new Error('only 16-bit WAV files can be played')
      fmt = { channels: v.getUint16(body + 2, true), sampleRate: v.getUint32(body + 4, true), frameBytes: v.getUint16(body + 12, true) }
    } else if (tag(at) === 'data' && fmt) {
      // the size field is a guess when the file was written as a stream
      const bytes = Math.min(size, fileBytes - body)
      return { ...fmt, dataStart: body, frames: Math.floor(bytes / fmt.frameBytes) }
    }
    at = body + size + (size & 1)
  }
  throw new Error('no sound in the WAV file')
}

/** The start of a 16-bit WAV file whose samples take `dataBytes`. */
export function wavHead(channels: number, sampleRate: number, dataBytes: number): Uint8Array {
  const h = new Uint8Array(44)
  const v = new DataView(h.buffer)
  const tag = (at: number, text: string): void => [...text].forEach((c, i) => (h[at + i] = c.charCodeAt(0)))
  tag(0, 'RIFF')
  v.setUint32(4, 36 + dataBytes, true)
  tag(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, channels, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * channels * 2, true)
  v.setUint16(32, channels * 2, true)
  v.setUint16(34, 16, true)
  tag(36, 'data')
  v.setUint32(40, dataBytes, true)
  return h
}
