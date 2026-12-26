/**
 * Makes a voice as loud as in other videos, and evenly so. All of it is one gain that changes slowly over time,
 * decided from how loud every 10 ms of the recording are. Pure decisions, so that preview and export hear the same.
 */

export const VOICE_RATE = 48000
/** samples of one block, 10 ms */
export const BLOCK = 480
const PER_SEC = VOICE_RATE / BLOCK

/** LUFS on both loudspeakers: where talks and podcasts are, and video sites leave it alone */
export const TARGET_LUFS = -16
/** one channel is measured, but heard from two loudspeakers */
const BOTH_SIDES_DB = 3.01
/** below this there is no voice, only a microphone that is switched on */
const SILENT_LUFS = -65
const MOST_GAIN_DB = 32
/** louder than this is brought down, as a part of full scale */
const CEILING = 0.84

/** somebody who moves away from the microphone comes back this much of the way, and never further than this */
const EVENED = 0.65
const MOST_EVENED_DB = 8
/** loudness counts over this long: words may stay louder than others, sentences should not */
const AROUND_SEC = 1.5
const LEAST_VOICE_SEC = 0.3
const MOST_ABOVE_DB = 8

/** What is done to the microphone. */
export interface VoiceWish {
  clean: boolean
  even: boolean
}

/** Both are on unless switched off. */
export const voiceWish = (audio?: { clean?: boolean; even?: boolean }): VoiceWish => ({ clean: audio?.clean !== false, even: audio?.even !== false })

const db = (power: number): number => 10 * Math.log10(power + 1e-14) - 0.691
const gainOf = (decibel: number): number => 10 ** (decibel / 20)

/** How loud a voice is, block by block, the way ears hear it (ITU-R BS.1770). Fed in pieces of any size, one channel at 48 kHz. */
export class VoiceMeter {
  private readonly powers: number[] = []
  private readonly tops: number[] = []
  private sum = 0
  private top = 0
  private n = 0
  // two filters after one another: the head in the way of the sound, and deaf to rumble
  private a1 = 0; private a2 = 0; private b1 = 0; private b2 = 0

  push(samples: Int16Array): void {
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i]! / 32768
      const s = x + 1.69065929318241 * this.a1 - 0.73248077421585 * this.a2
      const y = 1.53512485958697 * s - 2.69169618940638 * this.a1 + 1.19839281085285 * this.a2
      this.a2 = this.a1
      this.a1 = s
      const r = y + 1.99004745483398 * this.b1 - 0.99007225036621 * this.b2
      const z = r - 2 * this.b1 + this.b2
      this.b2 = this.b1
      this.b1 = r
      this.sum += z * z
      const height = x < 0 ? -x : x
      if (height > this.top) this.top = height
      if (++this.n === BLOCK) this.close()
    }
  }

  private close(): void {
    this.powers.push(this.sum / this.n)
    this.tops.push(this.top)
    this.sum = this.top = this.n = 0
  }

  result(): VoiceLevels {
    if (this.n > 0) this.close()
    return { power: Float64Array.from(this.powers), peak: Float32Array.from(this.tops) }
  }
}

export interface VoiceLevels {
  /** as heard, per block */
  power: Float64Array
  /** highest sample per block, 0..1 */
  peak: Float32Array
}

/** Average over `half` blocks to both sides (unboxed fast path when every block counts). */
function aroundDense(power: Float64Array, half: number): Float64Array {
  const n = power.length
  const sum = new Float64Array(n + 1)
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc += power[i]!
    sum[i + 1] = acc
  }
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const from = i > half ? i - half : 0
    const to = i + half + 1 < n ? i + half + 1 : n
    out[i] = (sum[to]! - sum[from]!) / (to - from)
  }
  return out
}

