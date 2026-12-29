import type { Preference } from '../src/shared/ai/preferences'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createCanvas, loadImage, type Canvas, type Image } from '@napi-rs/canvas'
import { adoptMedia } from '../src/main/adoptMedia'
import { AgentService, type AgentHost, type UndoStep } from '../src/main/agent/service'
import { help } from '../src/shared/ai/commandLine'
import type { ToolName } from '../src/shared/ai/tools'
import { noPlans } from '../src/shared/plans'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { makeTimelineMap } from '../src/shared/audio/silence'
import type { StillsRequest } from '../src/shared/engineApi'
import { nodeKit } from '../src/shared/render/frameRenderer'
import { drawScene, type Ctx2D, type Picture } from '../src/shared/render/scene'
import { planScene, sceneAt } from '../src/shared/render/scenePlan'
import { readRecordingMeta, writeRecordingMeta } from '../src/shared/recording/io'
import { sanitizeProject } from '../src/shared/recording/project'
import { aiTasks, type AiTask, type Slide } from './ai-tasks'

/**
 * How well does an AI program edit with the tools of Zoomies? No window, no
 * account and no money: whichever program is to be judged calls the tools here.
 *
 *   npm run score:ai -- start            new recordings and the list of wishes
 *   npm run score:ai -- help edit        what the program is told about a tool
 *   npm run score:ai -- retake get_recording '{"words": true}'
 *   npm run score:ai -- grade            what came out
 *
 * The program that is judged should see the wishes only, not ai-tasks.ts.
 */
const root = resolve(process.env.SCORE_DIR ?? '.tools/score-ai')
const folder = (task: AiTask): string => join(root, task.name)
const calls = (task: AiTask): string => join(folder(task), 'calls.jsonl')
const likesFile = (dir: string): string => join(dir, 'likes.json')
const leftFile = (dir: string): string => join(dir, 'ai-left.json')
const undoFile = (dir: string): string => join(dir, 'ai-undo.json')
const { width: W, height: H } = { width: 1920, height: 1080 }

/** The screen at one moment, as a picture with readable boxes. */
function paint(slide: Slide): Canvas {
  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext('2d')
  for (const b of slide.boxes) {
    ctx.fillStyle = b.color
    ctx.fillRect(b.x, b.y, b.w, b.h)
    ctx.fillStyle = b.color === '#27354f' || b.color === '#2f6fed' ? '#ffffff' : '#222222'
    ctx.font = '38px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(b.text, b.x + b.w / 2, b.y + b.h / 2, b.w - 20)
  }
  return canvas
}
const canvasPicture = (c: Canvas | Image): Picture => ({ width: c.width, height: c.height, draw: (ctx, ...rect) => ctx.drawImage(c as unknown as CanvasImageSource, ...rect) })

