import { watchFirstPicture } from './firstPicture'
import { loudness } from '../shared/audio/loudness'
import type { EngineBridge, EngineSink, StartedTracks, TrackName, TrackRequest } from '../shared/engineApi'

/**
 * Records microphone, webcam and system audio, each to its own file. Data goes
 * to disk every second, so a crash costs at most the last second.
 */

interface Running {
  stop(): void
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

/** Brings pieces to disk in their order. One that fails is reported at the end and does not keep back the others. */
function writer(bridge: EngineBridge) {
  let queue: Promise<void> = Promise.resolve()
  let failed: Error | null = null
  return {
    add(sink: EngineSink | Promise<EngineSink>, data: Blob): void {
      if (data.size === 0) return
      queue = queue
        .then(async () => bridge.write(await sink, new Uint8Array(await data.arrayBuffer())))
        .catch((e: unknown) => void (failed ??= e instanceof Error ? e : new Error(String(e))))
    },
    async done(): Promise<void> {
      await queue
      if (failed) throw failed
    }
  }
}

/** a camera recorder that delivers nothing for this long has died */
const DEAD_MS = 5000
/** the first picture has always arrived when the recorder reports its start; this is only for a camera that hangs */
const PICTURE_MS = 500
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * The camera is encoded on the graphics chip, next to the screen and whatever
 * else the computer is doing. On a very busy one it was seen to stop after a
 * while, without a word, and the face stood still for the rest of the video.
 * So it is watched, and started again in a new file if that happens.
 */
async function beginCamera(bridge: EngineBridge, stream: MediaStream, options: MediaRecorderOptions, ticksMinusWallMs: number): Promise<number> {
  const writes = writer(bridge)
  let recorder: MediaRecorder
  let wanted = true
  let heard = 0
  let finish!: () => void
  const finished = new Promise<void>((res) => (finish = res)).then(() => writes.done())
  finished.catch(() => undefined) // reported by stopTracks
  const record = (first: boolean): Promise<number> => {
    const r = new MediaRecorder(stream, options)
    const picture = watchFirstPicture(stream.getVideoTracks()[0]!, wallClock, () => wallClock() + ticksMinusWallMs)
    recorder = r
    heard = performance.now()
    const started = new Promise<number>((res, rej) => {
      r.onstart = () => {
        const now = wallClock()
        // the picture came before this event, which waits for the encoder
        void Promise.race([picture.taken, wait(PICTURE_MS).then(() => null)]).then((taken) => {
          picture.stop()
          res(taken ?? now)
        })
      }
      r.onerror = () => rej(new Error('recording could not start'))
      r.ondataavailable = (e) => {
        if (e.data.size > 0 && recorder === r) heard = performance.now()
        // a later file has the time of its first picture in its name
        writes.add(first ? { track: 'webcam' } : started.then((at) => ({ track: 'webcam', from: Math.round(at) })), e.data)
      }
      r.onstop = () => {
        if (!wanted) finish()
        else if (recorder === r) heard = -Infinity // the watch below starts it again
      }
      picture.begin()
      r.start(CHUNK_MS)
    })
    return started.catch((e: unknown) => {
      picture.stop()
      throw e
    })
  }
  let watch: ReturnType<typeof setInterval> | undefined
  const look = (): void => {
    const live = stream.getVideoTracks().some((t) => t.readyState === 'live')
    if (!live || performance.now() - heard < DEAD_MS) return
    console.error('the camera recorder stopped and is started again')
    const dead = recorder
    record(false).catch(() => undefined)
    if (dead.state !== 'inactive') dead.stop() // what it still has goes to its own file
  }
  running.push({
    streams: [stream],
    finished,
    stop() {
      wanted = false
      clearInterval(watch)
      if (recorder.state === 'inactive') finish()
      else recorder.stop()
    }
  })
  const startedAt = await record(true)
  if (wanted) watch = setInterval(look, CHUNK_MS)
  return startedAt
}

async function begin(
  bridge: EngineBridge,
  track: Exclude<TrackName, 'webcam'>,
  stream: MediaStream,
  mimeType: string,
  bits: Pick<MediaRecorderOptions, 'audioBitsPerSecond'>
): Promise<number> {
  const recorder = new MediaRecorder(stream, { mimeType, ...bits })
  const writes = writer(bridge)
  recorder.ondataavailable = (e) => writes.add({ track }, e.data)
  const finished = new Promise<void>((res) => (recorder.onstop = () => res())).then(() => writes.done())
  finished.catch(() => undefined) // reported by stopTracks
  const started = new Promise<number>((res, rej) => {
    recorder.onstart = () => res(wallClock())
    recorder.onerror = () => rej(new Error('recording could not start'))
  })
  running.push({ stop: () => recorder.state !== 'inactive' && recorder.stop(), streams: [stream], finished })
  const asked = wallClock()
  recorder.start(CHUNK_MS)
  await started
  // Sound is recorded from the moment of asking; the event only reports it later.
  return asked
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
    const lowSpec = (navigator.hardwareConcurrency || 4) <= 4 || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4
    if (req.webcam !== null) {
      // the face can fill the whole video, so it is recorded as large as that (720p on low-spec PCs)
      open.webcam = await mediaDevices
        .getUserMedia({ video: { ...pick(req.webcam), width: { ideal: lowSpec ? 1280 : 1920 }, height: { ideal: lowSpec ? 720 : 1080 }, frameRate: { ideal: 30 } } })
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
      // a complete picture every two seconds, like the screen: without being asked, Chromium writes one only
      // every three to seven, and every cut and jump has to work through all the pictures since then
      const options: MediaRecorderOptions & { videoKeyFrameIntervalDuration: number } = { mimeType: type, videoBitsPerSecond: lowSpec ? 6_000_000 : 12_000_000, videoKeyFrameIntervalDuration: 2000 }
      started.webcam = await beginCamera(bridge, open.webcam, options, req.ticksMinusWallMs)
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
  for (const r of list) r.stop()
  // always release the devices, or the webcam light would stay on
  const results = await Promise.allSettled(list.map((r) => r.finished))
  for (const r of list) for (const s of r.streams) s.getTracks().forEach((t) => t.stop())
  for (const r of results) if (r.status === 'rejected') throw r.reason
}
