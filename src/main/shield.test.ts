import { describe, expect, it } from 'vitest'
import { holdWhile, isOn, Shield } from './shield'

function setup() {
  const applied: boolean[] = []
  let settle = (): void => undefined
  const shield = new Shield((on) => applied.push(on), () => new Promise((r) => (settle = r)))
  return { applied, shield, settle: () => settle() }
}

describe('Shield', () => {
  it('leaves the window alone until something captures, and again afterwards', () => {
    const { applied, shield } = setup()
    expect(applied).toEqual([])
    const { release } = shield.hold()
    expect(applied).toEqual([true])
    release()
    expect(applied).toEqual([true, false])
  })

  it('stays on until the last one is done, also when one says so twice', () => {
    const { applied, shield } = setup()
    const picture = shield.hold()
    const recording = holdWhile(shield)
    recording(true)
    recording(true)
    picture.release()
    picture.release()
    expect(applied).toEqual([true])
    recording(false)
    recording(false)
    expect(applied).toEqual([true, false])
  })

  it('captures only once the window is gone, also when another one has just begun to wait', async () => {
    const { applied, shield, settle } = setup()
    const captured: string[] = []
    const both = [shield.during(async () => captured.push('a')), shield.during(async () => captured.push('b'))]
    await new Promise((r) => setTimeout(r, 0))
    expect(captured).toEqual([])
    settle()
    await Promise.all(both)
    expect(captured).toEqual(['a', 'b'])
    expect(applied).toEqual([true, false])
  })

  it('comes off when a capture fails', async () => {
    const { applied, shield, settle } = setup()
    const failing = shield.during(async () => { throw new Error('no screen') })
    settle()
    await expect(failing).rejects.toThrow('no screen')
    expect(applied).toEqual([true, false])
  })
})

describe('isOn', () => {
  const main = { x: 0, y: 0, width: 1920, height: 1080 }
  const right = { x: 1920, y: 0, width: 1920, height: 1080 }
  it('knows the screens a window is on', () => {
    expect(isOn({ x: 100, y: 100, width: 1360, height: 880 }, main)).toBe(true)
    expect(isOn({ x: 100, y: 100, width: 1360, height: 880 }, right)).toBe(false)
    expect(isOn({ x: 1500, y: 100, width: 1360, height: 880 }, main)).toBe(true)
    expect(isOn({ x: 1500, y: 100, width: 1360, height: 880 }, right)).toBe(true)
  })
  it('does not count the invisible edge of a maximized window', () => {
    expect(isOn({ x: -8, y: -8, width: 1936, height: 1096 }, main)).toBe(true)
    expect(isOn({ x: -8, y: -8, width: 1936, height: 1096 }, right)).toBe(false)
  })
})
