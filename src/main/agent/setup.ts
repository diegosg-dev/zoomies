import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { AGENT_FILE, type AgentFile } from '../../shared/ai/wire'
import { replaceFile } from '../library'

/** Zoomies' own program file, started as plain Node with the command in it. */
export interface Launch {
  exe: string
  /** the built cli.js */
  script: string
  /** the app's own folder */
  home: string
}

const COMMAND = process.platform === 'win32' ? 'zoomies.cmd' : 'zoomies'
export const commandPath = (home: string): string => join(home, COMMAND)

/** In a batch file % begins a variable; and letters like é only survive as part of one. */
const batch = (path: string, env: NodeJS.ProcessEnv): string => {
  for (const name of ['LOCALAPPDATA', 'USERPROFILE'] as const) {
    const value = env[name]
    if (value && path.toLowerCase().startsWith(`${value.toLowerCase()}\\`)) return `%${name}%${path.slice(value.length).replaceAll('%', '%%')}`
  }
  return path.replaceAll('%', '%%')
}

export const commandFile = ({ exe, script, home }: Launch, env = process.env, windows = process.platform === 'win32'): string =>
  windows
    ? `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${batch(exe, env)}" "${batch(script, env)}" --home "${batch(home, env)}" %*\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${exe}' '${script}' --home '${home}' "$@"\n`

/** Written at every start: the app may have moved, and the pipe has a new name. */
export async function writeCommand(launch: Launch, file: AgentFile): Promise<void> {
  await replaceFile(commandPath(launch.home), commandFile(launch))
  await replaceFile(join(launch.home, AGENT_FILE), JSON.stringify(file, null, 1) + '\n')
}

/** How a program that speaks MCP starts it; most take exactly this form. `only`: it reaches no recording but this one. */
export const mcpConfig = ({ exe, script, home }: Launch, only?: string): string =>
  JSON.stringify({ mcpServers: { zoomies: { command: exe, args: [script, '--home', home, 'mcp', ...(only ? ['--only', only] : [])], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2)

export const claudeArgs = ({ exe, script, home }: Launch): string[] =>
  ['mcp', 'add', 'zoomies', '--scope', 'user', '--env', 'ELECTRON_RUN_AS_NODE=1', '--', exe, script, '--home', home, 'mcp']

/** Claude Code on this computer. Programs started from the start menu may know fewer folders than a terminal. */
export function findClaude(env = process.env, exists = existsSync): string | null {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']
  const folders = [...(env.PATH ?? env.Path ?? '').split(delimiter), join(homedir(), '.local', 'bin'), ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : [])]
  for (const f of folders) for (const n of names) if (f && exists(join(f, n))) return join(f, n)
  return null
}

/** A .cmd only runs in a shell, which wants its quotes itself. Nothing the user typed may go in here. */
export function forShell(claude: string, args: string[]): { file: string; args: string[]; shell: boolean } {
  const shell = claude.endsWith('.cmd')
  const quoted = (a: string): string => (shell ? `"${a}"` : a)
  return { file: quoted(claude), args: args.map(quoted), shell }
}

const run = (claude: string, given: string[]): Promise<void> =>
  new Promise((ok, fail) => {
    const { file, args, shell } = forShell(claude, given)
    execFile(file, args, { windowsHide: true, shell, timeout: 60_000 }, (e, _out, err) => (e ? fail(new Error(err.trim() || e.message)) : ok()))
  })

/** Make the tools known to Claude Code, in every project of this user. */
export async function connectClaude(launch: Launch, claude = findClaude()): Promise<void> {
  if (!claude) throw new Error('Claude Code was not found on this computer. Install it first, or copy the setup into another program.')
  // it refuses a name it has already, and the old one may point to an older place
  await run(claude, ['mcp', 'remove', 'zoomies', '--scope', 'user']).catch(() => undefined)
  await run(claude, claudeArgs(launch))
}
