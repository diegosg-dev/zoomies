import '@fontsource-variable/mona-sans/wdth.css'
import './hud.css'
import { signal } from '@preact/signals'
import { render, type ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { MISTAKE_KEYS, TOPIC_KEYS, VIEW_KEYS, ZOOM_SHORTCUT, type HudAction, type HudState, type OverlayApi } from '../shared/ipc'
import { parseNote, topicLinks, type NoteSpan } from '../shared/recorder/topics'
import { recordedSec } from '../shared/recorder/hudTime'
import { VIEWS, type SceneView } from '../shared/recording/types'

declare global {
  interface Window {
    overlay: OverlayApi
  }
}
const { overlay } = window

// listening starts before anything is drawn: the first message comes right after
// the page has loaded, and effects only run once the window is visible
const hud = signal<HudState | null>(null)
overlay.onHud((s) => (hud.value = s))
overlay.onLevel((v) => document.documentElement.style.setProperty('--level', v.toFixed(3)))

const SHAPES = {
  back: <path d="m15 18-6-6 6-6" />,
  next: <path d="m9 18 6-6-6-6" />,
  pause: <path fill="currentColor" d="M7 5h3v14H7zM14 5h3v14h-3z" />,
  resume: <path fill="currentColor" d="M7 4.5v15l12-7.5z" />,
  mistake: <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />,
  marked: <path d="M20 6 9 17l-5-5" />,
  zoomIn: <path d="M21 21l-4.3-4.3M11 8v6M8 11h6M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0" />,
  zoomOut: <path d="M21 21l-4.3-4.3M8 11h6M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0" />,
  restart: <path d="M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.7L3 8M3 3v5h5" />,
  discard: <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
}
const VIEW_SHAPES: Record<SceneView, ComponentChildren> = {
  face: <><rect width="20" height="16" x="2" y="4" rx="2.5" /><circle cx="12" cy="10.5" r="2.5" /><path d="M7 20c.4-3.4 2.3-5 5-5s4.6 1.6 5 5" /></>,
  side: <><rect width="11" height="12" x="1.5" y="6" rx="2" /><rect width="7" height="12" x="15.5" y="6" rx="2" /><circle cx="19" cy="11" r="1" /></>,
  screen: <><rect width="20" height="16" x="2" y="4" rx="2.5" /><rect width="6" height="4.5" x="13" y="12.5" rx="1" fill="currentColor" /></>
}
const VIEW_NAMES: Record<SceneView, string> = { face: 'Only your face', side: 'Face beside the screen', screen: 'The screen' }

/** Who fills the picture; none lit = Zoomies decides. */
const Views = ({ chosen, act }: { chosen: SceneView | null; act(v: SceneView): void }) => (
  <span class="views" role="group" aria-label="What the video shows">
    {VIEWS.map((v) => (
      <button
        key={v} type="button" class="tool" data-on={v === chosen} aria-pressed={v === chosen} aria-label={VIEW_NAMES[v]} onClick={() => act(v)}
        title={v === chosen ? `${VIEW_NAMES[v]}, until you change it. Click again and Zoomies decides.` : `${VIEW_NAMES[v]} (${VIEW_KEYS.face} and ${VIEW_KEYS.screen.split('+').at(-1)} change it)`}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{VIEW_SHAPES[v]}</svg>
      </button>
    ))}
  </span>
)

const Tool = ({ shape, label, on, off, act }: { shape: keyof typeof SHAPES; label: string; on?: boolean; off?: boolean; act(): void }) => (
  <button type="button" class="tool" data-on={on} disabled={off} title={label} aria-label={label} onClick={act}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{SHAPES[shape]}</svg>
  </button>
)

/** What to talk about now, with checkable points, clickable links, copyable snippets, and topic jump. Never in the video. */
function TopicCard({
  topic,
  elapsedSec,
  startedAtMs,
  wide,
  act
}: {
  topic: NonNullable<HudState['topic']>
  elapsedSec: number
  startedAtMs: number
  wide: boolean
  act(a: HudAction): void
}) {
  const card = useRef<HTMLElement>(null)
  const { now, number, count, next, all, visited } = topic
  const [open, setOpen] = useState(true)
  const [big, setBig] = useState(false)
  const [outline, setOutline] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const copyTimer = useRef<number | null>(null)

  // reset the outline when a new recording begins (e.g. Start over)
  useEffect(() => {
    setOutline(false)
  }, [startedAtMs])

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => overlay.room(card.current!.offsetHeight + 8))
    watch.observe(card.current!)
    return () => {
      watch.disconnect()
      overlay.room(0)
    }
  }, [])

  const copySnippet = (text: string): void => {
    overlay.copy(text)
    setCopied(text)
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopied(null), 1400)
  }

  const parsed = now.notes.map((n, i) => ({ index: i, note: parseNote(n) }))
  const points = parsed.filter((p): p is { index: number; note: { kind: 'point'; parts: NoteSpan[] } } => p.note.kind === 'point')
  const links = parsed.filter((p): p is { index: number; note: { kind: 'link'; url: string; label: string } } => p.note.kind === 'link')
  const snippets = parsed.filter((p): p is { index: number; note: { kind: 'snippet'; text: string } } => p.note.kind === 'snippet')
  const allUrls = topicLinks(now)
  const visitedSet = new Set(visited)

  return (
    <section class="topic" ref={card} data-views={wide} data-big={big} aria-label="Topic">
      <div class="topic-progress" aria-hidden="true">
        <i style={{ width: `${(number / Math.max(1, count)) * 100}%` }} />
      </div>
      <header>
        <h1 title={now.title}>{now.title}</h1>
        <span class="topic-timer" title="Time on this topic">{clock(elapsedSec)}</span>
        <button
          type="button"
          class="topic-step"
          data-on={outline}
          title="Jump to any topic"
          aria-expanded={outline}
          onClick={() => {
            setOpen(true)
            setOutline((v) => !v)
          }}
        >
          <span>{number}/{count}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d={outline ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6'} /></svg>
        </button>
        <button
          type="button"
          class="tool text-size"
          data-on={big}
          aria-label={big ? 'Smaller text' : 'Larger text'}
          title={big ? 'Smaller text' : 'Larger text for reading on camera'}
          onClick={() => setBig((v) => !v)}
        >
          <span>A+</span>
        </button>
        <button type="button" class="tool" aria-label={open ? 'Hide the notes' : 'Show the notes'} title={open ? 'Hide the notes' : 'Show the notes'} onClick={() => setOpen(!open)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d={open ? 'm6 9 6 6 6-6' : 'm6 15 6-6 6 6'} /></svg>
        </button>
        <Tool shape="back" label={`One topic back (${TOPIC_KEYS.back})`} off={number === 1} act={() => act('back')} />
        <Tool shape="next" label={`Next topic (${TOPIC_KEYS.next})`} off={next === null} act={() => act('next')} />
      </header>

      {open && outline && all.length > 0 && (
        <ol class="topic-outline" aria-label="All topics">
          {all.map((title, i) => {
            const current = i === number - 1
            const seen = visitedSet.has(i) && !current
            return (
              <li key={i}>
                <button
                  type="button"
                  class="outline-item"
                  data-current={current}
                  data-seen={seen}
                  onClick={() => {
                    overlay.jump(i)
                    setOutline(false)
                  }}
                >
                  <span class="outline-num">{i + 1}</span>
                  <span class="outline-title">{title}</span>
                  {seen && (
                    <svg class="outline-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                  )}
                </button>
              </li>
            )
          })}
        </ol>
      )}

      {open && !outline && (
        <div class="topic-body">
          {points.length > 0 && (
            <ul class="topic-points">
              {points.map(({ index, note }) => {
                const checked = hud.value?.checkedPoints?.includes(index) ?? false
                return (
                  <li key={index} class="topic-point" data-done={checked} onClick={() => overlay.togglePoint(number, index)}>
                    <span class="point-box" aria-hidden="true">
                      {checked && (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                      )}
                    </span>
                    <span class="point-text">
                      {note.parts.map((p, k) =>
                        p.kind === 'link' ? (
                          <a
                            key={k}
                            role="link"
                            title={p.url}
                            onClick={(e) => {
                              e.stopPropagation()
                              overlay.link(p.url)
                            }}
                          >
                            {p.label}
                          </a>
                        ) : p.kind === 'snippet' ? (
                          <button
                            key={k}
                            type="button"
                            class="inline-snippet"
                            data-copied={copied === p.text}
                            title="Click to copy"
                            onClick={(e) => {
                              e.stopPropagation()
                              copySnippet(p.text)
                            }}
                          >
                            {copied === p.text ? 'Copied' : p.text}
                          </button>
                        ) : (
                          p.text
                        )
                      )}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}

          {(links.length > 0 || snippets.length > 0) && (
            <div class="topic-materials">
              {links.map(({ index, note }) => (
                <button
                  key={`l-${index}`}
                  type="button"
                  class="mat-chip link"
                  title={note.url}
                  onClick={() => overlay.link(note.url)}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3" /></svg>
                  <span>{note.label}</span>
                </button>
              ))}
              {allUrls.length >= 2 && (
                <button
                  type="button"
                  class="mat-chip open-all"
                  title={`Open all ${allUrls.length} links in browser`}
                  onClick={() => {
                    for (const u of allUrls) overlay.link(u)
                  }}
                >
                  Open all ({allUrls.length})
                </button>
              )}
              {snippets.map(({ index, note }) => {
                const isCopied = copied === note.text
                return (
                  <button
                    key={`s-${index}`}
                    type="button"
                    class="mat-chip snippet"
                    data-copied={isCopied}
                    title={`Click to copy: ${note.text}`}
                    onClick={() => copySnippet(note.text)}
                  >
                    {isCopied ? (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                    ) : (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="12" height="12" x="9" y="9" rx="2" /><path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2" /></svg>
                    )}
                    <span>{isCopied ? 'Copied' : note.text}</span>
                  </button>
                )
              })}
            </div>
          )}

          {next !== null ? (
            <button type="button" class="then next-btn" title={`Go to next topic (${TOPIC_KEYS.next})`} onClick={() => act('next')}>
              Next: {next}
            </button>
          ) : (
            <p class="then">Last topic</p>
          )}
        </div>
      )}
    </section>
  )
}

/** for so long the button says that it was heard */
const HEARD_MS = 1600

/** After a slip: what was said last is marked, and cut when the recording ends if it is clear where it began. The tick is for whoever pressed the key and only glances here. */
function MistakeButton({ count, off, act }: { count: number; off: boolean; act(): void }) {
  const [heard, setHeard] = useState(false)
  useEffect(() => {
    if (count === 0) return
    setHeard(true)
    const timer = window.setTimeout(() => setHeard(false), HEARD_MS)
    return () => window.clearTimeout(timer)
  }, [count])
  const label = heard ? 'Marked. Say it again.' : `That went wrong (${MISTAKE_KEYS.mistake}): marks what you said last, to be cut out. Then say it again`
  return (
    <button type="button" class={heard ? 'tool marked' : 'tool'} disabled={off} title={label} aria-label={label} onClick={act}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{SHAPES[heard ? 'marked' : 'mistake']}</svg>
    </button>
  )
}

const BARS = [0.12, 0.3, 0.48, 0.66]

function Bar() {
  const state = hud.value
  /** both throw the recording away, so one press is not enough */
  const [sure, setSure] = useState<'restart' | 'discard' | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 200)
    return () => window.clearInterval(timer)
  }, [])
  if (!state) return null
  const act = (a: HudAction): void => {
    setSure(null)
    overlay.act(a)
  }
  const paused = state.pausedSinceMs !== null
  const totalSec = recordedSec(state, Date.now())
  return (
    <>
    {state.topic && !state.finishing && (
      <TopicCard
        topic={state.topic}
        elapsedSec={Math.max(0, totalSec - state.topic.sinceSec)}
        startedAtMs={state.startedAtMs}
        wide={state.view !== undefined}
        act={act}
      />
    )}
    <div class="hud" data-paused={paused} data-views={state.view !== undefined} onPointerEnter={() => overlay.hover(true)} onPointerLeave={() => { setSure(null); overlay.hover(false) }}>
      {state.finishing ? (
        <p class="note">Preparing your video…</p>
      ) : sure ? (
        <>
          <p class="note">{sure === 'restart' ? 'Start over from zero?' : 'Delete this recording?'}</p>
          <button type="button" class="word strong" onClick={() => act(sure)}>{sure === 'restart' ? 'Start over' : 'Delete'}</button>
          <button type="button" class="word" onClick={() => setSure(null)}>Keep</button>
        </>
      ) : (
        <>
          <span class="light" />
          <span class="time">{clock(recordedSec(state, Date.now()))}</span>
          {state.mic && <span class="meter" aria-hidden="true">{BARS.map((at) => <i key={at} style={{ '--at': at }} />)}</span>}
          <span class="grow" />
          {state.view !== undefined && <Views chosen={state.view} act={act} />}
          {!state.cameraOnly && <Tool shape={state.zoomed ? 'zoomOut' : 'zoomIn'} on={state.zoomed} label={`${state.zoomed ? 'Zoom out' : 'Zoom in where the pointer was'} (${ZOOM_SHORTCUT}). Hold Ctrl+Alt for more: wheel, drag, click`} act={() => act('zoom')} />}
          <MistakeButton count={state.mistakes ?? 0} off={paused} act={() => act('mistake')} />
          <Tool shape={paused ? 'resume' : 'pause'} label={paused ? 'Go on' : 'Pause'} act={() => act('pause')} />
          <Tool shape="restart" label="Start over" act={() => setSure('restart')} />
          <Tool shape="discard" label="Delete" act={() => setSure('discard')} />
          <button type="button" class="stop" title="Finish (Ctrl+Shift+X)" onClick={() => act('stop')}><i />Stop</button>
        </>
      )}
    </div>
    </>
  )
}

render(<Bar />, document.querySelector('#app')!)
