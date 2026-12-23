import '@fontsource-variable/mona-sans/wdth.css'
import './liveView.css'
import { signal } from '@preact/signals'
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { ZOOM_SHORTCUT, type LiveState, type LiveViewApi } from '../shared/ipc'
import { LiveCamera } from '../shared/planner/liveCamera'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { recordedSec } from '../shared/recorder/hudTime'

const { liveView } = window as unknown as { liveView: LiveViewApi }
const seconds = (): number => performance.now() / 1000

// listening before anything is drawn, so that the first message is never missed
const camera = new LiveCamera()
const state = signal<LiveState | null>(null)
liveView.onState((s) => {
  camera.auto = s.autoZoom
  // the same zoom again must not take the camera back to where it began
  if (JSON.stringify(s.held) !== JSON.stringify(state.value?.held ?? null)) camera.hold(s.held)
  state.value = s
})
liveView.onInput((e) => camera.input(e, seconds()))

type View = 'result' | 'screen'

/** The filmed picture: as the camera shows it, or whole with a frame around what the camera shows. */
function Picture({ view }: { view: View }) {
  const video = useRef<HTMLVideoElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const shown = useRef<CameraState>({ cx: 0.5, cy: 0.5, zoom: 1 })
  const [shape, setShape] = useState(16 / 9)
  const [gone, setGone] = useState(false)

  useEffect(() => {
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
  }, [])

  useEffect(() => {
    let raf = 0
    const draw = (): void => {
      const c = camera.step(seconds())
      shown.current = c
      video.current!.style.transform = view === 'result' ? `scale(${c.zoom}) translate(${(0.5 - c.cx) * 100}%, ${(0.5 - c.cy) * 100}%)` : ''
      const f = frame.current!
      f.style.opacity = view === 'screen' && c.zoom > 1.02 ? '1' : '0'
      f.style.left = `${(c.cx - 0.5 / c.zoom) * 100}%`
      f.style.top = `${(c.cy - 0.5 / c.zoom) * 100}%`
      f.style.width = f.style.height = `${100 / c.zoom}%`
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [view])

  const press = (e: PointerEvent): void => {
    const s = state.value
    if (e.button !== 0 || !s?.hud || s.hud.finishing) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    const c = shown.current
    if (view === 'result') return liveView.hold(s.held ? null : { x: c.cx + (x - 0.5) / c.zoom, y: c.cy + (y - 0.5) / c.zoom, still: true })
    const inside = Math.abs(x - c.cx) < 0.5 / c.zoom && Math.abs(y - c.cy) < 0.5 / c.zoom
    liveView.hold(s.held && inside ? null : { x, y, still: true })
  }
  return (
    <div class="room">
      <div class="picture" style={{ '--shape': shape }} data-held={!!state.value?.held} onPointerDown={press}>
        <video
          ref={video} autoplay muted playsInline
          onResize={(e) => e.currentTarget.videoHeight > 0 && setShape(e.currentTarget.videoWidth / e.currentTarget.videoHeight)}
        />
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
  !held ? `Click the picture to zoom in there, or press ${ZOOM_SHORTCUT} to zoom in at the pointer.`
  : view === 'result' ? 'You are zoomed in. Click the picture to go back.'
  : 'You are zoomed in. Click inside the frame to go back, or beside it to move there.'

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
        <p title="The finished video moves a little earlier and softer, because it knows what comes next.">
          {help(s.held !== null, view)}
        </p>
        <label>
          Automatic zooms
          <input type="checkbox" role="switch" checked={s.autoZoom} onChange={(e) => liveView.setAutoZoom(e.currentTarget.checked)} />
        </label>
      </footer>
    </div>
  )
}

render(<LiveView />, document.querySelector('#app')!)
