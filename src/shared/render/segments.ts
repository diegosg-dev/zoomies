/** Frames [start, end) of the finished video. */
export interface Segment {
  start: number
  end: number
}

/** The finished video can be jumped into at least this often. */
export const KEY_SEC = 2
const MIN_SEC = 1.5
const MAX_SEC = 4

/**
 * Split a video into parts that are drawn and encoded side by side. Each part
 * starts with a complete picture, so the parts can be put behind one another.
 * They begin where the recording also has a complete picture if there is one
 * nearby; anywhere else the decoder has to work through earlier frames first.
 *
 * `keyTimes`: moments of complete pictures in the recording, ascending
 * `sourceTime`: moment of the recording that frame j shows, never decreasing
 */
export function planSegments(total: number, fps: number, keyTimes: readonly number[], sourceTime: (j: number) => number): Segment[] {
  const out: Segment[] = []
  const min = Math.round(MIN_SEC * fps)
  const max = Math.round(MAX_SEC * fps)
  let k = 0
  let start = 0
  while (start < total) {
    let end = Math.min(total, start + max)
    if (total - start > max) {
      const from = start + min
      while (k < keyTimes.length && keyTimes[k]! <= sourceTime(from - 1)) k++
      const key = keyTimes[k]
      // the first frame at or after that picture
      if (key !== undefined && key <= sourceTime(end)) {
        let lo = from
        let hi = end
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (sourceTime(mid) >= key) hi = mid
          else lo = mid + 1
        }
        end = lo
      }
      // a crumb at the end is not worth a part of its own
      if (total - end < min) end = total
    }
    out.push({ start, end })
    start = end
  }
  return out
}

/** A lane takes at most this many parts in a row. */
export const MOST_IN_A_ROW = 3

/**
 * Hands out the parts of a video to lanes, a few neighbours at a time. A camera has
 * complete pictures only every few seconds, so a lane that takes every third part
 * decodes everything in between as well, for nothing. Towards the end the runs get
 * shorter, so that no lane is left with much to do while the others have finished.
 */
export function shareOut(count: number, lanes: number): () => { from: number; to: number } | null {
  let next = 0
  return () => {
    if (next >= count) return null
    const from = next
    next += Math.max(1, Math.min(MOST_IN_A_ROW, Math.ceil((count - from) / lanes / 1.5)))
    return { from, to: Math.min(count, next) }
  }
}

/** How many parts are made at the same time. Every one needs an encoder, decoders and pictures in memory. */
export function lanesFor(width: number, height: number, cores: number, memoryGb?: number, software = false): number {
  const pixels = width * height
  let room = pixels <= 3.8e6 ? 3 : 2
  // Low-RAM machines (<=4 GB) and CPU software encoders thrash with too many concurrent lanes
  if (memoryGb !== undefined && memoryGb <= 4) room = Math.min(room, pixels <= 1.2e6 ? 2 : 1)
  if (software) room = Math.min(room, cores <= 4 ? 1 : 2)
  return Math.max(1, Math.min(room, Math.floor(cores / 2)))
}

/** H.264 High with the lowest level that allows this size and speed; players refuse a level that is too high. */
export function avcCodec(width: number, height: number, fps: number, bitrate: number): string {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16)
  // level, blocks per picture, blocks per second, bits per second (High profile)
  const levels: Array<[number, number, number, number]> = [
    [31, 3600, 108000, 17.5e6], [32, 5120, 216000, 25e6], [40, 8192, 245760, 25e6], [42, 8704, 522240, 62.5e6],
    [50, 22080, 589824, 168.75e6], [51, 36864, 983040, 300e6], [52, 36864, 2073600, 300e6]
  ]
  const fit = levels.find(([, picture, speed, bits]) => blocks <= picture && blocks * fps <= speed && bitrate <= bits)
  return `avc1.6400${(fit?.[0] ?? 52).toString(16)}`
}
