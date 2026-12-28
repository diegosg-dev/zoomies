/**
 * Does "Ask for a change" in the editor work, with the real Claude Code and the real Zoomies?
 *   npm run check:ask
 * Costs nothing and sends nothing anywhere: the answers come from a stand-in for Claude in this file, on this
 * computer, so this says nothing about how good Claude's edits are. Claude Code gets settings of its own
 * in a temporary folder and never sees your login. Shows the window of Zoomies; does not touch mouse or keyboard.
 * CHECK_APP=<Zoomies.exe>: a packaged app. CHECK_PICTURES=<folder>: keep pictures of the window. Takes about a minute.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { findClaude } from '../src/main/agent/setup'
import { ASSISTANT_TOOLS } from '../src/shared/ai/assistant'
import { NEXT_ROUND } from '../src/shared/ai/standard'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'
import type { ProjectFile } from '../src/shared/recording/types'

const root = resolve(__dirname, '..')
const out = join(tmpdir(), `zoomies ask check ${process.pid}`) // with spaces, on purpose
const recordings = join(out, 'recordings')
const PORT = 9337
const windows = process.platform === 'win32'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const began = performance.now()
const must = (yes: unknown, what: string): void => {
  if (!yes) throw new Error(`not true: ${what}`)
  console.log(`${((performance.now() - began) / 1000).toFixed(1).padStart(5)} s  ${what}`)
}

// ---------- the stand-in for Claude ----------

type Block = { type: string; text?: string; name?: string; input?: object; content?: unknown; is_error?: boolean }
interface Request { model: string; stream?: boolean; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: string | Block[] }> }
type Turn = { use: string; input: object | (() => object) } | { say: string } | 'wait'

/** what it does for each wish, one after the other */
const PLAN: Array<{ wish: string; turns: Turn[] }> = [
  {
    wish: 'cut the beginning', turns: [
      { use: 'get_recording', input: {} }, { use: 'look', input: { at: [3] } }, { use: 'edit', input: { recording: 'rec-b', cut: [{ start: 1, end: 2 }] } },
      { use: 'edit', input: { cut: [{ start: 1, end: 4 }] } }, { use: 'edit', input: { look: { title: 'Made by asking' } } }, { say: 'The first seconds are gone, and it has a title.' }
    ]
  },
  { wish: 'and wider', turns: [{ use: 'edit', input: { look: { padding: 90 } } }, { say: 'There is more space around it.' }] },
  {
    wish: NEXT_ROUND.wish, turns: [
      { use: 'get_recording', input: {} },
      { use: 'edit', input: () => ({ look: { padding: 20 }, comments: [{ id: /\bc-[a-z0-9]{6,}/.exec(JSON.stringify(answers.at(-1)))![0], answer: 'There is less space around it now.' }] }) },
      { use: 'preferences', input: { add: ['Little space around the screen'] } }, { say: 'There is less space around the screen, and I noted that you like it that way.' }
    ]
  },
  { wish: 'take your time', turns: ['wait'] }
]
/** everything the tools answered, for the checks below */
const answers: Block[] = []
let offered: string[] = []
/** the longest conversation that came in: the second wish has to bring the first one along */
let longest = 0

const blocks = (c: string | Block[]): Block[] => (typeof c === 'string' ? [{ type: 'text', text: c }] : c)
function next({ tools = [], messages }: Request): Turn {
  const text = (m: Request['messages'][number]): string => blocks(m.content).map((b) => b.text ?? '').join('\n')
  const at = messages.map((m) => m.role === 'user' && PLAN.some((p) => text(m).trim().endsWith(p.wish))).lastIndexOf(true)
  const plan = PLAN.find((p) => at >= 0 && text(messages[at]!).trim().endsWith(p.wish))
  if (!plan || !tools.some((t) => t.name.startsWith('mcp__zoomies__'))) return { say: 'ok' }
  offered = tools.map((t) => t.name)
  longest = Math.max(longest, messages.length)
  const results = messages.slice(at + 1).flatMap((m) => blocks(m.content)).filter((b) => b.type === 'tool_result')
  if (results.length > 0) answers.push(results.at(-1)!)
  return plan.turns[Math.min(results.length, plan.turns.length - 1)]!
}

