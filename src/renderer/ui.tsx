import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { dropToast, toasts } from './store'

/** Line icons on a 24 grid (Lucide shapes), one weight everywhere. */
const ICONS = {
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
  window: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M2 9h20M6 6.5h.01M9 6.5h.01"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>',
  micOff: '<path d="m2 2 20 20M18.9 13.2A7.1 7.1 0 0 0 19 12v-2M5 10v2a7 7 0 0 0 12 5M15 9.3V5a3 3 0 0 0-5.7-1.3M9 9v3a3 3 0 0 0 5.1 2.1M12 19v3"/>',
  speaker: '<path d="M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
  speakerOff: '<path d="M11 5 6 9H2v6h4l5 4V5ZM22 9l-6 6M16 9l6 6"/>',
  camera: '<path d="m16 10 6-3v10l-6-3"/><rect width="14" height="12" x="2" y="6" rx="2"/>',
  cameraOff: '<path d="M10.7 6H14a2 2 0 0 1 2 2v3.3l6-4.3v10M2 2l20 20M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3ZM12 9v4M12 17h.01"/>',
  play: '<path fill="currentColor" d="M7 4.5v15l12-7.5z"/>',
  pause: '<path fill="currentColor" d="M7 5h3v14H7zM14 5h3v14h-3z"/>',
  toStart: '<path d="M6 5v14M19 5 9 12l10 7z"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="2.6"/>',
  pencil: '<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2 2.5 21.5l5.3-1.3ZM15 5l4 4"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  gear: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  export: '<path d="M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  look: '<rect width="18" height="18" x="3" y="3" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  hide: '<path d="M10.7 5.100A10.700 10.700 0 0 1 22 12a11 11 0 0 1-2.200 3.400M6.600 6.600A11 11 0 0 0 2 12c1.700 4 5.500 7 10 7a10.500 10.500 0 0 0 5.400-1.600M14.100 14.100a3 3 0 0 1-4.200-4.200M2 2l20 20"/>',
  faster: '<path d="m13 6 7 6-7 6zM4 6l7 6-7 6z"/>',
  zoom: '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><rect x="8" y="9" width="8" height="6" rx="1"/>',
  glass: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m21 21-5.7-5.7"/>',
  cursor: '<path d="m4 4 6.5 16 2.3-6.8 6.7-2.4z"/>',
  captions: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M6 14.5h5M14.5 14.5H18M6 11h2.500M11.5 11H18"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.900M14.5 14.5 20 20M8.1 8.1 12 12"/>',
  restore: '<path d="M3 12a9 9 0 1 0 9-9 9.7 9.7 0 0 0-6.7 2.700L3 8"/><path d="M3 3v5h5"/>',
  minus: '<path d="M5 12h14"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.800 1c0 2-3 2.500-3 4M12 17.500h.01"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.200L3 16M3 12a9 9 0 0 1 15.5-6.200L21 8M21 3v5h-5M3 21v-5h5"/>',
  timer: '<path d="M10 2h4M12 14l3-3"/><circle cx="12" cy="14" r="8"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 8v8M8 12h8"/>',
  stream: '<circle cx="12" cy="12" r="2"/><path d="M16.200 7.800a6 6 0 0 1 0 8.400M7.800 16.200a6 6 0 0 1 0-8.400M19 5a10 10 0 0 1 0 14M5 19A10 10 0 0 1 5 5"/>',
  face: '<rect width="20" height="16" x="2" y="4" rx="2.5"/><circle cx="12" cy="10.5" r="2.5"/><path d="M7 20c.4-3.4 2.3-5 5-5s4.6 1.6 5 5"/>',
  side: '<rect width="11" height="12" x="1.5" y="6" rx="2"/><rect width="7" height="12" x="15.5" y="6" rx="2"/><circle cx="19" cy="11" r="1"/>',
  screen: '<rect width="20" height="16" x="2" y="4" rx="2.5"/><rect fill="currentColor" width="6" height="4.5" x="13" y="12.5" rx="1"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12.500 9 5 9-5M3 17l9 5 9-5"/>',
  ask: '<path d="M12 3.500 13.900 9.600 20 11.500l-6.100 1.900L12 19.500l-1.900-6.100L4 11.500l6.100-1.900zM19 3v4M17 5h4"/>',
  chapters: '<path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="2.6"/><path d="M9 6h11M9 12h11M9 18h7"/>',
  comment: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  copy: '<rect width="12" height="12" x="9" y="9" rx="2"/><path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  arrow: '<path d="M19 19 6 6M6 14V6h8"/>',
  spotlight: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900 7 7M17 17l2.100 2.100M4.900 19.100 7 17M17 7l2.100-2.100"/>',
  mirror: '<path d="M12 3v18M8 7l-5 10h5zM16 7l5 10h-5z"/>'
} as const
export type IconName = keyof typeof ICONS

export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }) => (
  <svg
    class="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: ICONS[name] }}
  />
)

/** Zoomies' sign: a Z drawn in one go, ending in the record dot. */
export const Mark = ({ size = 20 }: { size?: number }) => (
  <svg class="mark" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M4.1 4.1H18.5L5 18h6.2" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="18.6" cy="18" r="3.5" fill="var(--accent)" />
  </svg>
)

