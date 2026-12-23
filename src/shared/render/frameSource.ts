import { spawn, type ChildProcess } from 'node:child_process'
import type { Readable } from 'node:stream'

/**
 * Sequential raw-RGBA frame reader over an ffmpeg stdout pipe (milestone 10).
 * Replaces the raw-RGBA temp files: no multi-GB writes on disk, and memory
 * stays flat (one frame buffer plus a small read-ahead) on any recording
 * length. Frames are consumed in order; `readFrame` skips forward by reading
 * and discarding, which is valid because the export clock (timeline.toOld)
 * is monotonic.
 */

/** Byte queue over an async-iterator stream with exact-size reads and skips. */
export class ChunkQueue {
  private chunks: Buffer[] = []
  private offset = 0
  private buffered = 0
  private done = false
  private readonly it: AsyncIterator<Buffer>

  constructor(stream: Readable) {
    this.it = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  }

  private async fill(n: number): Promise<boolean> {
    while (this.buffered < n && !this.done) {
      const { value, done } = await this.it.next()
      if (done) {
        this.done = true
        break
      }
      if (value && value.length > 0) {
        this.chunks.push(value)
        this.buffered += value.length
      }
    }
    return this.buffered >= n
  }

  /** Read exactly n bytes, or null at end of stream. */
  async readExactly(n: number): Promise<Buffer | null> {
    if (n <= 0) return Buffer.alloc(0)
    if (!(await this.fill(n))) return null
    const out = Buffer.allocUnsafe(n)
    let copied = 0
    while (copied < n) {
      const head = this.chunks[0]!
      const avail = head.length - this.offset
      const take = Math.min(avail, n - copied)
      head.copy(out, copied, this.offset, this.offset + take)
      copied += take
      this.offset += take
      this.buffered -= take
      if (this.offset >= head.length) {
        this.chunks.shift()
        this.offset = 0
      }
    }
    return out
  }

  /** Discard exactly n bytes; false at end of stream. */
  async skip(n: number): Promise<boolean> {
    if (n <= 0) return true
    if (!(await this.fill(n))) return false
    let remaining = n
    while (remaining > 0) {
      const head = this.chunks[0]!
      const avail = head.length - this.offset
      const take = Math.min(avail, remaining)
      remaining -= take
      this.offset += take
      this.buffered -= take
      if (this.offset >= head.length) {
        this.chunks.shift()
        this.offset = 0
      }
    }
    return true
  }
}

export interface PipedFrameSource {
  /**
   * Read the frame at `wantIndex` into `out` (caller-owned, frameSize bytes).
   * Skips forward from the last read position. Returns false at end of
   * stream (caller should reuse the previous frame).
   */
  readFrame(wantIndex: number, out: Buffer): Promise<boolean>
  /** Wait for the decoder to exit; throws with stderr if it failed. */
  close(): Promise<void>
}

/**
 * Spawn `ffmpeg -i input -f rawvideo -pix_fmt rgba pipe:1` and read frames
 * sequentially from its stdout.
 */
export function openPipedFrameSource(ffmpeg: string, inputPath: string, frameSize: number): PipedFrameSource {
  const proc: ChildProcess = spawn(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    'pipe:1'
  ])
  const stream = proc.stdout!
  const queue = new ChunkQueue(stream)
  let nextIndex = 0 // stream position: next frame the pipe will yield
  let lastIndex = -1 // index of the last frame actually read
  let lastFrame: Buffer | null = null
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => {
    err += d.toString()
  })
  return {
    async readFrame(wantIndex: number, out: Buffer): Promise<boolean> {
      // the export clock is monotonic, so wantIndex never goes backwards;
      // equal indices (outFps > inFps) reuse the last frame
      if (lastFrame && wantIndex <= lastIndex) {
        lastFrame.copy(out, 0, 0, frameSize)
        return true
      }
      while (nextIndex < wantIndex) {
        if (!(await queue.skip(frameSize))) return false
        nextIndex++
      }
      const frame = await queue.readExactly(frameSize)
      if (!frame) return false
      lastFrame = frame
      lastIndex = nextIndex
      nextIndex++
      frame.copy(out, 0, 0, frameSize)
      return true
    },
    async close(): Promise<void> {
      // drain/terminate the decoder and surface real failures
      if (proc.exitCode === null && !proc.killed) proc.kill()
      const code = await new Promise<number>((res) => {
        if (proc.exitCode !== null) res(proc.exitCode)
        else proc.once('close', (c) => res(c ?? 1))
      })
      if (code !== 0 && code !== null && err.trim().length > 0) {
        throw new Error(`ffmpeg decode failed (exit ${code}): ${err.trim()}`)
      }
    }
  }
}
