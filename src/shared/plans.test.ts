import { describe, expect, it } from 'vitest'
import { changePlans, nextPlan, noPlans, planFilmed, planOf, sanitizePlans, type PlanChange, type PlanList } from './plans'

const ids = (): (() => string) => {
  let n = 0
  return () => `v${++n}`
}
const make = (ask: PlanChange, before: PlanList = noPlans(), by: string | null = null) => changePlans(before, ask, by, ids())
const two = make({ add: [{ title: ' Ten \n keys ' }, { title: 'My desk', topics: 'Hook\n  say hi', state: 'planned' }] }).list

describe('changePlans', () => {
  it('adds plans, as ideas unless told otherwise', () => {
    expect(two.plans).toEqual([
      { id: 'v1', title: 'Ten keys', idea: '', topics: '', state: 'idea', recordings: [] },
      { id: 'v2', title: 'My desk', idea: '', topics: 'Hook\n  say hi', state: 'planned', recordings: [] }
    ])
  })

  it('does all of it or nothing, and names everything that is wrong', () => {
    expect(() => make({ add: [{ title: 'New' }, { title: ' ' }], change: [{ id: 'x', idea: 'a' }, { id: 'v1', topics: '- \n' }], film_next: 'y' }, two))
      .toThrow(/change\[0\]: there is no plan "x"[\s\S]*add\[1\]\.title: is empty[\s\S]*film_next: there is no plan "y"/)
  })

  it('takes the same title twice only from the user', () => {
    expect(() => make({ add: [{ title: 'MY DESK' }] }, two, 'Claude')).toThrow('is there already as v2')
    expect(() => make({ add: [{ title: 'A' }, { title: 'a' }] }, two, 'Claude')).toThrow('in the same request')
    expect(changePlans(two, { add: [{ title: 'My desk' }] }, null, () => 'v3').list.plans).toHaveLength(3)
  })

  it('gives back what it replaced, once and as it was at first', () => {
    const r = make({ change: [{ id: 'v2', topics: 'A' }, { id: 'v2', topics: 'B' }, { id: 'v1', title: 'Ten keys' }] }, two)
    expect(r.replaced).toEqual([two.plans[1]])
    expect(r.list.plans[1]!.topics).toBe('B')
    expect(make({ change: [{ id: 'v1', title: 'Ten keys' }] }, two).did).toEqual([])
  })

  it('puts one next, which makes an idea a plan, and lets go of it when it is done', () => {
    const next = make({ film_next: 'v1' }, two).list
    expect(nextPlan(next)).toMatchObject({ id: 'v1', state: 'planned' })
    expect(make({ film_next: '' }, next).list.next).toBeNull()
    expect(make({ change: [{ id: 'v1', state: 'published' }] }, next).list.next).toBeNull()
    expect(make({ remove: ['v1'] }, next).list).toEqual({ plans: [two.plans[1]], next: null })
  })
})

describe('planFilmed', () => {
  it('notes the recording and is no longer next', () => {
    const next = make({ film_next: 'v2' }, two).list
    const once = planFilmed(next, 'v2', 'rec-1')
    expect(once.next).toBeNull()
    expect(once.plans[1]).toMatchObject({ state: 'filmed', recordings: ['rec-1'] })
    expect(planOf(planFilmed(once, 'v2', 'rec-2'), 'rec-1')!.recordings).toEqual(['rec-1', 'rec-2'])
  })
  it('leaves another one next that was chosen meanwhile, and does not mind a removed plan', () => {
    const next = make({ film_next: 'v1' }, two).list
    expect(planFilmed(next, 'v2', 'rec-1').next).toBe('v1')
    expect(planFilmed(next, 'gone', 'rec-1')).toEqual(next)
  })
})

it('reads whatever is in the file', () => {
  expect(sanitizePlans(null)).toEqual(noPlans())
  expect(sanitizePlans({ plans: [{ id: 'a', title: 'A', state: 'x', recordings: ['../up', 'rec-1', 3] }, { id: 'a', title: 'twice' }, { id: '../b', title: 'B' }, 7], next: 'gone' }))
    .toEqual({ plans: [{ id: 'a', title: 'A', idea: '', topics: '', state: 'idea', recordings: ['rec-1'] }], next: null })
})