export const Group = ({ title, children }: { title?: string; children: ComponentChildren }) => (
  <section class="group">
    {title && <h3>{title}</h3>}
    {children}
  </section>
)

/** The four corners of a viewfinder around their parent. */
export const Brackets = () => (
  <div class="brackets" aria-hidden="true"><i /><i /><i /><i /></div>
)

/** What it is above, how it is set below: so that nobody has to guess from an icon. */
export const Named = ({ what, class: cls, children }: { what: string; class?: string; children: ComponentChildren }) => (
  <span class={`dock-named ${cls ?? ''}`}><small>{what}</small><span>{children}</span></span>
)

export const Keys = ({ keys }: { keys: string }) => (
  <span class="keys">{keys.split('+').map((k) => <kbd key={k}>{k}</kbd>)}</span>
)

type ButtonProps = Omit<JSX.IntrinsicElements['button'], 'icon' | 'label'> & { icon?: IconName; label?: string }

/** Round button with only an icon; `label` is its tooltip and accessible name. */
export const IconButton = ({ icon, label, class: cls, ...rest }: ButtonProps & { icon: IconName; label: string }) => (
  <button type="button" class={`icon-button ${cls ?? ''}`} title={label} aria-label={label} {...rest}>
    <Icon name={icon} size={18} />
  </button>
)

export const Switch = ({ on, label, hint, onChange }: { on: boolean; label: string; hint?: string; onChange(on: boolean): void }) => (
  <label class="switch-row">
    <span>
      {label}
      {hint && <small>{hint}</small>}
    </span>
    <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.currentTarget.checked)} />
  </label>
)

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  /** double click goes back to it */
  normal: number
  show?: (v: number) => string
  onChange(v: number): void
}
const percent = (v: number): string => `${Math.round(v * 100)}%`

/** The whole bar is the handle: easier to hit, and label and value need no extra room. */
export const Slider = ({ label, value, min, max, step = 0.01, normal, show = percent, onChange }: SliderProps) => (
  <label
    class="slider" style={{ '--fill': (value - min) / (max - min), '--normal': (normal - min) / (max - min) }}
    title="Double-click for the normal value" onDblClick={() => onChange(normal)}
  >
    <span class="slider-label">{label}</span>
    <span class="slider-value">{show(value)}</span>
    <input
      type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={show(value)}
      onInput={(e) => onChange(Number(e.currentTarget.value))}
    />
  </label>
)

interface Choice<T> {
  value: T
  label: ComponentChildren
  title?: string
}
export function Segmented<T extends string | number>(p: { label: string; value: T; options: ReadonlyArray<Choice<T>>; disabled?: boolean; onChange(v: T): void }) {
  return (
    <div class="segmented" role="radiogroup" aria-label={p.label}>
      {p.options.map((o) => (
        <button
          type="button" key={o.value} role="radio" aria-checked={o.value === p.value} title={o.title} disabled={p.disabled}
          onClick={() => p.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A panel that opens from a button and closes on Escape, a click elsewhere, or a choice. */
export function Popover(p: {
  button(open: boolean, toggle: () => void): ComponentChildren
  children(close: () => void): ComponentChildren
  align?: 'left' | 'right' | 'center'
  side?: 'above' | 'below'
  class?: string
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      root.current?.querySelector('button')?.focus()
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])
  return (
    <div class="popover-root" ref={root}>
      {p.button(open, () => setOpen(!open))}
      {open && (
        <div class={`popover ${p.align ?? 'left'} ${p.side ?? 'below'} ${p.class ?? ''}`}>{p.children(() => setOpen(false))}</div>
      )}
    </div>
  )
}

export function Dialog(p: { label: string; class?: string; onClose(): void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref} class={`dialog ${p.class ?? ''}`} aria-label={p.label}
      onCancel={(e) => {
        e.preventDefault()
        p.onClose()
      }}
      onPointerDown={(e) => {
        if (e.target === ref.current) p.onClose()
      }}
    >
      <div class="dialog-body">{p.children}</div>
    </dialog>
  )
}

export const Toasts = () => (
  <div class="toasts" role="status">
    {toasts.value.map((t) => (
      <div key={t.id} class={`toast ${t.kind}`}>
        <Icon name={t.kind === 'error' ? 'alert' : 'check'} />
        <p>{t.text}</p>
        {t.action && (
          <button type="button" class="link" onClick={() => { t.action!.run(); dropToast(t.id) }}>{t.action.label}</button>
        )}
        <IconButton icon="x" label="Dismiss" onClick={() => dropToast(t.id)} />
      </div>
    ))}
  </div>
)

/** Follow a drag from its start until the button is released, wherever the pointer goes. */
export function drag(e: PointerEvent, move: (dx: number, dy: number, e: PointerEvent) => void, end?: (moved: boolean) => void): void {
  const { clientX, clientY } = e
  let moved = false
  const onMove = (m: PointerEvent): void => {
    if (!moved && Math.hypot(m.clientX - clientX, m.clientY - clientY) < 3) return
    moved = true
    move(m.clientX - clientX, m.clientY - clientY, m)
  }
  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    end?.(moved)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
