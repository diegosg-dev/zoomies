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
const powerOfDb = (d: number): number => 10 ** ((d + 0.691) / 10) - 1e-14

/** How loud a voice is, block by block, the way ears hear it (ITU-R BS.1770). Fed in pieces of any size, one channel at 48 kHz. */
export class VoiceMeter {
  private powers = new Float64Array(4096)
  private tops = new Float32Array(4096)
  private len = 0
  private sum = 0
  private top = 0
  private n = 0
  // two filters after one another: the head in the way of the sound, and deaf to rumble
  private a1 = 0; private a2 = 0; private b1 = 0; private b2 = 0

  private grow(needed: number): void {
    let cap = this.powers.length
    while (cap < needed) cap *= 2
    const nextP = new Float64Array(cap)
    nextP.set(this.powers.subarray(0, this.len))
    this.powers = nextP
    const nextT = new Float32Array(cap)
    nextT.set(this.tops.subarray(0, this.len))
    this.tops = nextT
  }

  push(samples: Int16Array): void {
    const sampleCount = samples.length
    if (sampleCount === 0) return
    const maxBlocks = this.len + Math.floor((this.n + sampleCount) / BLOCK) + 1
    if (maxBlocks > this.powers.length) this.grow(maxBlocks)
    const inv = 1 / 32768
    const invBlock = 1 / BLOCK
    let a1 = this.a1
    let a2 = this.a2
    let b1 = this.b1
    let b2 = this.b2
    let sum = this.sum
    let top = this.top
    let n = this.n
    let len = this.len
    const powers = this.powers
    const tops = this.tops
    for (let i = 0; i < sampleCount; i++) {
      const x = samples[i]! * inv
      const s = x + 1.69065929318241 * a1 - 0.73248077421585 * a2
      const y = 1.53512485958697 * s - 2.69169618940638 * a1 + 1.19839281085285 * a2
      a2 = a1
      a1 = s
      const r = y + 1.99004745483398 * b1 - 0.99007225036621 * b2
      const z = r - 2 * b1 + b2
      b2 = b1
      b1 = r
      sum += z * z
      const height = x < 0 ? -x : x
      if (height > top) top = height
      if (++n === BLOCK) {
        powers[len] = sum * invBlock
        tops[len] = top
        len++
        sum = 0
        top = 0
        n = 0
      }
    }
    this.a1 = a1
    this.a2 = a2
    this.b1 = b1
    this.b2 = b2
    this.sum = sum
    this.top = top
    this.n = n
    this.len = len
  }

  private close(): void {
    if (this.len >= this.powers.length) this.grow(this.len + 1)
    this.powers[this.len] = this.sum / this.n
    this.tops[this.len] = this.top
    this.len++
    this.sum = this.top = this.n = 0
  }

  result(): VoiceLevels {
    if (this.n > 0) this.close()
    return { power: this.powers.slice(0, this.len), peak: this.tops.slice(0, this.len) }
  }
}

export interface VoiceLevels {
  /** as heard, per block */
  power: Float64Array
  /** highest sample per block, 0..1 */
  peak: Float32Array
}

/** Average over `half` blocks to both sides (unboxed fast path; reuses caller buffers when supplied). */
function aroundDense(power: Float64Array, half: number, out?: Float64Array, prefix?: Float64Array): Float64Array {
  const n = power.length
  const sum = prefix && prefix.length >= n + 1 ? prefix : new Float64Array(n + 1)
  sum[0] = 0
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc += power[i]!
    sum[i + 1] = acc
  }
  const dst = out && out.length === n ? out : new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const from = i > half ? i - half : 0
    const to = i + half + 1 < n ? i + half + 1 : n
    dst[i] = (sum[to]! - sum[from]!) / (to - from)
  }
  return dst
}

/** Average over `half` blocks to both sides; only where `counts`. NaN where too little counts (unboxed Float64Array). */
function aroundMasked(power: Float64Array, half: number, counts: Uint8Array, least: number, out?: Float64Array, prefix?: Float64Array): Float64Array {
  const n = power.length
  const sum = prefix && prefix.length >= n + 1 ? prefix : new Float64Array(n + 1)
  const many = new Int32Array(n + 1)
  sum[0] = 0
  let sAcc = 0
  let mAcc = 0
  for (let i = 0; i < n; i++) {
    const c = counts[i]!
    if (c) {
      sAcc += power[i]!
      mAcc++
    }
    sum[i + 1] = sAcc
    many[i + 1] = mAcc
  }
  const dst = out && out.length === n ? out : new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const from = i > half ? i - half : 0
    const to = i + half + 1 < n ? i + half + 1 : n
    const count = many[to]! - many[from]!
    dst[i] = count >= least ? (sum[to]! - sum[from]!) / count : NaN
  }
  return dst
}

const ABS_GATE_POWER = powerOfDb(-70)

/** Loudness in LUFS only (no speech mask allocation, zero per-block Math.log10 calls). */
function voiceLufs(power: Float64Array, scratch?: Float64Array, prefix?: Float64Array): number {
  const near = aroundDense(power, Math.round(0.2 * PER_SEC), scratch, prefix)
  const n = near.length
  let sum1 = 0
  let cnt1 = 0
  for (let i = 0; i < n; i++) {
    const p = near[i]!
    if (p > ABS_GATE_POWER) { sum1 += p; cnt1++ }
  }
  if (cnt1 === 0) return -Infinity
  const relGatePower = (sum1 / cnt1 + 1e-14) * 0.1 - 1e-14
  let sum2 = 0
  let cnt2 = 0
  for (let i = 0; i < n; i++) {
    const p = near[i]!
    if (p > relGatePower) { sum2 += p; cnt2++ }
  }
  return cnt2 > 0 ? db(sum2 / cnt2) : -Infinity
}

