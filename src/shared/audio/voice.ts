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

/** Average over `half` blocks to both sides; only where `counts`, if given. Null where too little counts. */
function around(power: Float64Array, half: number, counts?: Uint8Array, least = 1): Array<number | null> {
  const n = power.length
  const sum = new Float64Array(n + 1)
  const many = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const c = counts ? counts[i]! : 1
    sum[i + 1] = sum[i]! + power[i]! * c
    many[i + 1] = many[i]! + c
  }
  return Array.from({ length: n }, (_, i) => {
    const [from, to] = [Math.max(0, i - half), Math.min(n, i + half + 1)]
    const count = many[to]! - many[from]!
    return count >= least ? (sum[to]! - sum[from]!) / count : null
  })
}

/** Loudness in LUFS of what is said, and which blocks belong to it. Pauses do not count. */
export function voiceOf({ power }: VoiceLevels): { lufs: number; speech: Uint8Array } {
  const near = around(power, Math.round(0.2 * PER_SEC)) as number[]
  const meanAbove = (floor: number): number => {
    let [sum, n] = [0, 0]
    for (const p of near) if (db(p) > floor) { sum += p; n++ }
    return n > 0 ? db(sum / n) : -Infinity
  }
  const lufs = meanAbove(meanAbove(-70) - 10)
  const now = around(power, Math.round(0.04 * PER_SEC)) as number[]
  return { lufs, speech: Uint8Array.from(now, (p) => (db(p) > lufs - 15 ? 1 : 0)) }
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
  const before = around(recorded.power, half) as number[]
  const after = around(cleaned.power, half) as number[]
  // before the microphone was on, and after it, there is nothing at all
  const on = recorded.power.findIndex((p) => p > 1e-12)
  const off = recorded.power.length - [...recorded.power].reverse().findIndex((p) => p > 1e-12)
  let [pause, heard] = [0, 0]
  for (let i = on; i < off; i++) {
    const [was, is] = [db(before[i]!), db(after[i] ?? 0)]
    if (is > lufs - 15) continue
    pause++
    // the soft end of a word can be heard as well, but it is still there after cleaning
    if (was > lufs - HEARD_DB && was > is + TAKEN_DB) heard++
  }
  return pause > 0.5 * PER_SEC && heard / pause > NOISY_SHARE
}

/** How much a voice has to be raised for the noise filter, which takes a very quiet one for noise. dB */
export const raiseForCleaning = (levels: VoiceLevels): number => {
  const { lufs } = voiceOf(levels)
  return lufs > SILENT_LUFS ? Math.min(MOST_GAIN_DB, Math.max(0, -25 - lufs)) : 0
}

/** Averages over `half` blocks to both sides. */
const smooth = (v: Float64Array, half: number): Float64Array => Float64Array.from(around(v, half) as number[])

/** The gain at the middle of each block, so that the voice is evenly loud and never clips. */
export function evenGains(levels: VoiceLevels): Float64Array {
  const { peak } = levels
  const n = peak.length
  const whole = voiceOf(levels).lufs
  if (!(whole > SILENT_LUFS)) return new Float64Array(n).fill(1)
  // a clap or a knock on the table says nothing about how loud somebody speaks
  const most = 10 ** ((whole + MOST_ABOVE_DB) / 10)
  const power = levels.power.map((p) => Math.min(p, most))
  const { lufs, speech } = voiceOf({ power, peak })

  // ---------- quiet sentences up, loud ones down; in between it goes over from one to the other ----------
  const local = around(power, Math.round(AROUND_SEC * PER_SEC), speech, LEAST_VOICE_SEC * PER_SEC)
  const change = new Float64Array(n)
  let last = -1
  local.forEach((p, i) => {
    if (p === null) return
    const v = Math.max(-MOST_EVENED_DB, Math.min(MOST_EVENED_DB, (lufs - db(p)) * EVENED))
    const from = last < 0 ? v : change[last]!
    for (let k = last + 1; k < i; k++) change[k] = from + ((v - from) * (k - last)) / (i - last)
    change[i] = v
    last = i
  })
  if (last >= 0) change.fill(change[last]!, last + 1)
  const evened = smooth(change, Math.round(0.25 * PER_SEC))

  // ---------- then all of it to the right loudness ----------
  const after = voiceOf({ power: power.map((p, i) => p * gainOf(evened[i]!) ** 2), peak }).lufs
  const all = Math.min(MOST_GAIN_DB, TARGET_LUFS - BOTH_SIDES_DB - after)

  // ---------- and no peak through the ceiling: every average below only holds what all its blocks allow ----------
  const allowed = Float64Array.from(evened, (e, i) => Math.min(gainOf(all + e), CEILING / Math.max(1e-6, peak[i]!)))
  const lowest = allowed.map((_, i) => {
    let least = Infinity
    for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) least = Math.min(least, allowed[k]!)
    return least
  })
  return smooth(lowest, 2)
}

/** Applies the gains to 16-bit samples that begin at sample `from`; in between the blocks they go over smoothly. */
export function applyGains(samples: Int16Array, from: number, gains: Float64Array): void {
  const last = gains.length - 1
  for (let i = 0; i < samples.length; i++) {
    const at = (from + i + 0.5) / BLOCK - 0.5
    const k = Math.max(0, Math.min(last, Math.floor(at)))
    const g = gains[k]!
    const part = Math.max(0, Math.min(1, at - k))
    samples[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i]! * (g + (gains[Math.min(last, k + 1)]! - g) * part))))
  }
}
