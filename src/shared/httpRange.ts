export interface ByteRange {
  start: number
  /** inclusive, like in HTTP */
  end: number
}

/** Parse a single-range `Range` header. null = send everything, 'invalid' = cannot be satisfied. */
export function parseRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  if (m[1] === '') {
    const n = Math.min(size, Number(m[2])) // the last n bytes
    return n > 0 ? { start: size - n, end: size - 1 } : 'invalid'
  }
  const start = Number(m[1])
  const end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]))
  return start < size && start <= end ? { start, end } : 'invalid'
}