/** Loudness in LUFS of what is said, and which blocks belong to it. Pauses do not count. */
export function voiceOf({ power }: VoiceLevels, scratch?: Float64Array, prefix?: Float64Array): { lufs: number; speech: Uint8Array } {
  const lufs = voiceLufs(power, scratch, prefix)
  const now = aroundDense(power, Math.round(0.04 * PER_SEC), scratch, prefix)
  const speech = new Uint8Array(now.length)
  if (lufs > -Infinity) {
    const gatePower = powerOfDb(lufs - 15)
    for (let i = 0; i < now.length; i++) speech[i] = now[i]! > gatePower ? 1 : 0
  }
  return { lufs, speech }
}

/** What can be heard between the words: this far below the voice, it cannot. */
const HEARD_DB = 42
const TAKEN_DB = 4
const TAKEN_RATIO = 10 ** (TAKEN_DB / 10)
/** a laugh or a cough here and there is no noise */
const NOISY_SHARE = 0.2

/**
 * Whether something disturbs between the words. Taking noise away also takes a little of every laugh, so it is
 * only done when there is some. `cleaned` says where nobody speaks, however loud the noise is.
 */
export function isNoisy(recorded: VoiceLevels, cleaned: VoiceLevels): boolean {
  const n = Math.max(recorded.power.length, cleaned.power.length)
  const prefix = new Float64Array(n + 1)
  const lufs = voiceLufs(cleaned.power, undefined, prefix)
  if (!(lufs > SILENT_LUFS)) return false
  const half = Math.round(0.1 * PER_SEC)
  const before = aroundDense(recorded.power, half, undefined, prefix)
  const after = aroundDense(cleaned.power, half, undefined, prefix)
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
  const speechPower = powerOfDb(lufs - 15)
  const heardPower = powerOfDb(lufs - HEARD_DB)
  let pause = 0
  let heard = 0
  for (let i = on; i < off; i++) {
    const a = after[i] ?? 0
    if (a > speechPower) continue
    pause++
    const b = before[i]!
    if (b > heardPower && (b + 1e-14) > (a + 1e-14) * TAKEN_RATIO) heard++
  }
  return pause > 0.5 * PER_SEC && heard / pause > NOISY_SHARE
}

/** How much a voice has to be raised for the noise filter, which takes a very quiet one for noise. dB */
export const raiseForCleaning = (levels: VoiceLevels): number => {
  const lufs = voiceLufs(levels.power)
  return lufs > SILENT_LUFS ? Math.min(MOST_GAIN_DB, Math.max(0, -25 - lufs)) : 0
}

/** The gain at the middle of each block, so that the voice is evenly loud and never clips. */
export function evenGains(levels: VoiceLevels): Float64Array {
  const { peak } = levels
  const n = peak.length
  if (n === 0) return new Float64Array(0)
  const prefix = new Float64Array(n + 1)
  const scratch = new Float64Array(n)
  const whole = voiceLufs(levels.power, scratch, prefix)
  if (!(whole > SILENT_LUFS)) return new Float64Array(n).fill(1)
  // a clap or a knock on the table says nothing about how loud somebody speaks
  const most = 10 ** ((whole + MOST_ABOVE_DB) / 10)
  const power = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const p = levels.power[i]!
    power[i] = p < most ? p : most
  }
  const { lufs, speech } = voiceOf({ power, peak }, scratch, prefix)

  // ---------- quiet sentences up, loud ones down; in between it goes over from one to the other ----------
  const local = aroundMasked(power, Math.round(AROUND_SEC * PER_SEC), speech, LEAST_VOICE_SEC * PER_SEC, scratch, prefix)
  const change = new Float64Array(n)
  let last = -1
  for (let i = 0; i < n; i++) {
    const p = local[i]!
    if (Number.isNaN(p)) continue
    const v = Math.max(-MOST_EVENED_DB, Math.min(MOST_EVENED_DB, (lufs - db(p)) * EVENED))
    const from = last < 0 ? v : change[last]!
    const span = i - last
    for (let k = last + 1; k < i; k++) change[k] = from + ((v - from) * (k - last)) / span
    change[i] = v
    last = i
  }
  if (last >= 0) change.fill(change[last]!, last + 1)
  const evened = aroundDense(change, Math.round(0.25 * PER_SEC), scratch, prefix)

  // ---------- then all of it to the right loudness ----------
  const scaled = change
  for (let i = 0; i < n; i++) {
    const g = gainOf(evened[i]!)
    scaled[i] = power[i]! * g * g
  }
  const after = voiceLufs(scaled, power, prefix)
  const all = Math.min(MOST_GAIN_DB, TARGET_LUFS - BOTH_SIDES_DB - after)

  // ---------- and no peak through the ceiling: every average below only holds what all its blocks allow ----------
  const allowed = scaled
  for (let i = 0; i < n; i++) {
    const pk = peak[i]!
    const ceil = CEILING / (pk > 1e-6 ? pk : 1e-6)
    const g = gainOf(all + evened[i]!)
    allowed[i] = g < ceil ? g : ceil
  }
  const lowest = power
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
  return aroundDense(lowest, 2, evened, prefix)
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
  const tail = Math.ceil((last + 0.5) * BLOCK - 0.5 - from)
  const bulkEnd = Math.min(len, Math.max(i, tail))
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
