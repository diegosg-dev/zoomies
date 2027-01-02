import { takeFile } from './audio/narration'
import { MOST_TOPICS_TEXT, parseTopics } from './recorder/topics'

/**
 * Videos the user may make: an idea, what to talk about, and how far it is. The user writes
 * them, or an AI program does. The one that is filmed next lends its topics to the recorder,
 * and the recording is noted here afterwards. Pure functions; main/plans.ts keeps the file.
 */
export const PLAN_STATES = ['idea', 'planned', 'filmed', 'published'] as const
export type PlanState = (typeof PLAN_STATES)[number]

export interface VideoPlan {
  id: string
  title: string
  /** what it is about, for whom, and why it is worth making */
  idea: string
  /** what to talk about, written like the list of topics */
  topics: string
  state: PlanState
  /** the program that suggested it; without it the user did */
  by?: string
  /** folder names of what was filmed for it, the newest last */
  recordings: string[]
  /** saved voiceover take file in userData */
  take?: string
}

export interface PlanList {
  plans: VideoPlan[]
  /** the one that is filmed next */
  next: string | null
}

export type NewPlan = { title: string } & Partial<Pick<VideoPlan, 'idea' | 'topics' | 'state'>>
export type PlanEdit = { id: string } & Partial<Pick<VideoPlan, 'title' | 'idea' | 'topics' | 'state'>>

export interface PlanChange {
  add?: NewPlan[]
  change?: PlanEdit[]
  /** id of the one to film next; '' = none */
  film_next?: string
  /** ids; recordings stay */
  remove?: string[]
}

export const MOST_PLANS = 500
export const MOST_PLAN_TITLE = 120
export const MOST_PLAN_IDEA = 4000
const MOST_RECORDINGS = 50

export const noPlans = (): PlanList => ({ plans: [], next: null })
export const nextPlan = (list: PlanList): VideoPlan | null => list.plans.find((p) => p.id === list.next) ?? null
export const planOf = (list: PlanList, recording: string): VideoPlan | null => list.plans.filter((p) => p.recordings.includes(recording)).at(-1) ?? null
/** filmed and published ones are behind the user */
export const isDone = (p: VideoPlan): boolean => p.state === 'filmed' || p.state === 'published'

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
export const planTitle = (text: string): string => oneLine(text).slice(0, MOST_PLAN_TITLE).trim()
const sameTitle = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Whatever is in the file, as far as it can be used. */
export function sanitizePlans(v: unknown): PlanList {
  const from = (typeof v === 'object' && v !== null ? v : {}) as Partial<Record<keyof PlanList, unknown>>
  const seen = new Set<string>()
  const plans = (Array.isArray(from.plans) ? from.plans : []).flatMap((one: unknown): VideoPlan[] => {
    const p = (typeof one === 'object' && one !== null ? one : {}) as Partial<Record<keyof VideoPlan, unknown>>
    const title = typeof p.title === 'string' ? planTitle(p.title) : ''
    if (!title || typeof p.id !== 'string' || !/^[\w-]{1,40}$/.test(p.id) || seen.has(p.id)) return []
    seen.add(p.id)
    return [{
      id: p.id, title,
      idea: typeof p.idea === 'string' ? p.idea.slice(0, MOST_PLAN_IDEA) : '',
      topics: typeof p.topics === 'string' ? p.topics.slice(0, MOST_TOPICS_TEXT) : '',
      state: PLAN_STATES.find((s) => s === p.state) ?? 'idea',
      ...(typeof p.by === 'string' && p.by ? { by: p.by.slice(0, 40) } : {}),
      ...(takeFile(p.take) ? { take: p.take } : {}),
      recordings: (Array.isArray(p.recordings) ? p.recordings : []).filter((r): r is string => typeof r === 'string' && /^[\w-]+$/.test(r)).slice(-MOST_RECORDINGS)
    }]
  }).slice(0, MOST_PLANS)
  return { plans, next: plans.some((p) => p.id === from.next) ? (from.next as string) : null }
}

export interface PlansChanged {
  list: PlanList
  /** ids of the new ones, in the order they were given */
  added: string[]
  /** as they were before; without those that stay the same */
  replaced: VideoPlan[]
  removed: VideoPlan[]
  /** what is different, for the user */
  did: string[]
}

