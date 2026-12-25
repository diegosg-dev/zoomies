/** One thing the user likes in every video. They write it themselves, or an AI program notes it from what they said. */
export interface Preference {
  id: string
  text: string
  /** the program that noted it; without it the user did */
  by?: string
}

export const MOST_PREFERENCES = 60
/** letters */
export const MOST_PREFERENCE = 500
/** what the one text field held that was there before */
const MOST_OLD = 2000

export interface PreferenceChange {
  add?: string[]
  change?: Array<{ id: string; text: string }>
  remove?: string[]
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()
const same = (a: string, b: string): boolean => a.toLowerCase().replace(/[.!\s]+$/, '') === b.toLowerCase().replace(/[.!\s]+$/, '')

export function nextId(all: readonly Preference[]): string {
  let n = all.length + 1
  while (all.some((p) => p.id === `like-${n}`)) n++
  return `like-${n}`
}

export function sanitizePreferences(v: unknown): Preference[] {
  const seen = new Set<string>()
  return (Array.isArray(v) ? v : []).flatMap((one): Preference[] => {
    const p = (typeof one === 'object' && one !== null ? one : {}) as Partial<Preference>
    const text = typeof p.text === 'string' ? plain(p.text).slice(0, MOST_OLD) : ''
    if (!text || typeof p.id !== 'string' || !/^[\w-]{1,40}$/.test(p.id) || seen.has(p.id)) return []
    seen.add(p.id)
    return [{ id: p.id, text, ...(typeof p.by === 'string' && p.by ? { by: p.by.slice(0, 40) } : {}) }]
  }).slice(0, MOST_PREFERENCES)
}

/** Until 0.18.0 this was one text: each line becomes one of them, and nothing gets lost. */
export function preferencesFrom(always: string): Preference[] {
  const lines = always.split(/\n+/).map(plain).filter(Boolean)
  return sanitizePreferences((lines.length > MOST_PREFERENCES ? [plain(always)] : lines).map((text, i) => ({ id: `like-${i + 1}`, text })))
}

/** What an AI program wants to note, all of it or nothing. `did`: what is different, for the user. */
export function changePreferences(before: readonly Preference[], ask: PreferenceChange, by: string): { all: Preference[]; did: string[] } {
  const problems: string[] = []
  const did: string[] = []
  let all = [...before]
  const known = (id: string, where: string): Preference | undefined => {
    const p = all.find((x) => x.id === id)
    if (!p) problems.push(`${where}: there is no "${id}"; there is ${all.map((x) => x.id).join(', ') || 'nothing yet'}`)
    return p
  }
  ask.remove?.forEach((id, i) => {
    const p = known(id, `remove[${i}]`)
    if (!p) return
    all = all.filter((x) => x !== p)
    did.push(`forgot “${p.text}”`)
  })
  ask.change?.forEach(({ id, text }, i) => {
    const p = known(id, `change[${i}]`)
    if (!p) return
    if (!plain(text)) return void problems.push(`change[${i}]: needs a text; use remove to forget it`)
    if (p.text === plain(text)) return
    all = all.map((x) => (x === p ? { id, text: plain(text), by } : x))
    did.push(`changed “${p.text}” to “${plain(text)}”`)
  })
  ask.add?.forEach((text, i) => {
    if (!plain(text)) return void problems.push(`add[${i}]: is empty`)
    if (all.some((x) => same(x.text, plain(text)))) return
    all.push({ id: nextId(all), text: plain(text), by })
    did.push(`noted “${plain(text)}”`)
  })
  if (all.length > MOST_PREFERENCES) problems.push(`there is room for ${MOST_PREFERENCES}: put some that belong together into one`)
  if (problems.length > 0) throw new Error(`Nothing was changed:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  return { all, did }
}
