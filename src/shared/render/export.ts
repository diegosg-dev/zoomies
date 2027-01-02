import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { readRecordingMeta } from '../recording/io'
import { cameraStart } from '../recording/types'
import { finishExport, makeSound, planCuts } from './finish'
import { bufferPicture, createRasterizer } from './frameRenderer'
import { openPipedFrameSource } from './frameSource'
import { outputSize, planScene, sceneAt, type VideoAspect } from './scenePlan'
import type { RenderStyle } from './style'
import { looksSame } from './unchanged'

export interface ExportOptions {
  recordingDir: string
  outPath: string
  outFps?: number
  /** output canvas as a fraction of the screen size, default 1 */
  outScale?: number
  ffmpegPath?: string
  style?: Partial<RenderStyle>
  /** automatic silence cutting; defaults to project.json cutSilences, then true */
  cutSilences?: boolean
  /** '9:16' exports a vertical Shorts version from the same recording */
  aspect?: VideoAspect
  /** burn in captions + write an SRT; defaults to project.json captions.enabled */
  captions?: boolean
  /** webcam bubble overlay; defaults to project.json webcamBubble.enabled, then true */
  webcamBubble?: boolean
  onProgress?: (done: number, total: number) => void
}

export interface ExportResult {
  outPath: string
  frames: number
  durationSec: number
  width: number
  height: number
  /** seconds removed by silence cutting (0 when disabled or nothing found) */
  timeSavedSec: number
  /** SRT written next to the MP4 when captions are enabled, else null */
  srtPath: string | null
}

/**
 * Export without Electron, for tests and development scripts: FFmpeg decodes
 * and encodes, the shared scene is drawn on the CPU in between. The app itself
 * exports in src/engine/render.ts. Both use the same scene plan, silence cuts,
 * drawing code and soundtrack step; only the way frames travel differs.
 */
export async function exportRecording(opts: ExportOptions): Promise<ExportResult> {
  const meta = await readRecordingMeta(opts.recordingDir)
  const ffmpeg = opts.ffmpegPath ?? resolveFfmpegPath()
  const { files } = meta.manifest
  const durationSec = meta.manifest.durationSec
  const outFps = opts.outFps ?? 30
  const screenPath = join(opts.recordingDir, files.video)
  const webcamPath = files.webcam ? join(opts.recordingDir, files.webcam) : null

  const cut = opts.cutSilences ?? meta.project.cutSilences ?? true
  const showWebcam = opts.webcamBubble ?? meta.project.webcamBubble?.enabled ?? true
  const timelinePromise = cut ? planCuts(ffmpeg, opts.recordingDir, meta, outFps) : Promise.resolve(null)
  const webcamInfo =
    showWebcam && webcamPath && existsSync(webcamPath) ? probeMediaInfo(ffmpeg, webcamPath) : null
  const screenInfo = probeMediaInfo(ffmpeg, screenPath)
  const timeline = await timelinePromise

  const out = outputSize(meta.manifest.screen, opts.aspect, opts.outScale ?? 1)
  const plan = planScene(meta, { out, aspect: opts.aspect, webcam: webcamInfo, style: opts.style, captions: opts.captions, timeline })
  const duration = timeline ? timeline.durationNew : durationSec
  const totalFrames = Math.max(1, Math.round(duration * outFps))

  // Resample to the output frame rate so FFmpeg never decodes and pipes extra RGBA frames
  const srcFps = outFps
  const open = (path: string, w: number, h: number) => {
    const buf = Buffer.allocUnsafe(w * h * 4)
    const source = openPipedFrameSource(ffmpeg, path, buf.length, srcFps)
    const picture = bufferPicture({ width: w, height: h, data: buf })
    let version = 0
    return {
      source,
      picture,
      version: () => version,
      async seek(t: number): Promise<void> {
        const status = await source.readFrameInto(Math.max(0, Math.round(t * srcFps)), buf)
        if (status === 'updated') {
          picture.update()
          version++
        }
      }
    }
  }
  const screen = open(screenPath, screenInfo.width, screenInfo.height)
  const webcam = webcamInfo && webcamPath ? open(webcamPath, webcamInfo.width, webcamInfo.height) : null
  const videoPath = `${opts.outPath}.video.mp4`
  const soundPath = `${opts.outPath}.sound.m4a`
  const soundAbort = new AbortController()
  const soundPromise = makeSound({ ffmpeg, recordingDir: opts.recordingDir, meta, timeline }, soundPath, soundAbort.signal)
  soundPromise.catch(() => undefined)
  const encoder = spawn(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${out.width}x${out.height}`, '-r', String(outFps), '-i', 'pipe:0',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', videoPath
  ])
  let encErr = ''
  encoder.stderr.on('data', (d: Buffer) => (encErr += d.toString()))
  encoder.stdin.on('error', (e: Error) => (encErr += e.message))
  const encoded = new Promise<number>((res) => {
    encoder.on('error', (e) => {
      encErr += e.message
      res(1)
    })
    encoder.on('close', (c) => res(c ?? 1))
  })

  try {
    const draw = createRasterizer(out.width, out.height)
    const camStart = cameraStart(meta.manifest, meta.project)
    let lastScene: ReturnType<typeof sceneAt> | null = null
    let lastScreenVer = -1
    let lastWebcamVer = -1
    let lastBuf: Buffer | null = null
    for (let j = 0; j < totalFrames; j++) {
      const t = timeline ? timeline.toOld(j / outFps) : j / outFps
      if (webcam) await Promise.all([screen.seek(t), webcam.seek(t - camStart)])
      else await screen.seek(t)
      const scene = sceneAt(plan, t, screen.picture, webcam?.picture ?? null)
      const sVer = screen.version()
      const wVer = webcam ? webcam.version() : 0
      let buf: Buffer
      if (lastBuf && lastScene && sVer === lastScreenVer && wVer === lastWebcamVer && looksSame(lastScene, scene)) {
        buf = lastBuf
      } else {
        const px = draw(scene)
        buf = Buffer.from(px.buffer, px.byteOffset, px.byteLength)
        lastScene = scene
        lastScreenVer = sVer
        lastWebcamVer = wVer
        lastBuf = buf
      }
      if (!encoder.stdin.write(buf)) {
        // also wake up when the encoder dies, or this would wait forever
        await Promise.race([new Promise((res) => encoder.stdin.once('drain', res)), encoded])
      }
      if (encoder.exitCode !== null) break
      opts.onProgress?.(j + 1, totalFrames)
    }
    encoder.stdin.end()
    const code = await encoded
    if (code !== 0) throw new Error(`ffmpeg encoder failed (exit ${code}): ${encErr.trim()}`)
    await screen.source.close()
    if (webcam) await webcam.source.close()
    const { srtPath } = await finishExport({
      ffmpeg, recordingDir: opts.recordingDir, meta, videoPath, outPath: opts.outPath, timeline, captions: plan.captions, sound: await soundPromise
    })
    return {
      outPath: opts.outPath,
      frames: totalFrames,
      durationSec: duration,
      width: out.width,
      height: out.height,
      timeSavedSec: timeline?.timeSaved ?? 0,
      srtPath
    }
  } finally {
    soundAbort.abort()
    encoder.kill()
    await Promise.allSettled([screen.source.close(), webcam?.source.close(), soundPromise])
    await Promise.all([rm(videoPath, { force: true }), rm(soundPath, { force: true })])
  }
}
