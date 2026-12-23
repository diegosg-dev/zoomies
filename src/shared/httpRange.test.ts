import { describe, expect, it } from 'vitest'
import { parseRange } from './httpRange'

describe('parseRange', () => {
  it('reads the forms browsers send when seeking in a video', () => {
    expect(parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 })
    expect(parseRange('bytes=200-299', 1000)).toEqual({ start: 200, end: 299 })
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
  })

  it('sends the whole file without a usable header, and refuses impossible ranges', () => {
    expect(parseRange(null, 1000)).toBeNull()
    expect(parseRange('lines=1-2', 1000)).toBeNull()
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid')
    expect(parseRange('bytes=5-2', 1000)).toBe('invalid')
  })
})