/** The same as src/engine/stills.ts, without a browser. */
async function stills(task: AiTask, req: StillsRequest): Promise<Uint8Array[]> {
  const { out, meta } = req
  const face = createCanvas(640, 360)
  const f = face.getContext('2d')
  f.fillStyle = '#7a5b4a'
  f.fillRect(0, 0, 640, 360)
  f.fillStyle = '#f0c9a8'
  f.beginPath()
  f.arc(320, 180, 110, 0, 7)
  f.fill()
  const webcam = !req.raw && meta.manifest.files.webcam && meta.project.webcamBubble?.enabled !== false ? canvasPicture(face) : null
  const plan = planScene(meta, { out, aspect: req.aspect, webcam, timeline: req.cuts.length + req.speeds.length > 0 ? makeTimelineMap(req.cuts, meta.manifest.durationSec, req.speeds) : null })
  const kit = nodeKit()
  // of a video on top only its first picture is shown here
  const onTop = new Map<string, Picture>()
  for (const { file, kind } of plan.overlays.map((o) => o.overlay)) {
    const path = join(folder(task), file)
    onTop.set(file, canvasPicture(await loadImage(kind === 'image' ? path : execFileSync(resolveFfmpegPath(), ['-loglevel', 'error', '-i', path, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'], { maxBuffer: 64e6 }))))
  }
  const one = (t: number): Canvas => {
    const canvas = createCanvas(out.width, out.height)
    const ctx = canvas.getContext('2d')
    const screen = canvasPicture(paint(task.slides.filter((s) => s.from <= t).at(-1) ?? task.slides[0]!))
    if (req.raw) screen.draw(ctx as unknown as Ctx2D, 0, 0, W, H, 0, 0, out.width, out.height)
    else drawScene(ctx as unknown as Ctx2D, kit, sceneAt(plan, t, screen, webcam, null, ({ overlay }) => onTop.get(overlay.file) ?? null))
    return canvas
  }
  const jpeg = (c: Canvas): Uint8Array => c.toBuffer('image/jpeg', 85)
  if (!req.columns) return req.at.map((t) => jpeg(one(t)))
  const sheet = createCanvas(req.columns * out.width, Math.ceil(req.at.length / req.columns) * out.height)
  const ctx = sheet.getContext('2d')
  req.at.forEach((t, i) => {
    const [x, y] = [(i % req.columns!) * out.width, Math.floor(i / req.columns!) * out.height]
    ctx.drawImage(one(t), x, y)
    ctx.fillStyle = '#000'
    ctx.fillRect(x, y, 26, 26)
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 18px sans-serif'
    ctx.fillText(String(i + 1), x + 7, y + 19)
  })
  return [jpeg(sheet)]
}

function hostOf(task: AiTask): AgentHost {
  const dir = folder(task)
  const none = (): Promise<never> => Promise.reject(new Error('This is not possible in the test.'))
  return {
    recordings: async () => [], openDir: () => dir, focus: () => (task.focus ? { ...task.focus, dir } : { dir, at: 0, playing: false, selected: null }),
    read: async (name) => {
      if (name !== task.name) throw new Error(`There is no recording "${name}".`)
      return { dir, meta: await readRecordingMeta(dir) }
    },
    show: async () => undefined, silences: async () => task.silences, sounds: async () => task.sounds ?? null, waits: async () => [], makeShort: none,
    levels: async () => null, said: async () => (await readRecordingMeta(dir)).project.captions?.segments ?? null, makeVersion: none, importVideo: none, savePicture: none,
    usualStyle: () => null, saveStyle: none, setUsualStyle: () => undefined, removeStyle: none,
    change: async (_dir, act) => {
      const { manifest, events, project } = await readRecordingMeta(dir)
      const after = sanitizeProject(act(project))
      await writeRecordingMeta(dir, { manifest, events, project: after })
      return after
    },
    media: () => ({ folder: dir }) as unknown as ReturnType<AgentHost['media']>, stills: (req) => stills(task, req), busy: () => null,
    adopt: (to, path) => adoptMedia(resolveFfmpegPath(), to, path), forget: async (from, file) => rmSync(join(from, file), { force: true }),
    plans: noPlans, changePlans: async () => { throw new Error('not here') }, topics: () => '', saveTopics: none, preferences: () => (existsSync(likesFile(dir)) ? JSON.parse(readFileSync(likesFile(dir), 'utf8')) as Preference[] : task.preferences ?? []),
    savePreferences: (all) => writeFileSync(likesFile(dir), JSON.stringify(all)),
    styles: () => task.styles?.map((s) => s.name) ?? [],
    style: async (_dir, name) => task.styles?.find((s) => s.name === name)?.parts ?? none(),
    captionsDownloadBytes: () => 0, captions: none, cancelExport: async () => undefined,
    undoSteps: async (d) => (existsSync(undoFile(d)) ? JSON.parse(readFileSync(undoFile(d), 'utf8')) as unknown : []),
    left: async (d) => (existsSync(leftFile(d)) ? JSON.parse(readFileSync(leftFile(d), 'utf8')) as unknown : task.left ? { project: task.left, earlier: [] } : null),
    saveLeft: async (d, l) => writeFileSync(leftFile(d), JSON.stringify(l)),
    saveUndoSteps: async (d, steps: UndoStep[]) => writeFileSync(undoFile(d), JSON.stringify(steps)),
    export: async () => ({ outPath: join(dir, 'video.mp4'), srtPath: null, bytes: 1 }) as unknown as Awaited<ReturnType<AgentHost['export']>>,
    tell: () => undefined
  }
}

async function start(): Promise<void> {
  if (existsSync(root)) throw new Error(`${root} is still there. Delete it to begin again, or set SCORE_DIR to another folder.`)
  for (const task of aiTasks()) {
    await writeRecordingMeta(folder(task), task.meta)
    writeFileSync(calls(task), '')
    if (!task.picture) continue
    const { file, width, height, text } = task.picture
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#2f6fed'
    for (let i = 0; i < 6; i++) ctx.fillRect(60 + i * 118, height - 60 - i * 70 - 60, 80, i * 70 + 60)
    ctx.font = 'bold 48px sans-serif'
    ctx.fillText(text, 60, 80)
    writeFileSync(join(root, file), canvas.toBuffer('image/png'))
  }
  writeFileSync(join(root, 'WISHES.md'), `# Wishes\n\nEach has its own recording, which is open in Zoomies. Fulfil it with the tools, called like this:\n\n    npm run -s score:ai -- <name> <tool> '<JSON>'\n\nBegin with: npm run -s score:ai -- help\n\n${aiTasks().map((t) => `- **${t.name}**: ${t.wish}`).join('\n')}\n`)
  console.log(`${readFileSync(join(root, 'WISHES.md'), 'utf8')}\n(${root})`)
}

async function call(task: AiTask, tool: string, json: string): Promise<void> {
  if (!existsSync(folder(task))) throw new Error('Run start first.')
  let ok = true
  try {
    const content = await new AgentService(hostOf(task)).call({ tool: tool as ToolName, args: JSON.parse(json) as Record<string, unknown>, by: 'Test' })
    let n = 0
    for (const c of content) {
      if (c.type === 'text') {
        console.log(c.text)
        continue
      }
      mkdirSync(join(folder(task), 'pictures'), { recursive: true })
      const path = join(folder(task), 'pictures', `${Date.now()}-${++n}.jpg`)
      writeFileSync(path, Buffer.from(c.data, 'base64'))
      console.log(path)
    }
  } catch (e) {
    ok = false
    console.log(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  } finally {
    appendFileSync(calls(task), JSON.stringify({ tool, ok }) + '\n')
  }
}

async function grade(): Promise<void> {
  let right = 0
  const all = aiTasks()
  for (const task of all) {
    const made = readFileSync(calls(task), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { tool: string; ok: boolean })
    const { project } = await readRecordingMeta(folder(task))
    const wrong = made.length === 0 ? ['not tried'] : task.judge(project, { preferences: hostOf(task).preferences().map((p) => p.text), exports: made.filter((c) => c.tool === 'export' && c.ok).length })
    if (wrong.length === 0) right++
    console.log(`${wrong.length === 0 ? 'right' : 'WRONG'}  ${task.name.padEnd(14)} ${made.length} calls, ${made.filter((c) => !c.ok).length} refused${wrong.map((w) => `\n         ${w}`).join('')}`)
  }
  console.log(`\n${right} of ${all.length} right`)
}

const [what, ...more] = process.argv.slice(2)
const task = aiTasks().find((t) => t.name === what)
const work = what === 'start' ? start() : what === 'grade' ? grade() : what === 'help' ? Promise.resolve(console.log(help(more[0])))
  : task && more[0] ? call(task, more[0], more[1] ?? '{}') : Promise.reject(new Error(`Use start, help, grade, or one of ${aiTasks().map((t) => t.name).join(', ')} with a tool.`))
void work.catch((e: unknown) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1 })
