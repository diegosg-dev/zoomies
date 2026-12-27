import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlanList } from '../shared/plans'
import { VideoPlans } from './plans'

let dir: string
let path: string
let seen: PlanList[]
let plans: VideoPlans
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zoomies-plans-'))
  path = join(dir, 'plans.json')
  seen = []
  plans = new VideoPlans(path, (l) => seen.push(l))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps every change, also those that come at the same time', async () => {
  await Promise.all(['A', 'B', 'C'].map((title) => plans.change({ add: [{ title }] }, 'Claude')))
  expect(plans.get().plans.map((p) => p.title)).toEqual(['A', 'B', 'C'])
  expect(new Set(plans.get().plans.map((p) => p.id)).size).toBe(3)
  expect(seen).toHaveLength(3)
})

it('goes on after a change that was refused', async () => {
  const bad = plans.change({ change: [{ id: 'x', title: 'X' }] }, null)
  const good = plans.change({ add: [{ title: 'A' }] }, null)
  await expect(bad).rejects.toThrow('there is no plan "x"')
  await good
  expect(plans.get().plans).toHaveLength(1)
})

it('notes the recording for the plan it began with', async () => {
  expect(plans.begin()).toBeNull()
  expect(await plans.finish('rec-0')).toBeNull()
  const [a, b] = (await plans.change({ add: [{ title: 'A', topics: 'Hook' }, { title: 'B' }] }, null)).added
  await plans.change({ film_next: a }, null)
  expect(plans.begin()).toBe('Hook')
  await plans.change({ film_next: b }, 'Claude') // while filming
  expect(await plans.finish('rec-1')).toBe('A')
  expect(plans.get()).toMatchObject({ plans: [{ state: 'filmed', recordings: ['rec-1'] }, { state: 'planned', recordings: [] }], next: b })
  expect(await plans.finish('rec-2')).toBeNull()
})

it('never writes over a file it cannot read', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  writeFileSync(path, '{ "plans": [ broken')
  expect(plans.get().plans).toEqual([])
  await expect(plans.change({ add: [{ title: 'A' }] }, null)).rejects.toThrow('could not be read')
  expect(readFileSync(path, 'utf8')).toBe('{ "plans": [ broken')
  quiet.mockRestore()
})
