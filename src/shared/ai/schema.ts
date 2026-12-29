/** The part of JSON Schema that the tools need: what an AI program is shown is also what is checked. */
export interface Schema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean'
  description?: string
  properties?: Record<string, Schema>
  required?: readonly string[]
  additionalProperties?: false
  items?: Schema
  minItems?: number
  maxItems?: number
  enum?: readonly string[]
  minimum?: number
  maximum?: number
  maxLength?: number
}

const kindOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

/** Everything that is wrong, each with its place, so that one more try is enough. */
export function problemsOf(schema: Schema, value: unknown, at = ''): string[] {
  const where = at || 'the arguments'
  if (kindOf(value) !== schema.type || (schema.type === 'number' && !Number.isFinite(value))) return [`${where}: expected ${schema.type}, got ${kindOf(value)}`]
  if (typeof value === 'string') {
    if (schema.enum && !schema.enum.includes(value)) return [`${where}: "${value.slice(0, 40)}" is not one of ${schema.enum.join(', ')}`]
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${where}: longer than ${schema.maxLength} characters`]
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return [`${where}: ${value} is less than ${schema.minimum}`]
    if (schema.maximum !== undefined && value > schema.maximum) return [`${where}: ${value} is more than ${schema.maximum}`]
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return [`${where}: at least ${schema.minItems} needed`]
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return [`${where}: at most ${schema.maxItems} at a time, got ${value.length}`]
    return schema.items ? value.flatMap((v, i) => problemsOf(schema.items!, v, `${at}[${i}]`)) : []
  }
  if (schema.type !== 'object') return []
  const given = value as Record<string, unknown>
  // one without a list of fields is checked by whoever takes it
  if (!schema.properties) return []
  const known = schema.properties
  const name = (key: string): string => (at ? `${at}.${key}` : key)
  return [
    ...(schema.required ?? []).filter((k) => given[k] === undefined).map((k) => `${name(k)}: missing`),
    ...Object.entries(given).flatMap(([k, v]) => {
      if (v === undefined) return []
      const s = Object.hasOwn(known, k) ? known[k] : undefined
      return s ? problemsOf(s, v, name(k)) : [`${name(k)}: unknown; there is ${Object.keys(known).join(', ') || 'nothing here'}`]
    })
  ]
}
