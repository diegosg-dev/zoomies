import type { ToolName } from './tools'

/**
 * The editor's own way to an AI program: the user types a wish, and Claude Code, which they
 * installed and pay for themselves, carries it out with the tools of Zoomies. This is the part
 * that knows the words on both sides; main/agent/assistant.ts starts and stops the program.
 */

/** Everything it needs for the recording that is open, and nothing that leads to another one. */
export const ASSISTANT_TOOLS: readonly ToolName[] = ['get_recording', 'look', 'check_video', 'edit', 'undo', 'make_captions', 'export', 'check_job', 'cancel_job']

export const MOST_WISH = 4000
/** what comes back instead of an answer when the user stopped it */
export const STOPPED = 'Stopped.'

/** Claude Code's own tools (files, commands, the web) stay switched off: `--tools ""`. */
export const assistantArgs = (config: string, session: string | null): string[] => [
  '-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', config, '--strict-mcp-config', '--disable-slash-commands',
  '--tools', '', '--allowedTools', ASSISTANT_TOOLS.map((t) => `mcp__zoomies__${t}`).join(','), ...(session ? ['--resume', session] : [])
]

/** Goes in through the standard input, because a wish is no part of a command line. */
export const assistantPrompt = (wish: string, follows: boolean): string => follows ? wish : `You are the editor inside Zoomies, a screen recorder. The user has a recording open in front of them, types a wish into its window and watches what you do. The zoomies tools are all you have, and they only reach this recording.

- Do the whole job by yourself. Only ask back when the wish can mean very different things, or a tool says that the user has to agree first.
- Look at the finished picture before and after you change something, and repair what looks or sounds broken.
- Change nothing that was not asked for.
- Then answer in the language of the wish, in at most three short sentences for someone who does not know the tools: what is different now, and what you were not sure about. No Markdown, no ids. Give times as minutes and seconds of the finished video.

The wish:
${wish}`

/** Wishes that are one press away. */
export const READY_WISHES: ReadonlyArray<{ name: string; hint: string; wish: string }> = [
  {
    name: 'Make a first cut', hint: 'Best takes, mistakes out, zooms, camera, chapters and a title',
    wish: `Make a good first cut of this recording, one I could upload.
- If there are no captions yet, make them first, so that you know what is said. Leave them switched off in the video if I had none.
- Use check_video first. I film loosely: I say things several times, make mistakes and talk about the recording. Keep one good take of everything, usually the last, and cut out false starts, coughs and talk that is not for the viewers. Check what the mistake key cut. When you are not sure whether something was meant, leave it in.
- Zoom where a viewer on a phone could not read what I talk about, and take away zooms that show nothing. Few, long and calm. The zooms and views I chose while filming are hints: change them where something else works better.
- If there is a camera: my face where I tell something, the screen where I show something, and the small camera never over what I talk about. Get a little closer where I make my main point.
- If the video is longer than three minutes, give it chapters. If it has no title, give it one.
- At the end read the text of the finished video in check_video: it has to make sense from beginning to end. Repair what it finds and what looks broken across your cuts. Do not export.`
  },
  {
    name: 'Fix my mistakes', hint: 'Bad takes, slips and coughs out; nothing else changes',
    wish: `Take my mistakes out and change nothing else. If there are no captions yet, make them first and leave them switched off in the video if I had none. Use check_video: where I said something several times, keep the best take, usually the last. Cut out false starts, coughs and talk about the recording. Leave in what may have been meant. Then use check_video again, and read whether everything still makes sense.`
  },
  {
    name: 'Direct the camera', hint: 'Face, screen, corner and closeness, where they fit',
    wish: 'Direct my camera to fit what I say and do: my face where I tell something, both or the screen where I show something. Put the small camera where it hides nothing, and get a little closer where I make a point. The views I chose while filming are hints: change them where something else works better. Few and calm changes, at the beginning of sentences. Do not cut anything. Check the result with check_video.'
  },
  { name: 'Calm it down', hint: 'Fewer and longer zooms', wish: 'There is too much movement. Make fewer, longer and calmer zooms, but keep those that viewers need to read something.' },
  {
    name: 'Make it a short', hint: 'Vertical, the best part, under a minute',
    wish: 'Make a vertical short of at most 55 seconds out of the most interesting part. It has to make sense by itself, begin with a sentence that catches people, and not end in the middle of one.'
  }
]

const DOING: Partial<Record<string, string>> = {
  get_recording: 'Reading what you said and did', look: 'Looking at the video', check_video: 'Checking the whole video', edit: 'Changing the video', undo: 'Taking something back',
  make_captions: 'Listening to what you said', export: 'Making the video', cancel_job: 'Stopping a job'
}

export type AssistantNews =
  | { kind: 'session'; id: string; reached: boolean }
  /** in a few words for the user */
  | { kind: 'doing'; what: string }
  | { kind: 'end'; answer: string; failed: boolean }

const object = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

/** One line of what Claude Code reports while it works. Whatever is not known here does not matter. */
export function readNews(line: string): AssistantNews[] {
  let m: Record<string, unknown>
  try {
    m = object(JSON.parse(line))
  } catch {
    return []
  }
  if (m.type === 'system' && m.subtype === 'init' && typeof m.session_id === 'string') {
    const ours = (Array.isArray(m.mcp_servers) ? m.mcp_servers : []).map(object).find((s) => s.name === 'zoomies')
    return [{ kind: 'session', id: m.session_id, reached: ours !== undefined && ours.status !== 'failed' }]
  }
  if (m.type === 'assistant') {
    const { content } = object(m.message)
    return (Array.isArray(content) ? content : []).map(object).flatMap((c): AssistantNews[] => {
      // waiting for a job is still the same thing to do
      const what = c.type === 'tool_use' && typeof c.name === 'string' ? DOING[c.name.replace(/^mcp__zoomies__/, '')] : undefined
      return what ? [{ kind: 'doing', what }] : []
    })
  }
  if (m.type === 'result') {
    const answer = typeof m.result === 'string' ? m.result.trim() : ''
    return [{ kind: 'end', answer, failed: m.is_error === true || m.subtype !== 'success' }]
  }
  return []
}

/** Why it did not work, in words that say what to do about it. */
export function assistantProblem(said: string): string {
  if (/not logged in|\/login|invalid api key|authentication|oauth/i.test(said)) return 'Claude Code is not signed in. Open a terminal, type claude, sign in, and try again.'
  if (/unknown option|unknown argument/i.test(said)) return 'This Claude Code is too old for Zoomies. Open a terminal, type claude update, and try again.'
  if (/limit/i.test(said)) return `Claude Code says: ${said.slice(0, 300)}`
  return said ? `Claude Code stopped: ${said.slice(0, 300)}` : 'Claude Code stopped without saying why.'
}
