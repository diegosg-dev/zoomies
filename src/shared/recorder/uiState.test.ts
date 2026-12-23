import { describe, expect, it } from 'vitest'
import { initialUiState, reduceUi } from './uiState'

describe('record screen state machine', () => {
  it('begin does nothing without a selected source', () => {
    const s = reduceUi(initialUiState(), { type: 'begin' })
    expect(s.phase).toBe('pick')
  })

  it('flows pick -> countdown 3-2-1 -> recording -> stopping -> pick with the saved dir', () => {
    let s = initialUiState()
    s = reduceUi(s, { type: 'selectSource', id: 'fake:screen' })
    s = reduceUi(s, { type: 'begin' })
    expect(s.phase).toBe('countdown')
    expect(s.countdown).toBe(3)
    s = reduceUi(s, { type: 'tick' })
    expect(s.countdown).toBe(2)
    s = reduceUi(s, { type: 'tick' })
    expect(s.countdown).toBe(1)
    s = reduceUi(s, { type: 'tick' })
    expect(s.phase).toBe('recording')
    s = reduceUi(s, { type: 'started', dir: '/rec/1' })
    expect(s.activeDir).toBe('/rec/1')
    s = reduceUi(s, { type: 'stopRequested' })
    expect(s.phase).toBe('stopping')
    s = reduceUi(s, { type: 'stopped', dir: '/rec/1' })
    expect(s.phase).toBe('pick')
    expect(s.lastSavedDir).toBe('/rec/1')
    expect(s.sourceId).toBe('fake:screen') // selection survives
  })

  it('toggles only apply while picking', () => {
    let s = initialUiState()
    s = reduceUi(s, { type: 'toggle', field: 'webcam' })
    expect(s.webcam).toBe(true)
    s = reduceUi(s, { type: 'selectSource', id: 'x' })
    s = reduceUi(s, { type: 'begin' })
    const before = s.webcam
    s = reduceUi(s, { type: 'toggle', field: 'webcam' })
    expect(s.webcam).toBe(before)
  })

  it('fail surfaces an error and reset returns to pick', () => {
    let s = initialUiState()
    s = reduceUi(s, { type: 'fail', message: 'backend missing' })
    expect(s.phase).toBe('error')
    expect(s.error).toBe('backend missing')
    s = reduceUi(s, { type: 'reset' })
    expect(s.phase).toBe('pick')
    expect(s.error).toBeNull()
  })

  it('ignores stop requests when not recording', () => {
    const s = reduceUi(initialUiState(), { type: 'stopRequested' })
    expect(s.phase).toBe('pick')
  })
})
