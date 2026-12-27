/**
 * Can an AI program really use Zoomies? Starts the built app with a made-up recording in a
 * folder of its own and goes through the command and MCP, as Claude Code would.
 *   npm run check:agent
 * CHECK_APP=<Zoomies.exe>: a packaged app. CHECK_KEEP=1: leave the app and the folder there.
 * Shows the window of Zoomies; does not touch mouse or keyboard. Takes about a minute.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { TOOL_NAMES } from '../src/shared/ai/tools'
import { lines } from '../src/shared/ai/wire'
import { probeMediaInfo, resolveFfmpegPath } from '../src/shared/ffmpeg'
import { generateTestRecording } from '../src/shared/generator/generate'

const root = resolve(__dirname, '..')
const out = join(tmpdir(), `zoomies agent check ${process.pid}`) // with spaces, on purpose
const home = join(out, 'profile')
const recordings = join(out, 'recordings')
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const env = { ...process.env, ZOOMIES_RECORDINGS_DIR: recordings, ZOOMIES_EXPORTS_DIR: join(out, 'videos'), ELECTRON_RUN_AS_NODE: undefined }
const packaged = process.env.CHECK_APP
const began = performance.now()
const ok = (what: string): void => console.log(`${((performance.now() - began) / 1000).toFixed(1).padStart(5)} s  ${what}`)
const must = (yes: unknown, what: string): void => {
  if (!yes) throw new Error(`not true: ${what}`)
  ok(what)
}

const startApp = (): ChildProcess =>
  spawn(packaged ?? join(root, 'node_modules/electron/dist/electron.exe'), [...(packaged ? [] : [root]), `--user-data-dir=${home}`], { env, stdio: 'ignore' })

/** the command, through a shell like an AI program's */
const command = (args: string, input = ''): { code: number | null; text: string } => {
  const r = spawnSync(`"${join(home, 'zoomies.cmd')}" ${args}`, { shell: true, input, encoding: 'utf8', env, windowsHide: true, timeout: 60_000 })
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() }
}

