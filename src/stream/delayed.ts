/** Unpack this far ahead of showing (3-4 frames at 60 fps instead of 12, saving GPU decoder buffers). */
const DECODE_AHEAD_SEC = 0.06

export interface Packed {
  /** when it was seen, in seconds on the clock of the main process */
  t: number
  key: boolean
  data: Uint8Array | EncodedVideoChunk
}

/**
 * Video that is shown a while after it was taken. It waits as compressed video
 * and is only unpacked just before it is shown, so it costs next to no memory.
 */
export class DelayedVideo {
  private decoder: VideoDecoder | null = null
  private config: VideoDecoderConfig | null = null
  private needKey = true
  private waiting: Packed[] = []
  private waitingHead = 0
  private decoded: VideoFrame[] = []
  private decodedHead = 0
  frame: VideoFrame | null = null
  /** pictures so far; changes with the picture */
  count = 0

  configure(config: VideoDecoderConfig): void {
    this.config = config
    this.open()
  }

  add(p: Packed): void {
    this.waiting.push(p)
  }

  /** The picture of moment t; call it with increasing times. */
  at(t: number): VideoFrame | null {
    while (this.waitingHead < this.waiting.length && this.waiting[this.waitingHead]!.t <= t + DECODE_AHEAD_SEC) {
      const p = this.waiting[this.waitingHead++]!
      if (this.needKey && !p.key) continue
      if (!this.decoder) this.open()
      this.needKey = false
      this.decoder!.decode(p.data instanceof EncodedVideoChunk ? p.data
        : new EncodedVideoChunk({ type: p.key ? 'key' : 'delta', timestamp: Math.round(p.t * 1e6), data: p.data as Uint8Array<ArrayBuffer> }))
    }
    if (this.waitingHead === this.waiting.length) {
      this.waiting.length = 0
      this.waitingHead = 0
    } else if (this.waitingHead > 64) {
      this.waiting.splice(0, this.waitingHead)
      this.waitingHead = 0
    }
    const tUs = t * 1e6
    while (this.decodedHead < this.decoded.length && this.decoded[this.decodedHead]!.timestamp <= tUs) {
      this.frame?.close()
      this.frame = this.decoded[this.decodedHead++]!
      this.count++
    }
    if (this.decodedHead === this.decoded.length) {
      this.decoded.length = 0
      this.decodedHead = 0
    } else if (this.decodedHead > 32) {
      this.decoded.splice(0, this.decodedHead)
      this.decodedHead = 0
    }
    return this.frame
  }

  /** Release decoder and all held GPU VideoFrames immediately. */
  close(): void {
    if (this.decoder && this.decoder.state !== 'closed') {
      try {
        this.decoder.close()
      } catch {
        // already closed
      }
    }
    this.decoder = null
    this.frame?.close()
    this.frame = null
    for (let i = this.decodedHead; i < this.decoded.length; i++) this.decoded[i]!.close()
    this.decoded.length = 0
    this.decodedHead = 0
    this.waiting.length = 0
    this.waitingHead = 0
  }

  private open(): void {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.needKey = true
    const mine = new VideoDecoder({
      output: (f) => this.decoded.push(f),
      error: () => {
        if (this.decoder !== mine) return
        this.decoder = null // reopened at the next complete picture, at most 2 s away
        this.needKey = true
      }
    })
    this.decoder = mine
    if (this.config) mine.configure(this.config)
  }
}
