import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Immutable files so replacing a take can be undone without losing audio. */
export async function saveTake(dir: string, bytes: Uint8Array): Promise<string> {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length > 12 * 1024 * 1024 ||
    !Buffer.from(bytes.subarray(0, 4)).equals(Buffer.from('1a45dfa3', 'hex'))
  ) {
    throw new Error('Invalid or oversized voice recording.')
  }
  const file = `narration-${randomUUID()}.webm`
  const path = join(dir, file)
  try {
    await writeFile(path, bytes, { flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true }).catch(() => undefined)
    throw e
  }
  return file
}
