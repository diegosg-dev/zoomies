import { readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The camera is one file, unless its recorder died on the way and was started
 * again. Then every start has a file of its own, with the wall clock of its
 * first picture in the name.
 */
export interface CameraPiece {
  file: string
  startedAtMs: number
}

export const cameraPiece = (startedAtMs: number): string => `webcam.part.${startedAtMs}.mkv`
const PIECE = /^webcam\.part\.(\d{10,16})\.mkv$/
const LIST = 'webcam.join.txt'

/** All files of the camera, and those of them that contain a picture, in order. */
export async function cameraPieces(dir: string, first: CameraPiece, usable: (path: string) => boolean): Promise<{ files: string[]; pieces: CameraPiece[] }> {
  const later = (await readdir(dir)).flatMap((file) => {
    const m = PIECE.exec(file)
    return m ? [{ file, startedAtMs: Number(m[1]) }] : []
  })
  const all = [first, ...later.sort((a, b) => a.startedAtMs - b.startedAtMs)].filter((p) => existsSync(join(dir, p.file)))
  return { files: [...all.map((p) => join(dir, p.file)), ...(later.length > 0 ? [join(dir, LIST)] : [])], pieces: all.filter((p) => usable(join(dir, p.file))) }
}

/** FFmpeg's input for them: one after the other, each at the time it was recorded. */
export async function cameraInput(dir: string, pieces: CameraPiece[]): Promise<string[]> {
  if (pieces.length === 1) return ['-i', join(dir, pieces[0]!.file)]
  const lines = pieces.flatMap((p, i) => {
    const next = pieces[i + 1]
    return [`file ${p.file}`, ...(next ? [`duration ${((next.startedAtMs - p.startedAtMs) / 1000).toFixed(3)}`] : [])]
  })
  await writeFile(join(dir, LIST), ['ffconcat version 1.0', ...lines, ''].join('\n'), 'utf8')
  return ['-f', 'concat', '-i', join(dir, LIST)]
}
