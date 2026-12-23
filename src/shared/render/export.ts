import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { buildTimelineMap, type TimelineMap } from '../audio/silence'
import { decodeAudioPcm } from '../audio/decode'
import { captionStateAt, captionsToSrt } from '../captions/captions'
import { effectiveCameraPath, effectiveZoomSegments } from '../planner/projectEdits'
import { planVerticalCamera } from '../planner/verticalPlanner'
import { bubbleAt, defaultWebcamBubbleOptions, planWebcamBubble, type BubblePath } from '../planner/webcamBubble'
import { RECORDING_FILES, readRecordingMeta } from '../recording/io'
import type { ScreenSize } from '../recording/types'
import { cursorStateAt, defaultCursorOptions } from './cursor'
import {
  defaultRenderStyle,
  defaultSpring,
  renderFrame,
  type FrameInput,
  type RenderOptions,
  type RenderStyle,
  type WebcamOverlay
} from './frameRenderer'
import { styleFromProject } from './style'

const execFileAsync = promisify(execFile)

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
  aspect?: '16:9' | '9:16'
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
 * Export a recording to MP4: the raw video is decoded once to raw RGBA,
 * every output frame goes through the same renderFrame the preview uses, and
 * the frames are piped into a single ffmpeg encode with the separate mic and
 * system audio mixed in. Memory stays flat (one input + one output frame).
 */
