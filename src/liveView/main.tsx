import '@fontsource-variable/mona-sans/wdth.css'
import './liveView.css'
import { signal } from '@preact/signals'
import { render, type ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { DEFAULT_PRESENTER, type PresenterSettings, TOPIC_KEYS, VIEW_KEYS, type HudState, type LiveState, type LiveViewApi } from '../shared/ipc'
import { LiveCamera, NORMAL_ZOOM, zoomOnArea, type HeldZoom } from '../shared/planner/liveCamera'
import { VIEWS, ZOOM_SPEEDS, type SceneView, type ZoomSpeed } from '../shared/recording/types'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { LivePictureView } from '../shared/render/livePicture'
import { recordedSec } from '../shared/recorder/hudTime'
import { parseNote, topicLinks, type NoteSpan } from '../shared/recorder/topics'
import { cameraOf, placeFrame, press, wheelSteps, type Point } from './gestures'
import { openLiveWebcam } from './webcam'

const { liveView } = window as unknown as { liveView: LiveViewApi }
const seconds = (): number => performance.now() / 1000

// listening before anything is drawn, so that the first message is never missed
const camera = new LiveCamera()
const state = signal<LiveState | null>(null)
const preferences = signal(DEFAULT_PRESENTER)
liveView.onState((s) => {
  if (!state.value && s.presenter) preferences.value = s.presenter
  camera.auto = s.autoZoom
  camera.speed = s.speed
  // the same zoom again must not take the camera back to where it began
  if (JSON.stringify(s.held) !== JSON.stringify(state.value?.held ?? null) || s.outs !== (state.value?.outs ?? s.outs)) camera.hold(s.held, seconds())
  state.value = s
})
liveView.onInput((e) => camera.input(e, seconds()))

type View = 'result' | 'screen'

/** the user can direct the camera now */
const ready = (): boolean => !!state.value?.hud && !state.value.hud.finishing

/** The filmed picture: as the camera shows it, or whole with a frame around what the camera shows. */
function Picture({ view }: { view: View }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const camVideo = useRef<HTMLVideoElement>(null)
  /** Electron's own, slower pictures, where the fast ones do not exist */
  const [slow, setSlow] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLDivElement>(null)
  const shown = useRef<CameraState>(cameraOf(null))
  /** the area being drawn; undefined = none */
  const drawn = useRef<HeldZoom | null | undefined>(undefined)
  const [shape, setShape] = useState(16 / 9)
  const [camShape, setCamShape] = useState(16 / 9)
  const [camStream, setCamStream] = useState<MediaStream | null>(null)
  const [camBlocked, setCamBlocked] = useState(false)
  const [gone, setGone] = useState(false)
  const s = state.value
  const webcam = s?.webcam
  const finishing = s?.hud?.finishing === true
  const sceneView: SceneView = view === 'result' && webcam ? (s?.hud?.view ?? 'screen') : 'screen'
  const webcamId = webcam?.id ?? null
  const webcamLabel = webcam?.label ?? ''
  const webcamReady = webcam?.ready === true

  useEffect(() => {
    const c = canvas.current!
    const view = new LivePictureView(c, () => setShape(c.width / c.height))
    liveView.pictures.watch(null, (p) => {
      if (p === 'gone') setGone(true)
      else if (p === 'unavailable') setSlow(true)
      else view.add(p)
    })
    return () => {
      liveView.pictures.stop()
      view.close()
    }
  }, [])

  useEffect(() => {
    if (!webcamReady || finishing) {
      setCamStream(null)
      setCamBlocked(false)
      return
    }
    let stopped = false
    let mine: MediaStream | null = null
    const release = (): void => {
      mine?.getTracks().forEach((t) => t.stop())
      mine = null
    }
    window.addEventListener('pagehide', release)
    openLiveWebcam(navigator.mediaDevices, { id: webcamId, ...(webcamLabel ? { label: webcamLabel } : {}) }).then(
      (stream) => {
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        mine = stream
        setCamBlocked(false)
        setCamStream(stream)
      },
      (e: unknown) => {
        if (stopped) return
        console.error('live view camera:', e)
        setCamBlocked(true)
      }
    )
    return () => {
      stopped = true
      window.removeEventListener('pagehide', release)
      release()
      setCamStream(null)
    }
  }, [webcamId, webcamLabel, webcamReady, finishing])

  useEffect(() => {
    if (camVideo.current) camVideo.current.srcObject = camStream
  }, [camStream])

  useEffect(() => {
    if (!slow) return
    const v = video.current!
    navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 30 }, width: { max: 1920 } }, audio: false }).then(
      (stream) => {
        v.srcObject = stream
        stream.getVideoTracks()[0]?.addEventListener('ended', () => setGone(true))
      },
      (e: unknown) => {
        console.error('live view:', e)
        setGone(true)
      }
    )
  }, [slow])

  useEffect(() => {
    let raf = 0
    const draw = (): void => {
      const c = camera.step(seconds())
      shown.current = c
      const moved = view === 'result' ? `scale(${c.zoom}) translate(${(0.5 - c.cx) * 100}%, ${(0.5 - c.cy) * 100}%)` : ''
      for (const el of [canvas.current, video.current]) if (el) el.style.transform = moved
      const f = drawn.current === undefined ? c : cameraOf(drawn.current)
      placeFrame(frame.current!, f, view === 'screen' && f.zoom > 1.02)
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [view])

  /** a place in the picture as a place on the filmed screen */
  const onScreen = (p: Point): Point => {
    const c = shown.current
    return view === 'screen' ? p : { x: c.cx + (p.x - 0.5) / c.zoom, y: c.cy + (p.y - 0.5) / c.zoom }
  }
  useEffect(() => {
    const el = picture.current!
    const turn = wheelSteps((steps, at) => {
      const p = onScreen(at)
      if (ready()) liveView.zoomBy(steps, p.x, p.y)
    })
    el.addEventListener('wheel', turn, { passive: false })
    return () => el.removeEventListener('wheel', turn)
  }, [view])

  const down = (e: PointerEvent): void => {
    if (e.button !== 0 || !ready()) return
    const c = shown.current
    if (view === 'screen') {
      return press(e, {
        drag: (a, b) => (drawn.current = zoomOnArea(a, b)),
        dragged: (a, b) => {
          drawn.current = undefined
          liveView.hold(zoomOnArea(a, b))
        },
        click: ({ x, y }) => {
          const { held } = state.value!
          const zoomed = camera.zoomed(seconds())
          const inside = Math.abs(x - c.cx) < 0.5 / c.zoom && Math.abs(y - c.cy) < 0.5 / c.zoom
          liveView.hold(zoomed && inside ? null : { x, y, still: true, zoom: held?.zoom ?? NORMAL_ZOOM })
        }
      })
    }
    let last = 0
    const pan = (a: Point, b: Point): void => {
      if (c.zoom > 1.02) liveView.hold({ x: c.cx - (b.x - a.x) / c.zoom, y: c.cy - (b.y - a.y) / c.zoom, still: true, zoom: state.value!.held?.zoom ?? c.zoom })
    }
    press(e, {
      drag: (a, b) => {
        if (performance.now() - last < 30) return
        last = performance.now()
        pan(a, b)
      },
      dragged: pan,
      click: (at) => liveView.hold(camera.zoomed(seconds()) ? null : { ...onScreen(at), still: true, zoom: NORMAL_ZOOM })
    })
  }
  return (
    <div class="room">
      <div class="picture" style={{ '--shape': shape, '--cam-shape': camShape }} data-scene={sceneView}>
        <div class="screen-stage" ref={picture} data-held={!!s?.hud?.zoomed} data-view={view} onPointerDown={down}>
          {slow ? (
            <video
              ref={video} autoplay muted playsInline
              onResize={(e) => e.currentTarget.videoHeight > 0 && setShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
            />
          ) : <canvas ref={canvas} />}
          <div class="frame" ref={frame} />
          {gone && <p class="gone">There is no live picture right now. The recording goes on.</p>}
        </div>
        {webcam && (
          <div class="webcam-stage" data-ready={camStream !== null} data-blocked={camBlocked}>
            {camBlocked ? (
              <p class="webcam-note">Camera preview unavailable</p>
            ) : (
              <video
                ref={camVideo}
                autoplay
                muted
                playsInline
                onLoadedMetadata={(e) => e.currentTarget.videoHeight > 0 && setCamShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
                onResize={(e) => e.currentTarget.videoHeight > 0 && setCamShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Time() {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 200)
    return () => window.clearInterval(timer)
  }, [])
  const hud = state.value?.hud
  if (!hud) return <span class="time">Get ready…</span>
  if (hud.finishing) return <span class="time">Preparing your video…</span>
  const paused = hud.pausedSinceMs !== null
  return <span class="time" data-paused={paused}><i />{clock(recordedSec(hud, Date.now()))}{paused && ' paused'}</span>
}

const help = (held: boolean, view: View): string =>
  view === 'screen' ? 'Draw a frame around what the video should show, or click a place. Turn the wheel for closer or wider.'
  : held ? 'Drag the picture to move, turn the wheel for closer or wider, click to go back.'
  : 'Click a place or turn the wheel over it to zoom in there.'

const LEVELS = [1, 1.5, 2, 3]
const SPEEDS: Record<ZoomSpeed, string> = { calm: 'Calm', normal: 'Normal', quick: 'Quick', instant: 'Instant' }
const VIEW_SHAPES: Record<SceneView, ComponentChildren> = {
  face: <><rect width="20" height="16" x="2" y="4" rx="2.5" /><circle cx="12" cy="10.5" r="2.5" /><path d="M7 20c.4-3.4 2.3-5 5-5s4.6 1.6 5 5" /></>,
  side: <><rect width="11" height="12" x="1.5" y="6" rx="2" /><rect width="7" height="12" x="15.5" y="6" rx="2" /><circle cx="19" cy="11" r="1" /></>,
  screen: <><rect width="20" height="16" x="2" y="4" rx="2.5" /><rect width="6" height="4.5" x="13" y="12.5" rx="1" fill="currentColor" /></>
}
const VIEW_NAMES: Record<SceneView, string> = { face: 'Only your face', side: 'Face beside the screen', screen: 'The screen' }

const Switch = (p: { label: string; on: boolean; off?: boolean; set(on: boolean): void }) => (
  <label data-off={p.off}>
    {p.label}
    <input type="checkbox" role="switch" checked={p.on} disabled={p.off} onChange={(e) => p.set(e.currentTarget.checked)} />
  </label>
)

function Customize() {
  const prefs = preferences.value
  const change = (patch: Partial<PresenterSettings>): void => {
    preferences.value = { ...prefs, ...patch }
    liveView.configure(preferences.value)
  }
  return (
    <div class="customize">
      <label>Text
        <input type="range" min="16" max="32" value={prefs.size}
          onInput={(e) => { preferences.value = { ...preferences.value, size: e.currentTarget.valueAsNumber } }}
          onChange={() => liveView.configure(preferences.value)} />
        {prefs.size}
      </label>
      <Switch label="Swap sides" on={prefs.swap} set={(swap) => change({ swap })} />
      <Switch label="Materials" on={prefs.materials} set={(materials) => change({ materials })} />
      <Switch label="Topics on filmed screen" on={prefs.mirror} set={(mirror) => change({ mirror })} />
    </div>
  )
}

function TopicsPanel({ hud }: { hud: HudState }) {
  const topic = hud.topic!
  const { now, number, count, next, all, visited, sinceSec } = topic
  const currentRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    currentRow.current?.scrollIntoView({ block: 'nearest' })
  }, [number])
  const [copied, setCopied] = useState<string | null>(null)
  const [, tick] = useState(0)
  const copyTimer = useRef<number | null>(null)

  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 250)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  const copySnippet = (text: string): void => {
    liveView.topicCopy(text)
    setCopied(text)
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopied(null), 1400)
  }

  const elapsedSec = Math.max(0, recordedSec(hud, Date.now()) - sinceSec)
  const parsed = now.notes.map((n, i) => ({ index: i, note: parseNote(n) }))
  const points = parsed.filter((p): p is { index: number; note: { kind: 'point'; parts: NoteSpan[] } } => p.note.kind === 'point')
  const links = parsed.filter((p): p is { index: number; note: { kind: 'link'; url: string; label: string } } => p.note.kind === 'link')
  const snippets = parsed.filter((p): p is { index: number; note: { kind: 'snippet'; text: string } } => p.note.kind === 'snippet')
  const allUrls = topicLinks(now)
  const visitedSet = new Set(visited)

  return (
    <aside class="topics-panel" aria-label="Presenter" style={{ '--reading': preferences.value.size + 'px' }}>
      <div class="tp-active" key={number}>
        <div class="tp-head">
          <span class="tp-step">Topic {number} / {count}</span>
          <span class="tp-timer" title="Time on this topic">{clock(elapsedSec)}</span>
        </div>
        <h2 class="tp-title" title={now.title}>{now.title}</h2>

        {points.length > 0 && (
          <ul class="tp-points">
            {points.map(({ index, note }) => {
              const checked = hud.checkedPoints?.includes(index) ?? false
              return (
                <li key={index} class="tp-point" data-done={checked} onClick={() => liveView.togglePoint(number, index)}>
                  <span class="tp-box" aria-hidden="true">
                    {checked && (
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                    )}
                  </span>
                  <span class="tp-pt-text">
                    {note.parts.map((p, k) =>
                      p.kind === 'link' ? (
                        <a
                          key={k}
                          role="link"
                          title={p.url}
                          onClick={(e) => {
                            e.stopPropagation()
                            liveView.topicLink(p.url)
                          }}
                        >
                          {p.label}
                        </a>
                      ) : p.kind === 'snippet' ? (
                        <button
                          key={k}
                          type="button"
                          class="tp-inline-snip"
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

        {preferences.value.materials && (links.length > 0 || snippets.length > 0) && (
          <div class="tp-mats">
            <div class="tp-label">Materials</div>
            {links.map(({ index, note }) => (
              <button key={`l-${index}`} type="button" class="tp-chip link" title={note.url} onClick={() => liveView.topicLink(note.url)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3" /></svg>
                <span>{note.label}</span>
              </button>
            ))}
            {allUrls.length >= 2 && (
              <button
                type="button"
                class="tp-chip open-all"
                title={`Open all ${allUrls.length} links in browser`}
                onClick={() => {
                  for (const u of allUrls) liveView.topicLink(u)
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
                  class="tp-chip snippet"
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

      </div>
      <div class="tp-nav">
          <button type="button" class="tp-nav-btn" disabled={number === 1} title={`Previous topic (${TOPIC_KEYS.back})`} onClick={() => liveView.topicStep('back')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
            Back
          </button>
          <button type="button" class="tp-nav-btn primary" disabled={next === null} title={`Next topic (${TOPIC_KEYS.next})`} onClick={() => liveView.topicStep('next')}>
            <span>{next ? `Next: ${next}` : 'Last topic'}</span>
            {next && <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6" /></svg>}
          </button>
      </div>

      <div class="tp-rundown">
        <div class="tp-rundown-head">Rundown</div>
        <ol class="tp-outline">
          {all.map((title, i) => {
            const current = i === number - 1
            const seen = visitedSet.has(i) && !current
            return (
              <li key={i}>
                <button
                  type="button"
                  class="tp-out-item"
                  ref={current ? currentRow : undefined}
                  aria-current={current ? 'step' : undefined}
                  data-current={current}
                  data-seen={seen}
                  onClick={() => liveView.topicJump(i)}
                >
                  <span class="tp-out-num">{i + 1}</span>
                  <span class="tp-out-title">{title}</span>
                  {seen && (
                    <svg class="tp-out-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                  )}
                </button>
              </li>
            )
          })}
        </ol>
      </div>
    </aside>
  )
}

function LiveView() {
  const [view, setView] = useState<View>('result')
  const [showTopics, setShowTopics] = useState(true)
  const s = state.value
  const [customize, setCustomize] = useState(false)
  const hasTopics = !!(s?.hud?.topic && !s.hud.finishing)
  const panelOpen = hasTopics && showTopics
  const prefs = preferences.value
  useEffect(() => {
    liveView.showHudTopics(!panelOpen || prefs.mirror)
  }, [panelOpen, prefs.mirror])
  if (!s) return null
  const tab = (v: View, label: string) => <button type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}>{label}</button>
  return (
    <div class="live-view" onPointerEnter={() => liveView.hover(true)} onPointerLeave={() => liveView.hover(false)}>
      <header>
        <Time />
        {hasTopics && <button class="topics-toggle" onClick={() => liveView.pause()}>
          {s.hud!.pausedSinceMs === null ? 'Pause' : 'Resume'}
        </button>}
        <div class="tabs" role="radiogroup" aria-label="What to show">{tab('result', 'With zooms')}{tab('screen', 'Whole screen')}</div>
        {s.hud?.view !== undefined && (
          <div class="tabs views" role="group" aria-label="What the video shows">
            {VIEWS.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={s.hud!.view === v}
                aria-label={VIEW_NAMES[v]}
                disabled={!ready()}
                title={s.hud!.view === v ? `${VIEW_NAMES[v]}, until you change it. Click again and Zoomies decides.` : `${VIEW_NAMES[v]} (${VIEW_KEYS.face} and ${VIEW_KEYS.screen.split('+').at(-1)} change it)`}
                onClick={() => liveView.setView(v)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{VIEW_SHAPES[v]}</svg>
              </button>
            ))}
          </div>
        )}
        <div class="head-right">
          {panelOpen && <button class="topics-toggle" aria-expanded={customize} onClick={() => setCustomize(!customize)}>Customize</button>}
          {hasTopics && (
            <button
              type="button"
              class="topics-toggle"
              aria-pressed={showTopics}
              title={showTopics ? 'Hide topics panel' : 'Show topics panel'}
              onClick={() => setShowTopics((v) => !v)}
            >
              Presenter
            </button>
          )}
          <button type="button" class="close" title="Close the live view. The recording goes on." aria-label="Close the live view" onClick={() => liveView.close()}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
      </header>
      <div class="stage" data-topics={panelOpen} data-swap={prefs.swap}>
        {panelOpen && customize && <Customize />}
        <Picture view={view} />
        {panelOpen && <TopicsPanel hud={s.hud!} />}
      </div>
      <footer>
        <div class="tools" data-off={!ready()}>
          <div class="tabs" role="group" aria-label="How close">
            {LEVELS.map((v) => (
              <button key={v} type="button" aria-pressed={v === 1 ? !s.hud?.zoomed : Math.abs((s.held?.zoom ?? 0) - v) < 0.05} disabled={!ready()} onClick={() => liveView.level(v)}>
                {v === 1 ? 'Whole' : `${v}×`}
              </button>
            ))}
          </div>
          <Switch label="Follow the mouse" on={s.held ? !s.held.still : false} off={!s.held} set={(on) => liveView.follow(on)} />
          <Switch label="Automatic zooms" on={s.autoZoom} set={(on) => liveView.setAutoZoom(on)} />
          <label>
            Speed
            <select value={s.speed} onChange={(e) => liveView.setSpeed(e.currentTarget.value as ZoomSpeed)}>
              {ZOOM_SPEEDS.map((v) => <option key={v} value={v}>{SPEEDS[v]}</option>)}
            </select>
          </label>
        </div>
        <p title="The finished video moves a little earlier and softer, because it knows what comes next.">
          {help(!!s.hud?.zoomed, view)} On the filmed screen: hold <b>Ctrl+Alt</b>.
        </p>
      </footer>
    </div>
  )
}

render(<LiveView />, document.querySelector('#app')!)
