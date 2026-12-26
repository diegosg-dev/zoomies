import '@fontsource-variable/mona-sans/wdth.css'
import './liveView.css'
import { signal } from '@preact/signals'
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import type { LiveState, LiveViewApi } from '../shared/ipc'
import { LiveCamera, NORMAL_ZOOM, zoomOnArea, type HeldZoom } from '../shared/planner/liveCamera'
import { ZOOM_SPEEDS, type ZoomSpeed } from '../shared/recording/types'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { LivePictureView } from '../shared/render/livePicture'
import { recordedSec } from '../shared/recorder/hudTime'
import { cameraOf, placeFrame, press, wheelSteps, type Point } from './gestures'

const { liveView } = window as unknown as { liveView: LiveViewApi }
const seconds = (): number => performance.now() / 1000

// listening before anything is drawn, so that the first message is never missed
const camera = new LiveCamera()
const state = signal<LiveState | null>(null)
liveView.onState((s) => {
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
  /** Electron's own, slower pictures, where the fast ones do not exist */
  const [slow, setSlow] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLDivElement>(null)
  const shown = useRef<CameraState>(cameraOf(null))
  /** the area being drawn; undefined = none */
  const drawn = useRef<HeldZoom | null | undefined>(undefined)
  const [shape, setShape] = useState(16 / 9)
  const [gone, setGone] = useState(false)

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
      <div class="picture" ref={picture} style={{ '--shape': shape }} data-held={!!state.value?.hud?.zoomed} data-view={view} onPointerDown={down}>
        {slow ? (
          <video
            ref={video} autoplay muted playsInline
            onResize={(e) => e.currentTarget.videoHeight > 0 && setShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
          />
        ) : <canvas ref={canvas} />}
        <div class="frame" ref={frame} />
        {gone && <p class="gone">There is no live picture right now. The recording goes on.</p>}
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

const Switch = (p: { label: string; on: boolean; off?: boolean; set(on: boolean): void }) => (
  <label data-off={p.off}>
    {p.label}
    <input type="checkbox" role="switch" checked={p.on} disabled={p.off} onChange={(e) => p.set(e.currentTarget.checked)} />
  </label>
)

function LiveView() {
  const [view, setView] = useState<View>('result')
  const s = state.value
  if (!s) return null
  const tab = (v: View, label: string) => <button type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}>{label}</button>
  return (
    <div class="live-view" onPointerEnter={() => liveView.hover(true)} onPointerLeave={() => liveView.hover(false)}>
      <header>
        <Time />
        <div class="tabs" role="radiogroup" aria-label="What to show">{tab('result', 'With zooms')}{tab('screen', 'Whole screen')}</div>
        <button type="button" class="close" title="Close the live view. The recording goes on." aria-label="Close the live view" onClick={() => liveView.close()}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </header>
      <Picture view={view} />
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