/** All of it or nothing. `by`: the program that asks, null = the user. */
export function changePlans(before: PlanList, ask: PlanChange, by: string | null, newId: () => string): PlansChanged {
  const problems: string[] = []
  const did: string[] = []
  const added: string[] = []
  const replaced: VideoPlan[] = []
  const removed: VideoPlan[] = []
  let plans = [...before.plans]
  let { next } = before
  const known = (id: string, where: string): VideoPlan | undefined => {
    const p = plans.find((x) => x.id === id)
    if (!p) problems.push(`${where}: there is no plan "${id}"`)
    return p
  }
  /** in a list without topics the recorder would show nothing, and nobody would know why */
  const noTopic = (topics: string | undefined): boolean => !!topics?.trim() && parseTopics(topics).length === 0

  for (const [i, id] of (ask.remove ?? []).entries()) {
    const p = known(id, `remove[${i}]`)
    if (!p) continue
    plans = plans.filter((x) => x !== p)
    removed.push(p)
    did.push(`removed “${p.title}”`)
  }
  for (const [i, { id, ...wish }] of (ask.change ?? []).entries()) {
    const where = `change[${i}]`
    const p = known(id, where)
    if (!p) continue
    if (wish.title !== undefined && !planTitle(wish.title)) problems.push(`${where}.title: is empty`)
    if (noTopic(wish.topics)) problems.push(`${where}.topics: there is no topic in that`)
    const after: VideoPlan = {
      ...p,
      ...(wish.title !== undefined ? { title: planTitle(wish.title) } : {}),
      ...(wish.idea !== undefined ? { idea: wish.idea } : {}),
      ...(wish.topics !== undefined ? { topics: wish.topics } : {}),
      ...(wish.state !== undefined ? { state: wish.state } : {})
    }
    if (after.title === p.title && after.idea === p.idea && after.topics === p.topics && after.state === p.state) continue
    plans = plans.map((x) => (x === p ? after : x))
    if (!replaced.some((r) => r.id === id)) replaced.push(p)
    did.push(`changed “${after.title}”`)
    if (next === id && isDone(after) && !isDone(p)) next = null
  }
  for (const [i, wish] of (ask.add ?? []).entries()) {
    const where = `add[${i}]`
    const title = planTitle(wish.title)
    if (!title) problems.push(`${where}.title: is empty`)
    if (noTopic(wish.topics)) problems.push(`${where}.topics: there is no topic in that`)
    // programs ask again when an answer got lost, or do not look first
    const twin = by === null ? undefined : plans.find((p) => sameTitle(p.title, title))
    if (twin) problems.push(`${where}: “${title}” is there already${added.includes(twin.id) ? ', in the same request' : ` as ${twin.id}; use change`}`)
    const id = newId()
    plans.push({ id, title, idea: wish.idea ?? '', topics: wish.topics ?? '', state: wish.state ?? 'idea', ...(by ? { by } : {}), recordings: [] })
    added.push(id)
    did.push(`added “${title}”`)
  }
  if (plans.length > MOST_PLANS) problems.push(`there is room for ${MOST_PLANS} plans`)
  if (ask.film_next !== undefined && ask.film_next !== (next ?? '')) {
    const p = ask.film_next ? known(ask.film_next, 'film_next') : undefined
    next = p?.id ?? null
    if (p) plans = plans.map((x) => (x === p && x.state === 'idea' ? { ...x, state: 'planned' } : x))
    did.push(p ? `put “${p.title}” next` : 'put no plan next')
  }
  if (problems.length > 0) throw new Error(`Nothing was changed:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  return { list: sanitizePlans({ plans, next }), added, replaced, removed, did }
}

/** It was filmed. `recording`: name of the folder. */
export function planFilmed(list: PlanList, id: string, recording: string): PlanList {
  return {
    plans: list.plans.map((p) => (p.id !== id ? p : {
      ...p, state: p.state === 'published' ? p.state : 'filmed', recordings: [...p.recordings.filter((r) => r !== recording), recording].slice(-MOST_RECORDINGS)
    })),
    next: list.next === id ? null : list.next
  }
}
