import { useLayoutEffect, useState } from 'preact/hooks'
import type { RefObject } from 'preact'
import { clock } from '../shared/edit/timeAxis'
import type { Overlay, ScreenSize } from '../shared/recording/types'
import { overlayRect } from '../shared/render/overlays'
import type { EditorSession } from './editorSession'
import { drag, Group, Icon, Segmented, Slider, Switch } from './ui'

/** Pictures and videos on top of the video: the panel, and the frame to move one in the preview. */

const SMALLEST = 0.05
/** the middle of the picture catches one that comes this close */
const CATCH = 0.015
const part = (v: number): number => (Math.abs(v - 0.5) < CATCH ? 0.5 : Math.min(1, Math.max(0, v)))

const Thumb = ({ session, overlay: o }: { session: EditorSession; overlay: Overlay }) => {
  const url = session.load.media.folder + encodeURIComponent(o.file)
  return o.kind === 'image' ? <img src={url} alt="" /> : <video src={url} muted preload="metadata" />
}
const kindOf = (o: Overlay): string => (o.kind === 'image' ? 'Picture' : 'Video')

export function OnTop({ session }: { session: EditorSession }) {
  const chosen = session.selectedOverlay.value
  const all = session.project.value.overlays ?? []
  const add = <button type="button" class="button wide" onClick={() => void session.addOverlay()}><Icon name="plus" />Add a picture or video here</button>
  if (!chosen) {
    return (
      <Group>
        <p class="fine">Lies on top of the video for a while, and your voice goes on under it. The sound of a video on top is not used.</p>
        {all.length > 0 && (
          <div class="top-list">
            {all.map((o) => (
              <button type="button" key={o.id} onClick={() => session.selectOverlay(o.id)}>
                <Thumb session={session} overlay={o} />
                <span>{kindOf(o)}<small class="tabular">{clock(o.start, 1)} to {clock(o.end, 1)}</small></span>
              </button>
            ))}
          </div>
        )}
        {add}
      </Group>
    )
  }
  const { place } = chosen
  return (
    <>
      <Group title={`${kindOf(chosen)}, ${clock(chosen.start, 1)} to ${clock(chosen.end, 1)}`}>
        <div class="top-picture"><Thumb session={session} overlay={chosen} /></div>
        <Segmented
          label="Size on the video" value={place ? 'part' : 'fill'}
          onChange={(v) => session.changeOverlay(chosen, { place: v === 'fill' ? undefined : (place ?? { x: 0.5, y: 0.5, w: 0.5 }) })}
          options={[{ value: 'fill', label: 'Fills the video' }, { value: 'part', label: 'Only a part' }]}
        />
        {place && (
          <>
            <Slider label="Size" value={place.w} min={SMALLEST} max={1} step={0.01} normal={0.5} onChange={(w) => session.changeOverlay(chosen, { place: { ...place, w } }, 'overlay-size')} />
            <p class="fine">Drag it in the video to move it, and a corner to change its size.</p>
          </>
        )}
        {session.load.media.webcam && (
          <Switch on={chosen.camera === true} label="Keep the camera in front" onChange={(camera) => session.changeOverlay(chosen, { camera })} />
        )}
      </Group>
      <div class="row">
        <button type="button" class="button" onClick={() => session.deleteOverlay(chosen)}><Icon name="trash" />Remove</button>
        <button type="button" class="button quiet" onClick={() => (session.selection.value = null)}>Done</button>
      </div>
    </>
  )
}

/** Where the picture of the preview is, for what lies exactly over it. */
export function useCanvasBox(canvas: RefObject<HTMLCanvasElement | null>): { left: number; top: number; width: number; height: number } {
  const [at, setAt] = useState({ left: 0, top: 0, width: 0, height: 0 })
  useLayoutEffect(() => {
    const c = canvas.current!
    const measure = (): void => setAt({ left: c.offsetLeft, top: c.offsetTop, width: c.offsetWidth, height: c.offsetHeight })
    const watch = new ResizeObserver(measure)
    watch.observe(c)
    watch.observe(c.parentElement!)
    measure()
    return () => watch.disconnect()
  }, [])
  return at
}

/** The frame around the chosen one, exactly over the preview. */
export function TopFrame({ session, canvas }: { session: EditorSession; canvas: RefObject<HTMLCanvasElement | null> }) {
  const at = useCanvasBox(canvas)
  const o = session.selectedOverlay.value
  const { moment } = session.time.value
  const out: ScreenSize = { width: at.width, height: at.height }
  const r = o?.place && at.width > 0 && moment >= o.start && moment < o.end ? overlayRect(o, out) : null
  if (!o?.place || !r) return null
  const { place } = o
  const put = (next: Partial<NonNullable<Overlay['place']>>, key: string): void => session.changeOverlay(o, { place: { ...place, ...next } }, key)
  const move = (e: PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const key = `top-move-${Date.now()}`
    drag(e, (dx, dy) => put({ x: part(place.x + dx / out.width), y: part(place.y + dy / out.height) }, key))
  }
  /** the middle stays where it is */
  const size = (e: PointerEvent, side: 1 | -1): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const key = `top-size-${Date.now()}`
    drag(e, (dx) => put({ w: Math.min(1, Math.max(SMALLEST, place.w + (2 * side * dx) / out.width)) }, key))
  }
  const nudge = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    put({ x: Math.min(1, Math.max(0, place.x + by[0]! * 0.01)), y: Math.min(1, Math.max(0, place.y + by[1]! * 0.01)) }, 'top-nudge')
  }
  return (
    <div class="top-stage" style={{ left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` }}>
      <div
        class="top-frame" tabIndex={0} role="application" aria-label="Place on the video. Move it with the arrow keys." onPointerDown={move} onKeyDown={nudge}
        style={{ left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }}
      >
        {(['tl', 'tr', 'bl', 'br'] as const).map((c) => <i key={c} class={c} onPointerDown={(e) => size(e, c.endsWith('r') ? 1 : -1)} />)}
      </div>
    </div>
  )
}
