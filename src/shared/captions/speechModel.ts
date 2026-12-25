import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export interface SpeechModel {
  file: string
  url: string
  sha256: string
  bytes: number
  /** what the speech program calls this size of model */
  size: string
}

/**
 * Understands about 100 languages and finds the right one by itself. The next
 * smaller model makes clearly more mistakes outside English. Pinned to one
 * revision, so the checksum always fits. License: MIT.
 */
export const SPEECH_MODEL: SpeechModel = {
  file: 'ggml-small-q5_1.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin',
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  bytes: 190085487,
  size: 'small'
}

/**
 * Download the model; called only when the user pressed the button for it. The
 * request carries nothing about the user or the recording. The file gets its
 * final name only after its checksum was right, so a broken download is never used.
 */
export async function downloadModel(model: SpeechModel, to: string, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  if (existsSync(to)) return
  await mkdir(dirname(to), { recursive: true })
  const part = `${to}.part`
  try {
    const res = await fetch(model.url, signal ? { signal } : {}).catch(() => {
      signal?.throwIfAborted()
      throw new Error('the speech model could not be downloaded. Check the internet connection and try again.')
    })
    if (!res.ok || !res.body) throw new Error(`the speech model could not be downloaded (HTTP ${res.status}).`)
    const hash = createHash('sha256')
    let got = 0
    const watch = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk)
        got += chunk.length
        onProgress(Math.min(1, got / model.bytes))
        done(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), watch, createWriteStream(part), signal ? { signal } : {})
    if (hash.digest('hex') !== model.sha256) throw new Error('the speech model arrived damaged. Please try again.')
    await rename(part, to)
  } finally {
    await rm(part, { force: true })
  }
}
