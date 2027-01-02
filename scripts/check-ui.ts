/**
 * Can everything be read and reached, also in the smallest window? The real interface in a browser (ui-stand.ts), about 20 s.
 *   npm run check:ui     CHECK_PICTURES=<folder>: keep pictures. CHROMIUM=<program>: another browser.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProjectFile } from '../src/shared/recording/types'
import { makeRecordings, serve } from './ui-stand'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const problems: string[] = []
const must = (yes: boolean, what: string): void => {
  console.log(`${yes ? 'ok ' : 'NOT'} ${what}`)
  if (!yes) problems.push(what)
}
interface Answer { id?: number; method?: string; params?: { exceptionDetails?: { exception?: { description?: string } } }; result?: { data?: string; result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } } }

async function main(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'zoomies-ui-check-'))
  const port = 9340
  await makeRecordings(folder)
  const { url, server } = await serve(folder)
  const browser = spawn(process.env.CHROMIUM ?? 'chromium', ['--headless=new', '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${join(folder, 'browser')}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' })
  try {
    let at: string | undefined
    for (let i = 0; i < 150 && !at; i++, await wait(100)) {
      const pages = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])) as { type: string; webSocketDebuggerUrl: string }[]
      at = pages.find((p) => p.type === 'page')?.webSocketDebuggerUrl
    }
    if (!at) throw new Error('the browser did not start')
    const ws = new WebSocket(at)
    await new Promise((ok) => (ws.onopen = ok))
    const waiting = new Map<number, (m: Answer) => void>()
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Answer
      if (m.method === 'Runtime.exceptionThrown') must(false, `no errors in the window: ${m.params?.exceptionDetails?.exception?.description}`)
      if (m.id) waiting.get(m.id)?.(m)
    }
    let id = 0
    const send = (method: string, params: object = {}): Promise<Answer> => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })) })
    const ui = async <T = unknown>(expression: string): Promise<T> => {
      const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression)
      return result?.result?.value as T
    }
    const until = async (code: string): Promise<void> => {
      for (const end = Date.now() + 15_000; !(await ui(code)); await wait(50)) if (Date.now() > end) throw new Error(`waited too long for ${code}`)
    }
    const click = async (sel: string): Promise<void> => { await until(`!!document.querySelector(${JSON.stringify(sel)})`); await ui(`document.querySelector(${JSON.stringify(sel)}).click()`); await wait(100) }
    const key = async (k: string, vk: number): Promise<void> => {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, windowsVirtualKeyCode: vk })
      await wait(100)
    }
    const picture = async (name: string): Promise<void> => {
      if (!process.env.CHECK_PICTURES) return
      mkdirSync(process.env.CHECK_PICTURES, { recursive: true })
      await wait(250)
      writeFileSync(join(process.env.CHECK_PICTURES, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result!.data!, 'base64'))
    }
    /** what sticks out of the window or of its panel */
    const outside = (of: string): Promise<string[]> => ui(`[...document.querySelectorAll(${JSON.stringify(of)})].filter((e) => { const r = e.getBoundingClientRect(); return r.width === 0 || r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1 }).map((e) => e.textContent || e.className)`)
    /** something beside Play lies over something else */
    const crowded = (): Promise<boolean> => ui<boolean>(`(() => { const all = [...document.querySelectorAll('.transport-side > *, .transport-middle, .tl-zoom')].map((e) => e.getBoundingClientRect()).filter((r) => r.width); return all.some((a, i) => all.some((b, k) => k > i && a.left < b.right - 1 && b.left < a.right - 1)) })()`)
    const project = (n: number): ProjectFile => JSON.parse(readFileSync(join(folder, 'recordings', `rec-${n}`, 'project.json'), 'utf8')) as ProjectFile

    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.navigate', { url })
    await until(`document.querySelectorAll('.dock .record:not(:disabled)').length === 1`)
    const sizes = [[980, 640], [1180, 720], [1360, 833], [1920, 1080]] as const
    const resize = async (width: number, height: number): Promise<void> => { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await wait(200) }

    for (const [w, h] of sizes) {
      await resize(w, h)
      const over = await ui<number>(`(() => { const m = document.querySelector('.home'); return Math.max(m.scrollHeight - m.clientHeight, m.scrollWidth - m.clientWidth) })()`)
      const out = await outside('.dock > *, .dock-more > *, .studio > .hint')
      must(over <= 0 && out.length === 0, `Record fits ${w} x ${h} without scrolling (${over}, ${out.join(', ')})`)
      await picture(`record-${w}`)
    }
    const words = (await ui<string>(`document.querySelector('.dock').innerText`)).replace(/\s+/g, ' ')
    must(['Microphone', 'Computer sound On', 'Camera Off', 'Next video'].every((x) => words.includes(x)), `the bar says what is on and off (${words})`)
    await click('.dock [title^="Music"]')
    must((await ui<string>(`document.querySelector('.dock').innerText`)).replace(/\s+/g, ' ').includes('Computer sound Off'), 'and changes when it is pressed')

    // ---------- a part of the screen, and only the camera ----------
    await resize(1360, 833)
    await until(`!!document.querySelector('.live > canvas:not([hidden])')`)
    const pointer = (type: string, mx: number, my: number, buttons: number) => send('Input.dispatchMouseEvent', { type, x: mx, y: my, button: 'left', buttons, clickCount: 1 })
    await click('.part-button')
    await until(`!!document.querySelector('.top-stage.drawing')`)
    const live = JSON.parse(await ui<string>(`JSON.stringify(document.querySelector('.top-stage').getBoundingClientRect())`)) as { x: number; y: number; width: number; height: number }
    const [px, py] = [live.x + live.width * 0.2, live.y + live.height * 0.2]
    await pointer('mousePressed', px, py, 1)
    for (let i = 1; i <= 4; i++) await pointer('mouseMoved', px + live.width * 0.125 * i, py + live.height * 0.125 * i, 1)
    await pointer('mouseReleased', px + live.width * 0.5, py + live.height * 0.5, 0)
    await until(`document.querySelector('.dock').innerText.includes('Part of Screen 1')`)
    await picture('record-part')
    await ui(`window.standCalls.length = 0`)
    await click('.dock .record')
    const asked = await ui<{ source: { id: string; part?: { x: number; w: number } } }>(`window.standCalls.find((c) => c[0] === 'startRecording')[1]`)
    must(Math.abs(asked.source.part!.x - 0.2) < 0.01 && Math.abs(asked.source.part!.w - 0.5) < 0.01, `a part of the screen can be drawn and is recorded (${JSON.stringify(asked.source)})`)
    must(await ui(`document.querySelector('.stream-button').disabled`), 'and cannot go live, which would show the whole screen')
    await click('.part-button')
    must(!(await ui<string>(`document.querySelector('.dock').innerText`)).includes('Part of'), 'and the whole screen is back with one press')
    await click('.source-button')
    await click('.source-popover section:last-child .source-tile')
    await until(`!!document.querySelector('.only-camera')`)
    must((await ui<string>(`document.querySelector('.dock').innerText`)).replace(/\s+/g, ' ').includes('Camera On'), 'only the camera can be recorded, and it is on then')
    await picture('record-camera')
    await click('[title*="is on. Click to switch it off."][title^="Camera"], [title*="is on. Click to switch it off."][title*="ake"]')
    must(await ui(`!document.querySelector('.only-camera')`), 'without the camera it is the screen again')

    await click('.menu-recorded')
    await click('.card-text h3 button')
    await until(`!!document.querySelector('.preview-picture[data-ready=true]')`)
    for (const [w, h] of sizes) {
      await resize(w, h)
      const out = await outside(`.tabs button, .tabs span, .transport-side > ${w < 1100 ? ':not(.saved)' : '*'}, .tl-names button, .titlebar > *`)
      const covered = await ui<boolean>(`(() => { const s = document.querySelector('.tabs').getBoundingClientRect(); return [...document.querySelectorAll('.tabs button')].some((b) => b.getBoundingClientRect().bottom > s.bottom) })()`)
      const wide: string[] = []
      for (const t of await ui<string[]>(`[...document.querySelectorAll('.tabs button')].map((b) => b.id)`)) {
        await click(`#${t}`)
        if (await ui(`(() => { const p = document.querySelector('.panel'); return p.scrollWidth > p.clientWidth })()`)) wide.push(t)
      }
      must(out.length === 0 && !covered && wide.length === 0, `the editor shows every name at ${w} x ${h} (${[...out, ...wide].join(', ')}${covered ? ', tabs cut off' : ''})`)
      const over = await crowded()
      must(!over, `nothing lies over anything else beside Play at ${w} x ${h}`)
      await click('#tab-cuts')
      await picture(`editor-${w}`)
    }

    // ---------- cutting without knowing how ----------
    await resize(1360, 833)
    const before = project(0).cuts?.length ?? 0
    await key('Home', 36)
    await key('x', 88)
    must(await ui(`!!document.querySelector('.tl-mark')`), 'X marks a part')
    const end = JSON.parse(await ui<string>(`JSON.stringify(document.querySelector('.tl-mark .grip.end').getBoundingClientRect())`)) as { x: number; y: number; width: number; height: number }
    const was = await ui<number>(`document.querySelector('.tl-mark').offsetWidth`)
    const [x, y] = [end.x + end.width / 2, end.y + end.height / 2]
    const mouse = (type: string, mx: number, buttons: number, my = y) => send('Input.dispatchMouseEvent', { type, x: mx, y: my, button: 'left', buttons, clickCount: 1 })
    await mouse('mousePressed', x, 1)
    for (let i = 1; i <= 4; i++) await mouse('mouseMoved', x + i * 10, 1)
    await mouse('mouseReleased', x + 40, 0)
    await wait(100)
    const now = await ui<number>(`document.querySelector('.tl-mark')?.offsetWidth ?? 0`)
    must(Math.abs(now - was - 40) < 3, `its end can be pulled (${was} to ${now} pixels)`)
    must(await ui(`[...document.querySelectorAll('.transport .tool')].some((b) => b.textContent === 'Comment')`), 'a marked part can be commented on')
    await picture('marked')
    await key('x', 88)
    await until(`document.querySelector('.save-state').dataset.state === 'yes'`)
    must((project(0).cuts?.length ?? 0) === before + 1, 'X again cuts it out, and it is saved')
    await click('.titlebar [aria-label^="Undo"]')
    await until(`document.querySelector('.save-state').dataset.state === 'yes'`)
    must((project(0).cuts?.length ?? 0) === before, 'Undo brings it back')
    await key('?', 191)
    must(await ui(`!!document.querySelector('.dialog.shortcuts')`), 'the question mark lists the keys')
    await key('Escape', 27)
    must(!(await ui(`!!document.querySelector('dialog[open]')`)), 'and Escape closes the list')

    // ---------- texts, marks, loudness and words ----------
    const saved = async (): Promise<ProjectFile> => { await wait(100); await until(`document.querySelector('.save-state').dataset.state === 'yes'`); return project(0) }
    const boxOf = async (sel: string): Promise<{ x: number; y: number; width: number; height: number }> => JSON.parse(await ui<string>(`JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`))
    const pull = async (fromX: number, fromY: number, dx: number, dy: number): Promise<void> => {
      await mouse('mousePressed', fromX, 1, fromY)
      for (let i = 1; i <= 4; i++) await mouse('mouseMoved', fromX + (dx * i) / 4, 1, fromY + (dy * i) / 4)
      await mouse('mouseReleased', fromX + dx, 0, fromY + dy)
      await wait(100)
    }
    await ui(`document.activeElement?.blur()`)
    await key('t', 84)
    await until(`!!document.querySelector('.top-frame')`)
    must(await ui(`document.activeElement?.tagName === 'TEXTAREA'`), 'T adds a text that can be written at once')
    await send('Input.insertText', { text: 'Look at this menu' })
    const drawnText = await boxOf('.top-frame')
    await picture('text')
    await pull(drawnText.x + drawnText.width / 2, drawnText.y + drawnText.height / 2, 60, 80)
    const [written] = (await saved()).texts ?? []
    must(written?.text === 'Look at this menu' && written.x > 0.52 && written.y > 0.2, `it says that and can be dragged (${JSON.stringify(written)})`)
    await click('.panel .button.quiet')
    await click('.mark-kinds button:nth-child(1)')
    await until(`!!document.querySelector('.top-stage.drawing')`)
    const stage = await boxOf('.top-stage')
    await pull(stage.x + stage.width * 0.4, stage.y + stage.height * 0.4, 160, 90)
    const [mark] = (await saved()).marks ?? []
    must(mark?.kind === 'box' && mark.w > 100, `a frame can be drawn (${JSON.stringify(mark)})`)
    must(await ui(`document.querySelectorAll('.tl-lane.tops .top-pill').length === 2`), 'both are in the timeline')
    await picture('mark')
    await click('#tab-text')
    const sound = await boxOf('.tl-lane.sound')
    await pull(sound.x + 300, sound.y + sound.height / 2, 120, 0)
    await click('#tab-audio')
    await ui(`[...document.querySelectorAll('.panel .button')].find((b) => b.textContent === 'Silent').click()`)
    must((await saved()).volumes?.[0]?.mic === 0 && await ui(`!!document.querySelector('.tl-volume')`), 'a marked part can be silent, and the timeline shows it')
    await picture('silent')
    await click('#tab-captions')
    const cutsBefore = project(0).cuts?.length ?? 0
    await click('.caption-row:nth-child(5) .line-cut')
    must((await saved()).cuts!.length === cutsBefore + 1 && await ui(`document.querySelector('.caption-row:nth-child(5)').dataset.out === 'true'`), 'a line can be cut out where it is read')
    await picture('captions')
    await click('.caption-row:nth-child(5) .line-cut')
    must((await saved()).cuts!.length === cutsBefore, 'and brought back')
    await ui(`(() => { for (const [i, v] of [[0, 'server'], [1, 'NAS']]) { const f = document.querySelectorAll('.replace input')[i]; f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })) } })()`)
    await click('.replace button')
    must((await saved()).captions!.segments[0]!.text === 'Today we set up a small NAS at home', 'a word is changed everywhere')
    await click('.toast [aria-label="Dismiss"]') // it lies over the timeline
    await resize(980, 640)
    must(await ui(`(() => { const s = document.querySelector('.tabs'); return s.scrollHeight <= s.clientHeight })()`), 'every name of the panels is still there with something on top in the smallest window')

    // ---------- most buttons in the smallest window ----------
    await resize(980, 640)
    const lane = JSON.parse(await ui<string>(`JSON.stringify(document.querySelector('.tl-lane.sound').getBoundingClientRect())`)) as { x: number; y: number; height: number }
    const middle = lane.y + lane.height / 2
    await mouse('mousePressed', lane.x + 500, 1, middle)
    for (let i = 1; i <= 4; i++) await mouse('mouseMoved', lane.x + 500 + i * 60, 1, middle)
    await mouse('mouseReleased', lane.x + 740, 0, middle)
    await wait(100)
    const tools = await ui<string>(`[...document.querySelectorAll('.transport .tool')].map((b) => b.textContent).join(', ')`)
    must(tools.includes('Make a short') && !(await crowded()) && (await outside('.transport-side > :not(.saved), .transport-middle > *')).length === 0, `a long marked part has all its buttons side by side (${tools})`)
    await picture('marked-980')
    await key('Escape', 27)

    // ---------- the next video ----------
    await click('.titlebar .back')
    await click('.menu-planned')
    await click('.plan:not([data-next=true]) .plan-foot .button')
    await click('.menu-record')
    must((await ui<string>(`document.querySelector('.dock .plan-name')?.innerText ?? ''`)).includes('Self hosting'), 'the video made next is in the bar of Record')

    // ---------- voiceover ----------
    await click('.menu-voiceover')
    await until(`!!document.querySelector('.voice-page')`)
    must((await ui<number>(`document.querySelectorAll('.voice-item').length`)) === 4, 'Voiceover lists the recordings')
    await click('.voice-page .page-head .button.primary')
    await until(`!!document.querySelector('.voice-dialog[open]')`)
    await ui(`[...document.querySelectorAll('.voice-dialog button')].find((b) => b.textContent.includes('Start recording')).click()`)
    await wait(900)
    await ui(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Stop').click()`)
    await until(`!!document.querySelector('.voice-dialog audio')`)
    await ui(`[...document.querySelectorAll('.voice-dialog button')].find((b) => b.textContent === 'Save take').click()`)
    await until(`!document.querySelector('dialog[open]')`)
    must((await ui<string>(`document.querySelector('.voice-list').innerText`)).includes('Voice recorded'), 'a standalone voiceover saves under Plans')
    await picture('voiceover-plans')
    await ui(`[...document.querySelectorAll('.voice-page .segmented button')].find((b) => b.textContent === 'Videos').click()`)
    await until(`document.querySelectorAll('.voice-item').length === 4`)
    await click('.voice-item .button')
    await until(`!!document.querySelector('.voice-dialog[open]')`)
    must((await ui<string>(`document.querySelector('.voice-dialog').innerText`)).includes('Start at 0:00.0'), 'opening a video from Voiceover opens the voiceover dialog at the playhead')
    await ui(`[...document.querySelectorAll('.voice-dialog button')].find((b) => b.textContent.includes('Start recording')).click()`)
    await wait(900)
    await ui(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Stop').click()`)
    await until(`!!document.querySelector('.voice-dialog audio')`)
    await ui(`[...document.querySelectorAll('.voice-dialog button')].find((b) => b.textContent === 'Save take').click()`)
    await until(`!document.querySelector('dialog[open]') && document.querySelector('.save-state').dataset.state === 'yes'`)
    must(!!project(0).narration?.file, 'a video voiceover saves into project.json')
    await picture('voiceover-editor')
  } finally {
    const gone = new Promise((ok) => browser.once('exit', ok))
    browser.kill()
    await Promise.race([gone, wait(3000)])
    server.closeAllConnections()
    server.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
  if (problems.length > 0) throw new Error(`${problems.length} not as it should be`)
}

main().then(() => process.exit(0), (e) => {
  console.error(e)
  process.exit(1)
})