export async function exportRecording(opts: ExportOptions): Promise<ExportResult> {
  const meta = await readRecordingMeta(opts.recordingDir)
  // Preview and export share this one path: project.json edits (disabled
  // zooms, per-zoom scale/center, zoom strength) apply to both.
  const basePath = effectiveCameraPath(meta)
  const ffmpeg = opts.ffmpegPath ?? resolveFfmpegPath()
  const screen: ScreenSize = { width: meta.manifest.screen.width, height: meta.manifest.screen.height }
  const videoPath = join(opts.recordingDir, meta.manifest.files.video)
  const info = probeMediaInfo(ffmpeg, videoPath)
  const durationSec = meta.manifest.durationSec
  const inFps = info.fps > 0 ? info.fps : 30
  const outFps = opts.outFps ?? 30
  const outScale = opts.outScale ?? 1
  const vertical = opts.aspect === '9:16'
  // h264/yuv420p needs even dimensions; vertical width derives from height
  const outH = 2 * Math.round((screen.height * outScale) / 2)
  const outW = vertical ? 2 * Math.round((outH * 9) / 32) : 2 * Math.round((screen.width * outScale) / 2)
  const path = vertical ? planVerticalCamera(basePath) : basePath
  const style: RenderStyle = { ...defaultRenderStyle(), ...styleFromProject(meta.project), ...(opts.style ?? {}) }

  // Milestone 6: automatic silence cutting. Cuts are detected on the mic
  // (fallback: system) audio and applied to the WHOLE timeline — frames,
  // camera, cursor and every audio track use the same mapping, so picture and
  // sound stay in sync. Padding keeps words intact; edge guards and the
  // maxCutFraction safety prevent over-cutting.
  const wantCuts = opts.cutSilences ?? meta.project.cutSilences ?? true
  let timeline: TimelineMap | null = null
  const detectFile = meta.manifest.files.micAudio ?? meta.manifest.files.systemAudio
  if (wantCuts && detectFile) {
    const detectPath = join(opts.recordingDir, detectFile)
    if (existsSync(detectPath)) {
      const pcm = await decodeAudioPcm(ffmpeg, detectPath)
      timeline = buildTimelineMap(pcm.samples, pcm.sampleRate, durationSec, { fps: outFps })
    }
  }
  const effectiveDuration = timeline ? timeline.durationNew : durationSec
  const timeSavedSec = timeline ? timeline.timeSaved : 0

  // Milestone 7: captions. Timed on the ORIGINAL timeline (transcribed from
  // the raw audio); frames are rendered at original time t, so cuts never
  // desync them. The SRT is mapped to the exported (cut) timeline instead.
  const captionsCfg = meta.project.captions
  const wantCaptions = (opts.captions ?? captionsCfg?.enabled ?? false) && (captionsCfg?.segments.length ?? 0) > 0
  const captionSegments = wantCaptions ? captionsCfg!.segments : []

  // Milestone 8: webcam bubble. Planned from the same effective camera path
  // (post project edits, post vertical re-centering) in content-fraction
  // coordinates, so preview and every export aspect match. The bubble shrinks
  // and moves to the corner farthest from the action while zoomed.
  const webcamRel = meta.manifest.files.webcam
  const webcamPath = webcamRel ? join(opts.recordingDir, webcamRel) : null
  const wantWebcam =
    (opts.webcamBubble ?? meta.project.webcamBubble?.enabled ?? true) && webcamPath !== null && existsSync(webcamPath)
  let webcamInfo: { width: number; height: number; fps: number } | null = null
  let bubblePath: BubblePath | null = null
  if (wantWebcam && webcamPath) {
    const probe = probeMediaInfo(ffmpeg, webcamPath)
    webcamInfo = { width: probe.width, height: probe.height, fps: probe.fps > 0 ? probe.fps : inFps }
    const scale = outW / screen.width
    const cx0 = Math.round(style.paddingPx * scale)
    const cy0 = Math.round(style.paddingPx * scale)
    const contentAspect = (outW - 2 * cx0) / (outH - 2 * cy0)
    bubblePath = planWebcamBubble(
      path,
      effectiveZoomSegments(meta),
      {
        ...defaultWebcamBubbleOptions(screen, durationSec, contentAspect, webcamInfo.width / webcamInfo.height),
        ...(vertical ? { viewAspect: 9 / 16 } : {})
      }
    )
  }

  const tmpDir = await mkdtemp(join(tmpdir(), 'punchin-export-'))
  const rawPath = join(tmpDir, 'in.rgba')
  const webcamRawPath = join(tmpDir, 'webcam.rgba')
  try {
    await execFileAsync(
      ffmpeg,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-f', 'rawvideo', '-pix_fmt', 'rgba', rawPath],
      { maxBuffer: 16 * 1024 * 1024 }
    )
    if (wantWebcam && webcamPath) {
      await execFileAsync(
        ffmpeg,
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', webcamPath, '-f', 'rawvideo', '-pix_fmt', 'rgba', webcamRawPath],
        { maxBuffer: 16 * 1024 * 1024 }
      )
    }
    const inFrameSize = screen.width * screen.height * 4
    const inFrames = Math.max(1, Math.floor((await stat(rawPath)).size / inFrameSize))
    const webcamFrameSize = webcamInfo ? webcamInfo.width * webcamInfo.height * 4 : 0
    const webcamFrames = webcamInfo ? Math.max(1, Math.floor((await stat(webcamRawPath)).size / webcamFrameSize)) : 0
    const totalFrames = Math.max(1, Math.round(effectiveDuration * outFps))

    const audioInputs: string[] = [meta.manifest.files.micAudio, meta.manifest.files.systemAudio]
      .filter((f): f is string => !!f)
      .map((f) => join(opts.recordingDir, f))
      .filter((p) => existsSync(p))
    const audioArgs: string[] = []
    for (const p of audioInputs) audioArgs.push('-i', p)
    let mapArgs: string[]
    if (audioInputs.length === 0) {
      mapArgs = ['-map', '0:v']
    } else if (timeline && timeline.cuts.length > 0) {
      // cut each audio track with the same kept ranges, then concat; mix after
      const parts: string[] = []
      const outLabels: string[] = []
      audioInputs.forEach((_, i) => {
        const src = i + 1
        timeline!.kept.forEach((k, ki) => {
          parts.push(
            `[${src}:a]atrim=start=${k.start.toFixed(3)}:end=${k.end.toFixed(3)},asetpts=PTS-STARTPTS[ct${i}_${ki}]`
          )
        })
        parts.push(
          `${timeline!.kept.map((_, ki) => `[ct${i}_${ki}]`).join('')}concat=n=${timeline!.kept.length}:v=0:a=1[ct${i}]`
        )
        outLabels.push(`[ct${i}]`)
      })
      if (outLabels.length === 2) parts.push(`${outLabels.join('')}amix=inputs=2:duration=longest:normalize=0[amix]`)
      const outLabel = outLabels.length === 2 ? '[amix]' : outLabels[0]!
      mapArgs = ['-filter_complex', parts.join(';'), '-map', '0:v', '-map', outLabel, '-c:a', 'aac']
    } else if (audioInputs.length === 2) {
      mapArgs = ['-filter_complex', '[1:a][2:a]amix=inputs=2:duration=longest:normalize=0[a]', '-map', '0:v', '-map', '[a]', '-c:a', 'aac']
    } else {
      mapArgs = ['-map', '0:v', '-map', '1:a', '-c:a', 'aac']
    }

    const encoder = spawn(ffmpeg, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${outW}x${outH}`,
      '-r',
      String(outFps),
      '-i',
      'pipe:0',
      ...audioArgs,
      ...mapArgs,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      opts.outPath
    ])
    let encErr = ''
    encoder.stderr?.on('data', (d: Buffer) => {
      encErr += d.toString()
    })
    encoder.stdin?.on('error', (err: Error) => {
      encErr += `encoder stdin: ${err.message}\n`
    })

    const renderOpts: RenderOptions = {
      screen,
      out: { width: outW, height: outH },
      style,
      spring: defaultSpring(),
      viewAspect: vertical ? 9 / 16 : undefined
    }
    const inBuf = Buffer.alloc(inFrameSize)
    const webcamBuf = webcamInfo ? Buffer.alloc(webcamFrameSize) : null
    const outData = new Uint8ClampedArray(outW * outH * 4)
    const fh = await open(rawPath, 'r')
    const webcamFh = webcamInfo ? await open(webcamRawPath, 'r') : null
    try {
      for (let j = 0; j < totalFrames; j++) {
        const tNew = j / outFps
        const t = timeline ? timeline.toOld(tNew) : tNew
        const inIdx = Math.min(inFrames - 1, Math.floor(t * inFps))
        await fh.read(inBuf, 0, inFrameSize, inIdx * inFrameSize)
        const input: FrameInput = {
          width: screen.width,
          height: screen.height,
          data: new Uint8Array(inBuf.buffer, inBuf.byteOffset, inBuf.byteLength)
        }
        const cursor = cursorStateAt(meta.events.events, t, defaultCursorOptions())
        const caption = wantCaptions ? captionStateAt(meta.project.captions, t) : null
        let webcam: WebcamOverlay | null = null
        if (webcamInfo && webcamBuf && webcamFh && bubblePath) {
          const wIdx = Math.min(webcamFrames - 1, Math.floor(t * webcamInfo.fps))
          await webcamFh.read(webcamBuf, 0, webcamFrameSize, wIdx * webcamFrameSize)
          webcam = {
            input: {
              width: webcamInfo.width,
              height: webcamInfo.height,
              data: new Uint8Array(webcamBuf.buffer, webcamBuf.byteOffset, webcamBuf.byteLength)
            },
            rect: bubbleAt(bubblePath, t)
          }
        }
        renderFrame(input, path, t, cursor, renderOpts, { width: outW, height: outH, data: outData }, caption, webcam)
        const chunk = Buffer.from(outData.buffer, outData.byteOffset, outData.byteLength)
        if (!encoder.stdin!.write(chunk)) {
          await new Promise<void>((res) => encoder.stdin!.once('drain', res))
        }
        opts.onProgress?.(j + 1, totalFrames)
      }
    } finally {
      await fh.close()
      if (webcamFh) await webcamFh.close()
    }
    encoder.stdin!.end()
    const code = await new Promise<number>((res, rej) => {
      encoder.on('error', rej)
      encoder.on('close', (c) => res(c ?? 1))
    })
    if (code !== 0) throw new Error(`ffmpeg encoder failed (exit ${code}): ${encErr}`)

    // SRT next to the MP4, timed on the exported (cut) timeline
    let srtPath: string | null = null
    if (wantCaptions) {
      srtPath = opts.outPath.replace(/\.mp4$/i, '') + '.srt'
      const srt = captionsToSrt(captionSegments, timeline ? timeline.toNew : undefined)
      if (srt.length > 0) await writeFile(srtPath, srt, 'utf8')
      else srtPath = null
    }
    return {
      outPath: opts.outPath,
      frames: totalFrames,
      durationSec: effectiveDuration,
      width: outW,
      height: outH,
      timeSavedSec,
      srtPath
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}
