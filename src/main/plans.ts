import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { changePlans, nextPlan, noPlans, planFilmed, sanitizePlans, type PlanChange, type PlanList, type PlansChanged } from '../shared/plans'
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
