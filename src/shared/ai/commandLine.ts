import type { Schema } from './schema'
import { STANDARDS } from './standard'
import { INSTRUCTIONS, toolOf, TOOLS, type Tool } from './tools'

/** `--at 3,5 --raw` for a tool. Whatever has more to it than that comes as JSON on the standard input, with `-`. */
export function argsFrom(tool: Tool, given: string[], stdin: () => string): Record<string, unknown> {
  const { properties = {} } = tool.inputSchema
  let out: Record<string, unknown> = {}
  for (let i = 0; i < given.length; i++) {
    const word = given[i]!
    if (word === '-') {
      const read = JSON.parse(stdin()) as unknown
      if (typeof read !== 'object' || read === null || Array.isArray(read)) throw new Error('The standard input has to be a JSON object.')
      out = { ...out, ...read }
      continue
    }
    if (!word.startsWith('--')) throw new Error(`"${word}" is not an option. ${usage(tool)}`)
    const eq = word.indexOf('=')
    const key = word.slice(2, eq < 0 ? undefined : eq).replaceAll('-', '_')
    const schema = Object.hasOwn(properties, key) ? properties[key]! : null
    if (!schema) throw new Error(`There is no --${key}. ${usage(tool)}`)
    const next = given[i + 1]
    const flag = schema.type === 'boolean' && eq < 0 && next !== 'true' && next !== 'false'
    const value = eq >= 0 ? word.slice(eq + 1) : flag ? 'true' : given[++i]
    if (value === undefined) throw new Error(`--${key} needs a value.`)
    out[key] = valueOf(schema, value, key)
  }
  return out
}

function valueOf(schema: Schema, value: string, key: string): unknown {
  if (schema.type === 'string') return value
  const json = schema.type === 'array' && !value.trim().startsWith('[') ? `[${value}]` : value
  try {
    return JSON.parse(json)
  } catch {
    throw new Error(`--${key}: "${value}" is not ${schema.type === 'array' ? 'a list like 3,5.2' : schema.type === 'object' ? 'JSON' : `a ${schema.type}`}. Longer values are easier as JSON on the standard input, with "-".`)
  }
}

const usage = (tool: Tool): string => `${tool.name} takes: ${Object.keys(tool.inputSchema.properties ?? {}).map((k) => `--${k}`).join(' ') || 'nothing'}`

/** One line for every field, nested ones indented. */
function fields(schema: Schema, indent: string): string[] {
  const needed = new Set(schema.required ?? [])
  return Object.entries(schema.properties ?? {}).flatMap(([name, s]) => {
    const inner = s.type === 'array' ? s.items! : s
    const kind = s.type === 'array' ? `list of ${inner.type}s` : s.type
    const limits = [s.enum?.join(' | '), s.minimum !== undefined && s.maximum !== undefined ? `${s.minimum} to ${s.maximum}` : null, s.description]
    return [`${indent}${name} (${kind}${needed.has(name) ? ', needed' : ''})${limits.filter(Boolean).length > 0 ? `: ${limits.filter(Boolean).join('; ')}` : ''}`,
      ...(inner.type === 'object' ? fields(inner, `${indent}  `) : [])]
  })
}

export function help(name?: string): string {
  const standard = STANDARDS.find((s) => s.id === name?.replaceAll('-', '_'))
  if (standard) return standard.wish
  const tool = name ? toolOf(name.replaceAll('-', '_')) : undefined
  if (tool) return `${tool.name}: ${tool.description}\n\n${fields(tool.inputSchema, '  ').join('\n') || '  takes nothing'}`
  return `${INSTRUCTIONS}

Commands:
${TOOLS.map((t) => `  ${t.name.padEnd(16)} ${t.description}`).join('\n')}

When the user wants a first cut of a recording, or another round after they commented or changed something, follow the usual steps:
${STANDARDS.map((s) => `  help ${s.id.padEnd(11)} ${s.hint}`).join('\n')}

"help edit" shows everything a command takes. Simple values are options, everything else is JSON on the standard input:

  zoomies look --at 12,40.5
  zoomies edit - <<'EOF'
  { "cut": [{ "start": 12.4, "end": 18.9 }], "add_zooms": [{ "start": 40, "end": 46, "x": 960, "y": 420, "scale": 1.8, "still": true }] }
  EOF

look writes its pictures to files and prints their paths. "mcp" speaks the Model Context Protocol instead.`
}
