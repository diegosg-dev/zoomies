import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { takeFile } from '../shared/audio/narration'
import { changePlans, MOST_PLANS, nextPlan, noPlans, planFilmed, planTitle, sanitizePlans, type PlanChange, type PlanList, type PlansChanged, type VideoPlan } from '../shared/plans'
import { replaceFile } from './library'

/** The planned videos, in one file. Changes wait for each other, so that none gets lost. */
export class VideoPlans {
  private last: Promise<unknown> = Promise.resolve()
  /** the one that is being filmed; another may become next meanwhile */
  private filming: string | null = null

  constructor(private readonly path: string, private readonly changed: (list: PlanList) => void) {}

  get(): PlanList {
    try {
      return this.read()
    } catch (e) {
      console.error('reading the planned videos:', e)
      return noPlans()
    }
  }

  /** `by`: the program that asks, null = the user */
  change(ask: PlanChange, by: string | null): Promise<PlansChanged> {
    return this.write((now) => changePlans(now, ask, by, () => `video-${randomUUID().slice(0, 8)}`))
  }

  /** Attach or remove a voiceover take on an existing plan. Returns the replaced file if unused elsewhere. */
  async setTake(id: string, file: string | null): Promise<{ list: PlanList; old?: string }> {
    return this.write((now) => {
      const target = now.plans.find((p) => p.id === id)
      if (!target) throw new Error('This plan is no longer there.')
      if (file !== null && !takeFile(file)) throw new Error('Invalid voice recording.')
      let old = target.take
      const plans: VideoPlan[] = now.plans.map((p) => {
        if (p.id !== id) return p
        const { take: _removed, ...rest } = p
        return file === null ? rest : { ...rest, take: file }
      })
      if (old && plans.some((p) => p.take === old)) old = undefined
      return { list: sanitizePlans({ ...now, plans }), old }
    })
  }

  /** Create a new plan holding a standalone voiceover take. */
  async createWithTake(title: string, file: string): Promise<PlanList> {
    if (!takeFile(file)) throw new Error('Invalid voice recording.')
    const { list } = await this.write((now) => {
      if (now.plans.length >= MOST_PLANS) throw new Error(`There are ${MOST_PLANS} plans already. Delete some first.`)
      const id = `video-${randomUUID().slice(0, 8)}`
      const name = planTitle(title) || 'Voiceover'
      const plan = { id, title: name, idea: '', topics: '', state: 'planned' as const, recordings: [], take: file }
      return { list: sanitizePlans({ ...now, plans: [plan, ...now.plans] }) }
    })
    return list
  }

  /** A recording begins, or begins again. Returns what is talked about in it, null = no plan is next. */
  begin(): string | null {
    const plan = nextPlan(this.get())
    this.filming = plan?.id ?? null
    return plan?.topics ?? null
  }

  /** The recording is complete. `recording`: name of its folder. Returns the title of its plan, null = it had none. */
  async finish(recording: string): Promise<string | null> {
    const id = this.filming
    this.filming = null
    if (!id) return null
    const { list } = await this.write((now) => ({ list: planFilmed(now, id, recording) }))
    return list.plans.find((p) => p.id === id)?.title ?? null
  }

  /** throws when the file is there but damaged: writing then would lose everything in it */
  private read(): PlanList {
    if (!existsSync(this.path)) return noPlans()
    try {
      return sanitizePlans(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch (e) {
      throw new Error(`Your planned videos could not be read, so nothing was changed. The file is ${this.path}.`, { cause: e })
    }
  }

  private write<T extends { list: PlanList }>(act: (now: PlanList) => T): Promise<T> {
    const mine = this.last.then(async () => {
      const made = act(this.read())
      await replaceFile(this.path, JSON.stringify(made.list, null, 2) + '\n')
      this.changed(made.list)
      return made
    })
    this.last = mine.catch(() => undefined)
    return mine
  }
}