const main = async (): Promise<void> => {
  mkdirSync(recordings, { recursive: true })
  const ffmpeg = resolveFfmpegPath()
  await generateTestRecording({ outDir: join(recordings, 'rec-a'), durationSec: 20, seed: 3, fps: 15, ffmpegPath: ffmpeg })
  cpSync(join(recordings, 'rec-a'), join(recordings, 'rec-b'), { recursive: true })
  ok('two made-up recordings')
  startApp()
  for (let i = 0; i < 150 && !existsSync(join(home, 'agent.json')); i++) await wait(200)

  // ---------- the command ----------
  must(command('list_recordings').text.includes('rec-a'), 'the command lists the recordings')
  must(command('get_recording').text.startsWith('No recording is open'), 'it says that none is open')
  must(command('open_recording --recording rec-a').code === 0, 'it opens one in the editor')
  const bad = command('edit -', JSON.stringify({ cut: [{ start: 9, end: 3 }] }))
  must(bad.code === 1 && bad.text.includes('cut[0]: end (3) has to be after start (9)'), 'a wrong edit is refused with the reason')
  const seen = command('look --at 4,9.5').text.split(/\r?\n/).filter((l) => l.endsWith('.jpg'))
  must(seen.length === 2 && seen.every((p) => statSync(p).size > 5000), 'it shows pictures')
  if (!process.env.CHECK_KEEP) rmSync(dirname(seen[0]!), { recursive: true })

  // ---------- MCP ----------
  const { exe } = JSON.parse(readFileSync(join(home, 'agent.json'), 'utf8')) as { exe: string }
  const script = packaged ? join(packaged, '../resources/app.asar/out/main/cli.js') : join(root, 'out/main/cli.js')
  const mcp = spawn(exe, [script, '--home', home, 'mcp'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map<number, (m: { result: any }) => void>()
  mcp.stdout.setEncoding('utf8')
  mcp.stdout.on('data', lines((l) => { const m = JSON.parse(l) as { id: number; result: any }; waiting.get(m.id)?.(m) }))
  let id = 0
  const ask = async (method: string, params: object): Promise<any> => (await new Promise<{ result: any }>((r) => {
    waiting.set(++id, r)
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })).result
  const tool = async (name: string, args: object = {}): Promise<{ content: any[]; isError?: boolean; text: string }> => {
    const r = await ask('tools/call', { name, arguments: args })
    return { ...r, text: r.content.map((c: any) => c.text ?? '').join('\n') }
  }
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '0' } })
  must((await ask('tools/list', {})).tools.length === TOOL_NAMES.length, 'MCP offers the tools')
  const planned = await tool('plan_videos', { add: [{ title: 'Ten keys', idea: 'For beginners', topics: 'Hook\n  why it matters\nThe keys' }, { title: 'My desk' }] })
  const planId = /New: (video-\w+) \(Ten keys\)/.exec(planned.text)?.[1]
  must(!planned.isError && planId, 'MCP plans two videos')
  await tool('plan_videos', { film_next: planId })
  must((await tool('topics')).text.startsWith('Hook'), 'the one that is filmed next lends its topics')
  must(JSON.parse(command('video_plans --state planned').text).plans[0].id === planId, 'the command reads the plans')
  let made = await tool('make_captions', { download: true }) // made-up recordings bring their words along: nothing is downloaded
  while (made.text.startsWith('Still')) made = await tool('check_job')
  must(made.text.startsWith('Captions are ready'), made.text)
  const before = JSON.parse((await tool('get_recording', { words: true })).text)
  must(before.recording === 'rec-a' && before.speech.length > 0 && before.words.length > 0, 'the words are there')
  const free = 1 // before the first click
  const edited = await tool('edit', { cut: [{ start: 15, end: 17 }], remove_zooms: before.zooms.map((z: { id: string }) => z.id), add_zooms: [{ start: free, end: free + 4, x: 400, y: 300, scale: 2, still: true }] })
  must(!edited.isError, edited.text.replaceAll('\n', ' '))
  await wait(700)
  const after = JSON.parse((await tool('get_recording')).text)
  must(after.finished_video_seconds < before.finished_video_seconds && after.zooms.some((z: { id: string }) => z.id === 'ai-1'), `${before.finished_video_seconds} s became ${after.finished_video_seconds} s`)
  const [plain, zoomed] = [await tool('look', { at: [3], raw: true }), await tool('look', { at: [3] })]
  must(zoomed.content[1].mimeType === 'image/jpeg' && zoomed.content[1].data !== plain.content[1].data, 'MCP shows pictures')
  let video = await tool('export', { size: 720, fps: 30 })
  while (video.text.startsWith('Still')) video = await tool('check_job')
  const path = /ready: (.*\.mp4)/.exec(video.text)?.[1]
  const info = path ? probeMediaInfo(ffmpeg, path) : null
  must(info && info.height === 720 && Math.abs(info.durationSec - after.finished_video_seconds) < 0.2, video.text)
  must((await tool('undo')).text.startsWith('Your last edit is taken back'), 'the edit is taken back')
  must(JSON.parse((await tool('get_recording')).text).finished_video_seconds === before.finished_video_seconds, 'and the video is as long as before')

  // ---------- Zoomies is not running ----------
  if (!process.env.CHECK_KEEP) {
    stopApp()
    await wait(1500)
    const again = await tool('list_recordings')
    must(!again.isError && again.text.includes('rec-b'), 'Zoomies starts by itself when it was closed')
  }
  const gone = new Promise((r) => mcp.once('exit', r))
  mcp.stdin.end()
  await Promise.race([gone, wait(5000).then(() => { throw new Error('the command did not end with its program') })])
  ok('done')
}

/** only the app with our folder, never the user's */
const stopApp = (): void => {
  const ours = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*zoomies agent check ${process.pid}*' -and $_.CommandLine -notlike '*cli.js*' -and $_.Name -match 'electron|zoomies' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  spawnSync('powershell', ['-NoProfile', '-Command', ours], { windowsHide: true })
}
const clean = async (): Promise<void> => {
  if (process.env.CHECK_KEEP) return console.log(`kept: ${out}`)
  stopApp()
  await wait(1000)
  try {
    rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    console.log(`could not delete ${out} yet`)
  }
}
const limit = setTimeout(() => { console.error('gave up after 150 s'); void clean().then(() => process.exit(2)) }, 150_000)
void main().then(() => 0, (e) => { console.error(e); return 1 }).then(async (code) => { clearTimeout(limit); await clean(); process.exit(code) })