/** Average over `half` blocks to both sides; only where `counts`. Null where too little counts. */
function aroundMasked(power: Float64Array, half: number, counts: Uint8Array, least: number): Array<number | null> {
  const n = power.length
  const sum = new Float64Array(n + 1)
  const many = new Float64Array(n + 1)
  let sAcc = 0
  let mAcc = 0
  for (let i = 0; i < n; i++) {
    const c = counts[i]!
    sAcc += power[i]! * c
    mAcc += c
    sum[i + 1] = sAcc
    many[i + 1] = mAcc
  }
  const out = new Array<number | null>(n)
  for (let i = 0; i < n; i++) {
    const from = i > half ? i - half : 0
    const to = i + half + 1 < n ? i + half + 1 : n
    const count = many[to]! - many[from]!
    out[i] = count >= least ? (sum[to]! - sum[from]!) / count : null
  }
  return out
}

/** Loudness in LUFS of what is said, and which blocks belong to it. Pauses do not count. */
export function voiceOf({ power }: VoiceLevels): { lufs: number; speech: Uint8Array } {
  const near = aroundDense(power, Math.round(0.2 * PER_SEC))
  const meanAbove = (floor: number): number => {
    let sum = 0
    let n = 0
    for (let i = 0; i < near.length; i++) {
      const p = near[i]!
      if (db(p) > floor) { sum += p; n++ }
    }
    return n > 0 ? db(sum / n) : -Infinity
  }
  const lufs = meanAbove(meanAbove(-70) - 10)
  const now = aroundDense(power, Math.round(0.04 * PER_SEC))
  const gate = lufs - 15
  const speech = new Uint8Array(now.length)
  for (let i = 0; i < now.length; i++) speech[i] = db(now[i]!) > gate ? 1 : 0
  return { lufs, speech }
}

/** What can be heard between the words: this far below the voice, it cannot. */
const HEARD_DB = 42
const TAKEN_DB = 4
/** a laugh or a cough here and there is no noise */
const NOISY_SHARE = 0.2

/**
 * Whether something disturbs between the words. Taking noise away also takes a little of every laugh, so it is
 * only done when there is some. `cleaned` says where nobody speaks, however loud the noise is.
 */
export function isNoisy(recorded: VoiceLevels, cleaned: VoiceLevels): boolean {
  const { lufs } = voiceOf(cleaned)
  if (!(lufs > SILENT_LUFS)) return false
  const half = Math.round(0.1 * PER_SEC)
  const before = aroundDense(recorded.power, half)
  const after = aroundDense(cleaned.power, half)
  // before the microphone was on, and after it, there is nothing at all
  const rp = recorded.power
  let on = -1
  for (let i = 0; i < rp.length; i++) {
    if (rp[i]! > 1e-12) { on = i; break }
  }
  if (on < 0) return false
  let off = 0
  for (let i = rp.length - 1; i >= on; i--) {
    if (rp[i]! > 1e-12) { off = i + 1; break }
  }
  const speechGate = lufs - 15
  const heardGate = lufs - HEARD_DB
  let pause = 0
  let heard = 0
  for (let i = on; i < off; i++) {
    const is = db(after[i] ?? 0)
    if (is > speechGate) continue
    pause++
    const was = db(before[i]!)
    // the soft end of a word can be heard as well, but it is still there after cleaning
    if (was > heardGate && was > is + TAKEN_DB) heard++
  }
  return pause > 0.5 * PER_SEC && heard / pause > NOISY_SHARE
}

/** How much a voice has to be raised for the noise filter, which takes a very quiet one for noise. dB */
export const raiseForCleaning = (levels: VoiceLevels): number => {
  const { lufs } = voiceOf(levels)
  return lufs > SILENT_LUFS ? Math.min(MOST_GAIN_DB, Math.max(0, -25 - lufs)) : 0
}

/** Averages over `half` blocks to both sides. */
const smooth = (v: Float64Array, half: number): Float64Array => aroundDense(v, half)

