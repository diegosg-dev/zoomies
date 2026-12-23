import { loudness } from '../shared/audio/loudness'
import type { EngineBridge, StartedTracks, TrackName, TrackRequest } from '../shared/engineApi'

/**
 * Records microphone, webcam and system audio, each to its own file. Data goes
 * to disk every second, so a crash costs at most the last second.
 */

interface Running {
  recorder: MediaRecorder
  streams: MediaStream[]
  /** resolves when the last piece is on disk */
  finished: Promise<void>
}

let running: Running[] = []
let stopMeter: (() => void) | null = null
const LEVEL_MS = 80

/** Report how loud the microphone is, so the user sees at once when it is not picking anything up. */
function meter(bridge: EngineBridge, stream: MediaStream): () => void {
  const audio = new AudioContext()
  const analyser = audio.createAnalyser()
  analyser.fftSize = 1024
  audio.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    bridge.level(loudness(samples))
  }, LEVEL_MS)
  return () => {
    clearInterval(timer)
    void audio.close().catch(() => undefined)
  }
}
const CHUNK_MS = 1000

const wallClock = (): number => performance.timeOrigin + performance.now()

const firstSupported = (types: string[]): string => types.find((t) => MediaRecorder.isTypeSupported(t)) ?? ''

/** Say what is wrong and what to do about it, instead of "NotFoundError". */
function explain(what: string, err: unknown): Error {
  const name = err instanceof DOMException ? err.name : ''
  const why =
    name === 'NotFoundError' || name === 'OverconstrainedError'
      ? 'was not found. Connect it, or turn it off and record without it.'
      : name === 'NotAllowedError'
        ? 'is blocked. Allow desktop apps to use it in Windows Settings > Privacy & security.'
        : name === 'NotReadableError'
          ? 'is being used by another program. Close that program and try again.'
          : `could not be started (${err instanceof Error ? err.message : String(err)}).`
  return new Error(`${what} ${why}`)
}

async function begin(
  bridge: EngineBridge,
  track: TrackName,
  stream: MediaStream,
  mimeType: string,
  bits: Pick<MediaRecorderOptions, 'audioBitsPerSecond' | 'videoBitsPerSecond'>
): Promise<number> {
  const recorder = new MediaRecorder(stream, { mimeType, ...bits })
  let writes: Promise<void> = Promise.resolve()
  recorder.ondataavailable = (e) => {
    writes = writes.then(async () => {
      if (e.data.size > 0) await bridge.write({ track }, new Uint8Array(await e.data.arrayBuffer()))
    })
  }
  const finished = new Promise<void>((res, rej) => {
    recorder.onstop = () => writes.then(res, rej)
  })
  finished.catch(() => undefined) // reported by stopTracks
  const started = new Promise<number>((res, rej) => {
    recorder.onstart = () => res(wallClock())
    recorder.onerror = () => rej(new Error('recording could not start'))
  })
  running.push({ recorder, streams: [stream], finished })
  const asked = wallClock()
  recorder.start(CHUNK_MS)
  const reported = await started
  // Sound is recorded from the moment of asking; the event only reports it
  // later. The first webcam picture, on the other hand, comes with the event.
  return track === 'webcam' ? reported : asked
}

export async function startTracks(bridge: EngineBridge, req: TrackRequest): Promise<StartedTracks> {
  await stopTracks()
  const { mediaDevices } = navigator
  const open: Partial<Record<TrackName, MediaStream>> = {}
  const pick = (id: string): { deviceId?: ConstrainDOMString } => (id === 'default' ? {} : { deviceId: { exact: id } })
  const audioType = firstSupported(['audio/webm;codecs=opus'])
  try {
    if (req.mic !== null) {
      open.mic = await mediaDevices
        .getUserMedia({ audio: { ...pick(req.mic), echoCancellation: false, noiseSuppression: true, autoGainControl: true } })
        .catch((e) => Promise.reject(explain('The microphone', e)))
    }
    if (req.webcam !== null) {
      open.webcam = await mediaDevices
        .getUserMedia({ video: { ...pick(req.webcam), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } })
        .catch((e) => Promise.reject(explain('The webcam', e)))
    }
    if (req.systemAudio) {
      const both = await mediaDevices
        .getDisplayMedia({ video: { frameRate: 1 }, audio: true })
        .catch((e) => Promise.reject(explain('System audio', e)))
      if (both.getAudioTracks().length === 0) {
        both.getTracks().forEach((t) => t.stop())
        throw new Error('System audio is not available on this computer. Turn it off and record without it.')
      }
      open.systemAudio = both
    }

    const started: StartedTracks = {}
    if (open.mic) started.mic = await begin(bridge, 'mic', open.mic, audioType, { audioBitsPerSecond: 192_000 })
    if (open.systemAudio) {
      // Chromium only hands out system audio together with a picture; record the sound alone
      const sound = new MediaStream(open.systemAudio.getAudioTracks())
      started.systemAudio = await begin(bridge, 'systemAudio', sound, audioType, { audioBitsPerSecond: 256_000 })
      running[running.length - 1]!.streams.push(open.systemAudio)
    }
    if (open.webcam) {
      const type = firstSupported(['video/x-matroska;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8'])
      started.webcam = await begin(bridge, 'webcam', open.webcam, type, { videoBitsPerSecond: 8_000_000 })
    }
    if (open.mic) stopMeter = meter(bridge, open.mic)
    return started
  } catch (e) {
    for (const s of Object.values(open)) s.getTracks().forEach((t) => t.stop())
    await stopTracks().catch(() => undefined)
    throw e
  }
}

export async function stopTracks(): Promise<void> {
  stopMeter?.()
  stopMeter = null
  const list = running
  running = []
  for (const r of list) if (r.recorder.state !== 'inactive') r.recorder.stop()
  // always release the devices, or the webcam light would stay on
  const results = await Promise.allSettled(list.map((r) => r.finished))
  for (const r of list) for (const s of r.streams) s.getTracks().forEach((t) => t.stop())
  for (const r of results) if (r.status === 'rejected') throw r.reason
}
