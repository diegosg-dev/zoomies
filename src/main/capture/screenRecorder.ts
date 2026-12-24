import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { CAPTURE_ENCODERS, captureMethods, FIRST_FRAME, screenRecordArgs, statedStartMs, type ScreenTarget } from '../../shared/capture/screenArgs'
import { firstInLine } from '../effort'

const execFileAsync = promisify(execFile)
const FIRST_FRAME_TIMEOUT_MS = 8000

type Encoder = (typeof CAPTURE_ENCODERS)[number]
let encoder: Promise<Encoder> | null = null

/** The fastest H.264 encoder that really works on this computer; tried once per run. */
export function captureEncoder(ffmpeg: string): Promise<Encoder> {
  encoder ??= (async () => {
    // graphics-card encoders matter on Windows; elsewhere this only serves development
    const candidates = process.platform === 'win32' ? CAPTURE_ENCODERS : CAPTURE_ENCODERS.slice(-1)
    for (const e of candidates) {
      try {
        await execFileAsync(
          ffmpeg,
          ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=1280x720:r=30:d=0.3', '-pix_fmt', 'yuv420p', '-c:v', e.name, ...e.args, '-f', 'null', '-'],
          { timeout: 10000, windowsHide: true }
        )
        return e
      } catch {
        // listed by FFmpeg but not supported by the hardware or driver
      }
    }
    return CAPTURE_ENCODERS[CAPTURE_ENCODERS.length - 1]!
  })()
  return encoder
}

export interface ScreenRecording {
  /** wall clock of the first frame */
  startedAtMs: number
  method: string
  stop(): Promise<void>
}

/**
 * Start recording and resolve once pictures really arrive. `onEnded` is called
 * when the recording ends without being asked to, e.g. because the recorded
 * window was closed.
 */
export async function startScreenRecording(
  ffmpeg: string,
  target: ScreenTarget,
  outPath: string,
  onEnded: () => void
): Promise<ScreenRecording> {
  const enc = await captureEncoder(ffmpeg)
  let reason = ''
  for (const method of captureMethods(target)) {
    const proc = spawn(ffmpeg, screenRecordArgs(method, enc, target.fps, outPath), {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe']
    })
    firstInLine(proc.pid)
    proc.stdin.on('error', () => undefined) // it may be gone before we say stop
    try {
      const startedAtMs = await firstFrame(proc)
      let stopping = false
      const exited = new Promise<void>((res) => proc.once('exit', () => res()))
      if (proc.exitCode !== null) throw new Error('it ended immediately')
      void exited.then(() => {
        if (!stopping) onEnded()
      })
      return {
        startedAtMs,
        method: method.name,
        async stop() {
          stopping = true
          if (proc.exitCode !== null || proc.signalCode !== null) return
          proc.stdin.write('q') // asks FFmpeg to finish the file properly
          await finished(exited, outPath)
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
          await exited
        }
      }
    } catch (e) {
      proc.kill('SIGKILL')
      reason = e instanceof Error ? e.message : String(e)
      console.error(`screen capture with ${method.name} failed: ${reason}`)
    }
  }
  throw new Error(`The screen could not be recorded. ${reason}`)
}

/**
 * Resolves when FFmpeg has ended, or has nothing left to write. While the screen
 * stands still it waits for the next picture and does not hear that it should
 * stop. Every picture is on disk by then, so ending it by force loses nothing.
 */
async function finished(exited: Promise<void>, outPath: string): Promise<void> {
  let done = false
  void exited.then(() => (done = true))
  const giveUpAt = Date.now() + 8000
  let size = -1
  for (let quiet = 0; !done && quiet < 3 && Date.now() < giveUpAt; ) {
    await Promise.race([exited, new Promise((res) => setTimeout(res, 250))])
    const now = await stat(outPath).then((s) => s.size, () => 0)
    quiet = now === size ? quiet + 1 : 0
    size = now
  }
}

function firstFrame(proc: ChildProcess): Promise<number> {
  return new Promise((res, rej) => {
    let tail = ''
    let stated: number | null = null
    const timer = setTimeout(() => rej(new Error('No picture arrived.')), FIRST_FRAME_TIMEOUT_MS)
    let seen = false
    proc.stderr!.on('data', (d: Buffer) => {
      if (seen) return // keep reading, or FFmpeg would block once the pipe is full
      tail = (tail + d.toString()).slice(-4000)
      stated ??= statedStartMs(tail)
      if (FIRST_FRAME.test(tail)) {
        seen = true
        clearTimeout(timer)
        res(stated ?? Date.now())
      }
    })
    proc.once('error', (e) => {
      clearTimeout(timer)
      rej(e)
    })
    proc.once('exit', () => {
      clearTimeout(timer)
      rej(new Error(tail.trim().split('\n').slice(-2).join(' ')))
    })
  })
}
