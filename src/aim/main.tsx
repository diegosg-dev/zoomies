import '@fontsource-variable/mona-sans/wdth.css'
import './aim.css'
import { signal } from '@preact/signals'
import { render } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { cameraOf, placeFrame, placeIn, press, wheelSteps } from '../liveView/gestures'
import type { AimApi, LiveState } from '../shared/ipc'
import type { CameraState } from '../shared/planner/zoomPlanner'
import { LiveCamera, zoomOnArea, type HeldZoom } from '../shared/planner/liveCamera'

const { aim } = window as unknown as { aim: AimApi }
const seconds = (): number => performance.now() / 1000

// listening before anything is drawn, so that the first message is never missed
const camera = new LiveCamera()
const state = signal<LiveState | null>(null)
const shown = signal(false)
/** a zoom is on, by hand or by itself */
const zoomed = signal(false)
/** what is being drawn right now; undefined = nothing */
/** what the camera showed when the keys were pressed: this window may have missed what led there */
let begun: CameraState | null = null
const drawing = signal<HeldZoom | null | undefined>(undefined)
aim.onState((s) => {
  camera.auto = s.autoZoom
  if (JSON.stringify(s.held) !== JSON.stringify(state.value?.held ?? null) || s.outs !== (state.value?.outs ?? s.outs)) {
    camera.hold(s.held, seconds())
    begun = null
  }
  state.value = s
})
aim.onInput((e) => camera.input(e, seconds()))
aim.onShown((at) => {
  shown.value = at !== null
  begun = at
  drawing.value = undefined
})

const onWheel = wheelSteps((steps, { x, y }) => aim.act({ kind: 'wheel', steps, x, y }))

function Aim() {
  const area = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const level = useRef<HTMLSpanElement>(null)
  const on = shown.value

  useEffect(() => {
    if (!on) return
    let raf = 0
    const draw = (): void => {
      const c = drawing.value === undefined ? begun ?? camera.aim(seconds()) : cameraOf(drawing.value)
      placeFrame(frame.current!, c, c.zoom > 1.01)
      zoomed.value = begun ? begun.zoom > 1.01 : camera.zoomed(seconds())
      level.current!.textContent = c.zoom > 1.01 ? `${c.zoom.toFixed(1)}×` : 'Whole'
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [on])
  useEffect(() => {
    const el = area.current!
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const pressing = useRef(false)
  const begin = (e: PointerEvent): void => {
    pressing.current = true
    press(e, {
      drag: (a, b) => (drawing.value = zoomOnArea(a, b)),
      dragged: (a, b) => {
        aim.act({ kind: 'area', zoom: zoomOnArea(a, b) })
        drawing.value = undefined
      },
      click: (at) => aim.act({ kind: 'click', ...at })
    })
  }
  const down = (e: PointerEvent): void => {
    if (e.button === 0) begin(e)
  }
  // Windows can lose the press that comes first after this window was hidden and shown again,
  // and only send what follows. The window never appears while a button is down, so that press was meant for it.
  const move = (e: PointerEvent): void => {
    if (on && !pressing.current && e.buttons & 1) begin(e)
  }
  const up = (e: PointerEvent): void => {
    if (e.button !== 0) return
    if (on && !pressing.current) aim.act({ kind: 'click', ...placeIn(e, e.currentTarget as HTMLElement) })
    pressing.current = false
  }
  return (
    <div class="aim" ref={area} data-shown={on} data-drawing={drawing.value !== undefined} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => (pressing.current = false)}>
      <div class="frame" ref={frame} />
      <div class="edge" />
      <div class="hint">
        <span class="level" ref={level} />
        <span><b>Wheel</b> closer or wider</span>
        <span><b>Drag</b> show this area</span>
        <span><b>Click</b> {zoomed.value ? 'back to the whole picture' : 'zoom in here'}</span>
      </div>
    </div>
  )
}

render(<Aim />, document.querySelector('#app')!)
