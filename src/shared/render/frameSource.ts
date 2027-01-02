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
  private head = 0
  private offset = 0
  private buffered = 0
  private done = false
  private readonly it: AsyncIterator<Buffer>

  constructor(stream: Readable) {
    this.it = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  }

  private compact(): void {
    if (this.head === this.chunks.length) {
      this.chunks.length = 0
      this.head = 0
    } else if (this.head > 32) {
      this.chunks.splice(0, this.head)
      this.head = 0
    }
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

  /** Read exactly n bytes directly into `out` starting at 0, or false at end of stream. */
  async readInto(out: Buffer, n: number): Promise<boolean> {
    if (n <= 0) return true
    if (!(await this.fill(n))) return false
    let copied = 0
    while (copied < n) {
      const cur = this.chunks[this.head]!
      const avail = cur.length - this.offset
      const take = Math.min(avail, n - copied)
      cur.copy(out, copied, this.offset, this.offset + take)
      copied += take
      this.offset += take
      this.buffered -= take
      if (this.offset >= cur.length) {
        this.head++
        this.offset = 0
      }
    }
    this.compact()
    return true
  }

  /** Read exactly n bytes, or null at end of stream. */
  async readExactly(n: number): Promise<Buffer | null> {
    if (n <= 0) return Buffer.alloc(0)
    const out = Buffer.allocUnsafe(n)
    return (await this.readInto(out, n)) ? out : null
  }

  /** Discard exactly n bytes; false at end of stream. */
  async skip(n: number): Promise<boolean> {
    if (n <= 0) return true
    if (!(await this.fill(n))) return false
    let remaining = n
    while (remaining > 0) {
      const cur = this.chunks[this.head]!
      const avail = cur.length - this.offset
      const take = Math.min(avail, remaining)
      remaining -= take
      this.offset += take
      this.buffered -= take
      if (this.offset >= cur.length) {
        this.head++
        this.offset = 0
      }
    }
    this.compact()
    return true
  }
}

export type FrameReadStatus = 'updated' | 'same' | 'eof'

export interface PipedFrameSource {
  /**
   * Read the frame at `wantIndex` into `out` (caller-owned, frameSize bytes).
   * Skips forward from the last read position. Returns false at end of
   * stream (caller should reuse the previous frame).
   */
  readFrame(wantIndex: number, out: Buffer): Promise<boolean>
  /**
   * Read directly into a persistent caller-owned `out` buffer without an internal
   * backup copy (saves 1 full RGBA frame of RAM and 1 memcpy per frame).
   */
  readFrameInto(wantIndex: number, out: Buffer): Promise<FrameReadStatus>
  /** Wait for the decoder to exit; throws with stderr if it failed. */
  close(): Promise<void>
}

/**
 * Spawn `ffmpeg -i input -f rawvideo -pix_fmt rgba pipe:1` and read frames
 * sequentially from its stdout. With `fps`, frames are first resampled to that
 * steady rate, so frame N is always the picture at N / fps seconds.
 */
export function openPipedFrameSource(ffmpeg: string, inputPath: string, frameSize: number, fps?: number): PipedFrameSource {
  const proc: ChildProcess = spawn(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    ...(fps ? ['-vf', `fps=${fps}:start_time=0`] : []),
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
  let hasLast = false
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => {
    err += d.toString()
  })
  const exited = new Promise<number | null>((res) => {
    proc.on('error', (e) => {
      err += e.message
      res(1)
    })
    proc.on('exit', (code) => res(code)) // null when stopped by a signal, i.e. by close()
  })
  let closing: Promise<void> | null = null
  return {
    async readFrame(wantIndex: number, out: Buffer): Promise<boolean> {
      // the export clock is monotonic, so wantIndex never goes backwards;
      // equal indices (outFps > inFps) reuse the last frame
      if (hasLast && wantIndex <= lastIndex) {
        lastFrame!.copy(out, 0, 0, frameSize)
        return true
      }
      while (nextIndex < wantIndex) {
        if (!(await queue.skip(frameSize))) return false
        nextIndex++
      }
      lastFrame ??= Buffer.allocUnsafe(frameSize)
      if (!(await queue.readInto(lastFrame, frameSize))) return false
      hasLast = true
      lastIndex = nextIndex
      nextIndex++
      lastFrame.copy(out, 0, 0, frameSize)
      return true
    },
    async readFrameInto(wantIndex: number, out: Buffer): Promise<FrameReadStatus> {
      if (hasLast && wantIndex <= lastIndex) return 'same'
      while (nextIndex < wantIndex) {
        if (!(await queue.skip(frameSize))) return 'eof'
        nextIndex++
      }
      if (!(await queue.readInto(out, frameSize))) return 'eof'
      hasLast = true
      lastIndex = nextIndex
      nextIndex++
      return 'updated'
    },
    close(): Promise<void> {
      // The caller may stop before the decoder has written everything. A decoder
      // blocked on a full pipe ignores a polite stop, so close the pipe first.
      closing ??= (async () => {
        const failedOnItsOwn = proc.exitCode !== null && proc.exitCode !== 0
        stream.destroy()
        proc.kill()
        const force = setTimeout(() => proc.kill('SIGKILL'), 2000)
        await exited
        clearTimeout(force)
        if (failedOnItsOwn) throw new Error(`ffmpeg decode failed (exit ${proc.exitCode}): ${err.trim()}`)
      })()
      return closing
    }
  }
}