const server = createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
    const asked = JSON.parse(body) as Request
    const turn = next(asked)
    if (turn === 'wait') return // until it is stopped
    const content = 'say' in turn ? { type: 'text', text: turn.say } : { type: 'tool_use', id: `toolu_${Date.now()}`, name: `mcp__zoomies__${turn.use}`, input: typeof turn.input === 'function' ? turn.input() : turn.input }
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: asked.model, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    const stop_reason = 'say' in turn ? 'end_turn' : 'tool_use'
    if (!asked.stream) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [content], stop_reason }))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, more: object): void => void res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
    send('message_start', { message: { ...message, content: [], stop_reason: null } })
    send('content_block_start', { index: 0, content_block: 'say' in turn ? { type: 'text', text: '' } : { ...content, input: {} } })
    send('content_block_delta', { index: 0, delta: 'say' in turn ? { type: 'text_delta', text: turn.say } : { type: 'input_json_delta', partial_json: JSON.stringify((content as Block).input) } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } })
    send('message_stop', {})
    res.end()
  })
})

// ---------- the window ----------

interface Answer { id: number; result?: { data?: string; result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }
async function connect(gone: () => boolean): Promise<(method: string, params?: object) => Promise<NonNullable<Answer['result']>>> {
  for (let i = 0; i < 100 && !gone(); i++, await wait(200)) {
    const pages = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])) as { url: string; webSocketDebuggerUrl: string }[]
    const page = pages.find((p) => p.url.endsWith('/renderer/renderer/index.html'))
    if (!page) continue
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((ok) => (ws.onopen = ok))
    let id = 0
    const waiting = new Map<number, (m: Answer) => void>()
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as Answer; waiting.get(m.id)?.(m) }
    return (method, params = {}) => new Promise((ok) => {
      waiting.set(++id, (m) => ok(m.result ?? {}))
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  throw new Error('the app did not open')
}

async function main(): Promise<void> {
  if (!findClaude()) throw new Error('Claude Code is not installed here.')
  mkdirSync(recordings, { recursive: true })
  const ffmpeg = resolveFfmpegPath()
  for (const name of ['rec-a', 'rec-b']) await generateTestRecording({ outDir: join(recordings, name), durationSec: 12, seed: 3, fps: 15, ffmpegPath: ffmpeg })
  const edits = join(recordings, 'rec-a', 'project.json')
  writeFileSync(edits, JSON.stringify({ ...JSON.parse(readFileSync(edits, 'utf8')), cuts: [{ start: 5, end: 7 }], mistakes: [7] }))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const env: NodeJS.ProcessEnv = { ...process.env, ZOOMIES_RECORDINGS_DIR: recordings, ZOOMIES_EXPORTS_DIR: join(out, 'videos') }
  // nothing of the user's: no login, no settings, no connection to Anthropic
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|CLAUDE)/.test(k) || k === 'ELECTRON_RUN_AS_NODE') delete env[k]
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: join(out, 'claude'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'made-up-for-this-check',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  })
  const packaged = process.env.CHECK_APP
  const headless = !windows && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
  // without a screen, Electron falls over the buttons that Windows adds to the title bar
  const plain = join(out, 'plain.cjs')
  writeFileSync(plain, `const M = require('module'), load = M._load; let made
M._load = function (id, ...rest) { const e = load.call(this, id, ...rest); if (id !== 'electron') return e
  return (made ??= new Proxy(e, { get: (t, k) => (k !== 'BrowserWindow' ? t[k] : new Proxy(t.BrowserWindow, { construct: (B, [o]) => new B({ ...o, titleBarOverlay: undefined }) })) })) }`)
  const app = spawn(packaged ?? join(root, 'node_modules/electron/dist', windows ? 'electron.exe' : 'electron'), [
    ...(headless ? ['-r', plain] : []), ...(packaged ? [] : [root]), `--user-data-dir=${join(out, 'profile')}`, `--remote-debugging-port=${PORT}`,
    ...(headless ? ['--ozone-platform=headless', '--no-sandbox', '--disable-gpu'] : [])
  ], { env, stdio: process.env.CHECK_LOG ? 'inherit' : 'ignore', cwd: root, detached: !windows })
  try {
    const cdp = await connect(() => app.exitCode !== null)
    const ui = async (expression: string): Promise<unknown> => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'failed in the window')
      return r.result?.value
    }
    const until = async (code: string, ms = 20_000): Promise<void> => {
      for (const stop = Date.now() + ms; Date.now() < stop; await wait(50)) if (await ui(code).catch(() => false)) return
      throw new Error(`timed out: ${code}\n${String(await ui('document.body.innerText'))}`)
    }
    const picture = async (name: string): Promise<void> => {
      const folder = process.env.CHECK_PICTURES
      if (!folder) return
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data!, 'base64'))
    }
    const project = (): ProjectFile => JSON.parse(readFileSync(join(recordings, 'rec-a', 'project.json'), 'utf8')) as ProjectFile
    const type = (wish: string): Promise<unknown> => ui(`(() => {
      const t = document.querySelector('.ask textarea'); t.value = ${JSON.stringify(wish)}; t.dispatchEvent(new Event('input', { bubbles: true }))
      setTimeout(() => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), 50) })()`)
    const settled = (n: number): Promise<void> => until(`document.querySelectorAll('.asked').length === ${n} && !document.querySelector('.asked[data-state=working]')`)
    const last = `document.querySelector('.asked:last-child')`

    // the size the window has when it is first opened
    if (headless) await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 880, deviceScaleFactor: 1, mobile: false })
    await until(`(() => { document.querySelector('.menu-recorded')?.click(); return !!document.querySelector('.card .poster') })()`)
    await ui(`zoomies.listRecordings().then((all) => { const i = all.findIndex((r) => r.dir.endsWith('rec-a')); document.querySelectorAll('.card .poster')[i].click() })`)
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    await ui(`[...document.querySelectorAll('.titlebar .button')].find((b) => b.textContent.includes('Edit with AI')).click()`)
    await until(`!!document.querySelector('.ask textarea')`)
    await picture('1-before')
    const before = project()

    await type('cut the beginning')
    await until(`!!document.querySelector('.doing')`)
    await picture('2-working')
    await settled(1)
    must((await ui(`${last}.dataset.state`)) === 'done', `Claude Code answered: ${String(await ui(`${last}.innerText`)).replaceAll('\n', ' | ')}`)
    must(offered.filter((t) => t.startsWith('mcp__zoomies__')).length === ASSISTANT_TOOLS.length, `it had these tools: ${offered.map((t) => t.replace('mcp__zoomies__', '')).join(', ')}`)
    must(answers.some((a) => JSON.stringify(a.content).includes('Only the recording rec-a')), 'another recording was refused')
    must(answers.some((a) => JSON.stringify(a.content).includes('mistake_key')), 'it heard of the mistake key')
    must(answers.some((a) => JSON.stringify(a.content).includes('"image"')), 'it saw a picture of the video')
    must(project().title === 'Made by asking' && project().cuts?.[0]?.end === 4 && project().cuts?.length === 2, 'both edits are in the project')
    must((await ui(`${last}.querySelector('.did').innerText`) as string).replaceAll('\n', ' ').startsWith('1 cut · 1 setting'), `the window says what was changed: ${String(await ui(`${last}.querySelector('.did').innerText`)).replaceAll('\n', ' | ')}`)
    const playhead = async (): Promise<number> => Number(/\n0:(\d\d\.\d)\n/.exec(String(await ui('document.body.innerText')))?.[1])
    await ui(`document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`)
    await wait(500)
    const away = await playhead()
    await ui(`${last}.querySelector('.did button.tabular').click()`)
    await wait(500)
    must(away > 5 && (await playhead()) === 0, `a click on a change goes there, a second early: from ${away} s to ${await playhead()} s`)
    await picture('3-done')

    await type('and wider')
    await settled(2)
    must(project().background.paddingPx === 90 && longest > 12, 'the next wish goes on with the same conversation')
    await ui(`${last}.querySelector('.button').click()`)
    await wait(1000)
    must(project().background.paddingPx === 48 && project().title === 'Made by asking', '“Undo all of it” takes back the last wish only')
    must((await ui(`${last}.innerText`) as string).includes('Taken back.') && !(await ui(`!!${last}.querySelector('.did')`)), 'and what it had changed is no longer listed')
    await ui(`document.querySelector('.titlebar .icon-button').click()`)
    await wait(1000)
    must(isDeepStrictEqual(project(), before), 'one more undo takes back both edits of the first wish')
    must((await ui(`document.querySelector('.asked').innerText`) as string).includes('Taken back.'), 'which says so as well')

    // watch, change something by hand, comment, and hand it back
    await ui(`document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }))`)
    await until(`!!document.querySelector('.zoom-pill[aria-pressed=true]')`)
    await ui(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }))`)
    await until(`document.activeElement?.matches('.comment-new textarea')`)
    await picture('4-commenting')
    await ui(`(() => { const t = document.activeElement; t.value = 'I prefer less space around the screen'; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })()`)
    await until(`document.querySelectorAll('.tl-comment[data-done=false]').length === 1 && document.querySelectorAll('.note[data-done]').length === 1`)
    await wait(500)
    must(project().comments?.length === 1 && !project().comments![0]!.answer && project().zooms.length === 1, `the comment and the hand-made zoom are saved: ${JSON.stringify(project().comments)}`)
    await picture('5-commented')
    await ui(`document.querySelector('.next-round').click()`)
    await settled(3)
    must((await ui(`${last}.innerText`) as string).startsWith('Next round, with one comment'), 'the next round has the comment')
    must(answers.some((a) => /since_your_last_edit.{0,40}added zoom own-/.test(JSON.stringify(a.content))), 'it heard what was changed by hand')
    must(project().comments?.[0]?.answer === 'There is less space around it now.' && project().zooms.length === 1 && project().background.paddingPx === 20, 'the comment is answered, and the zoom is still there')
    await until(`document.querySelectorAll('.tl-comment[data-done=true]').length === 1`)
    must((await ui(`document.querySelector('.likes .note').innerText + document.querySelector('.likes textarea').value`) as string).includes('Noted by Claude CodeLittle space'), 'what the user likes is noted, and the window shows it')
    await picture('6-answered')
    await ui(`document.querySelector('.likes').scrollIntoView({ block: 'center' })`)
    await picture('7-likes')
    await ui(`document.querySelector('.note[data-done=true] .icon-button').click()`)
    await until(`document.querySelectorAll('.tl-comment[data-done=false]').length === 1`)
    // the first press takes back opening it again, the second one the round
    for (const _ of [1, 2]) {
      await ui(`document.querySelector('.titlebar .icon-button').click()`)
      await wait(1000)
    }
    must(!project().comments?.[0]?.answer && project().background.paddingPx === 48, 'when the round is undone, the comment is open again')

    await type('take your time')
    await until(`!!document.querySelector('.doing')`)
    await wait(3000)
    await ui(`document.querySelector('.doing .button').click()`)
    await settled(4)
    must((await ui(`${last}.innerText`) as string).includes('Stopped.'), 'it can be stopped')
    await picture('8-stopped')
  } finally {
    if (windows) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    else try { process.kill(-app.pid!, 'SIGKILL') } catch { /* it is gone */ }
    server.closeAllConnections()
    server.close()
    await wait(1000)
    try { rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch { console.error(`could not remove ${out}`) }
  }
}
const limit = setTimeout(() => { console.error('gave up after 90 s'); process.exit(2) }, 90_000)
void main().then(() => { clearTimeout(limit); process.exit(0) }, (e) => { console.error(e); process.exit(1) })
