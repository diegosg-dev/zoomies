import '@fontsource-variable/mona-sans/wdth.css'
import './hud.css'
import { signal } from '@preact/signals'
import { render, type ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { VIEW_KEYS, ZOOM_SHORTCUT, type HudAction, type HudState, type OverlayApi } from '../shared/ipc'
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
  pause: <path fill="currentColor" d="M7 5h3v14H7zM14 5h3v14h-3z" />,
  resume: <path fill="currentColor" d="M7 4.5v15l12-7.5z" />,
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

const Tool = ({ shape, label, on, act }: { shape: keyof typeof SHAPES; label: string; on?: boolean; act(): void }) => (
  <button type="button" class="tool" data-on={on} title={label} aria-label={label} onClick={act}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{SHAPES[shape]}</svg>
  </button>
)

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
  return (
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
          <Tool shape={state.zoomed ? 'zoomOut' : 'zoomIn'} on={state.zoomed} label={`${state.zoomed ? 'Zoom out' : 'Zoom in where the pointer was'} (${ZOOM_SHORTCUT}). Hold Ctrl+Alt for more: wheel, drag, click`} act={() => act('zoom')} />
          <Tool shape={paused ? 'resume' : 'pause'} label={paused ? 'Go on' : 'Pause'} act={() => act('pause')} />
          <Tool shape="restart" label="Start over" act={() => setSure('restart')} />
          <Tool shape="discard" label="Delete" act={() => setSure('discard')} />
          <button type="button" class="stop" title="Finish (Ctrl+Shift+X)" onClick={() => act('stop')}><i />Stop</button>
        </>
      )}
    </div>
  )
}

render(<Bar />, document.querySelector('#app')!)