/** The gain at the middle of each block, so that the voice is evenly loud and never clips. */
export function evenGains(levels: VoiceLevels): Float64Array {
  const { peak } = levels
  const n = peak.length
  const whole = voiceOf(levels).lufs
  if (!(whole > SILENT_LUFS)) return new Float64Array(n).fill(1)
  // a clap or a knock on the table says nothing about how loud somebody speaks
  const most = 10 ** ((whole + MOST_ABOVE_DB) / 10)
  const power = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = levels.power[i]!
    power[i] = p < most ? p : most
  }
  const { lufs, speech } = voiceOf({ power, peak })

  // ---------- quiet sentences up, loud ones down; in between it goes over from one to the other ----------
  const local = aroundMasked(power, Math.round(AROUND_SEC * PER_SEC), speech, LEAST_VOICE_SEC * PER_SEC)
  const change = new Float64Array(n)
  let last = -1
  for (let i = 0; i < n; i++) {
    const p = local[i]
    if (p === null) continue
    const v = Math.max(-MOST_EVENED_DB, Math.min(MOST_EVENED_DB, (lufs - db(p!)) * EVENED))
    const from = last < 0 ? v : change[last]!
    const span = i - last
    for (let k = last + 1; k < i; k++) change[k] = from + ((v - from) * (k - last)) / span
    change[i] = v
    last = i
  }
  if (last >= 0) change.fill(change[last]!, last + 1)
  const evened = smooth(change, Math.round(0.25 * PER_SEC))

  // ---------- then all of it to the right loudness ----------
  const scaled = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const g = gainOf(evened[i]!)
    scaled[i] = power[i]! * g * g
  }
  const after = voiceOf({ power: scaled, peak }).lufs
  const all = Math.min(MOST_GAIN_DB, TARGET_LUFS - BOTH_SIDES_DB - after)

  // ---------- and no peak through the ceiling: every average below only holds what all its blocks allow ----------
  const allowed = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const pk = peak[i]!
    const ceil = CEILING / (pk > 1e-6 ? pk : 1e-6)
    const g = gainOf(all + evened[i]!)
    allowed[i] = g < ceil ? g : ceil
  }
  const lowest = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let least = Infinity
    const from = i > 3 ? i - 3 : 0
    const to = i + 3 < n ? i + 3 : n - 1
    for (let k = from; k <= to; k++) {
      const v = allowed[k]!
      if (v < least) least = v
    }
    lowest[i] = least
  }
  return smooth(lowest, 2)
}

/** Applies the gains to 16-bit samples that begin at sample `from`; in between the blocks they go over smoothly. */
export function applyGains(samples: Int16Array, from: number, gains: Float64Array): void {
  const len = samples.length
  if (len === 0 || gains.length === 0) return
  const last = gains.length - 1
  const invBlock = 1 / BLOCK
  let i = 0
  // Leading edge where `at < 0`
  const g0Edge = gains[0]!
  while (i < len) {
    const at = (from + i + 0.5) * invBlock - 0.5
    if (at >= 0) break
    const v = Math.floor(samples[i]! * g0Edge + 0.5)
    samples[i] = v < -32768 ? -32768 : v > 32767 ? 32767 : v
    i++
  }
  // Bulk interior: step block-by-block with precomputed linear slope (zero floor/min/max per sample!)
  const lastSampleBeforeTail = Math.floor((last + 0.5) * BLOCK - 0.5 - from)
  const bulkEnd = Math.min(len, Math.max(i, lastSampleBeforeTail))
  while (i < bulkEnd) {
    const at = (from + i + 0.5) * invBlock - 0.5
    const k = at | 0
    const g0 = gains[k]!
    const dg = (gains[k + 1]! - g0) * invBlock
    let g = g0 + (gains[k + 1]! - g0) * (at - k)
    const blockEnd = Math.min(bulkEnd, Math.ceil((k + 1 + 0.5) * BLOCK - 0.5 - from))
    const stop = blockEnd > i ? blockEnd : i + 1
    for (; i < stop; i++) {
      const v = Math.floor(samples[i]! * g + 0.5)
      samples[i] = v < -32768 ? -32768 : v > 32767 ? 32767 : v
      g += dg
    }
  }
  // Trailing edge where `at >= last`
  const gLast = gains[last]!
  for (; i < len; i++) {
    const v = Math.floor(samples[i]! * gLast + 0.5)
    samples[i] = v < -32768 ? -32768 : v > 32767 ? 32767 : v
  }
}
