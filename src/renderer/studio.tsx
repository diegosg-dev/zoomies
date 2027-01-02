import type { RefObject } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { CAMERA_SOURCE, type CaptureSource } from '../shared/capture/source'
import { loudness } from '../shared/audio/loudness'
import { clock } from '../shared/edit/timeAxis'
import { LivePictureView } from '../shared/render/livePicture'
import { AIM_KEYS, COUNTDOWNS, MISTAKE_KEYS, VIEW_KEYS, ZOOM_KEYS, ZOOM_SHORTCUT } from '../shared/ipc'
import { VIEWS, type Rect, type SceneView } from '../shared/recording/types'
import { STREAM_DELAY_SEC } from '../shared/stream/director'
import {
  api, chooseDevice, chooseSource, choosingPart, clearSourceThumbnails, micId, mics, part, recorder, recordingSince, refreshDevices, refreshSources, remember, settings, source, sources,
  startRecording, startStream, stream, toggleInput, webcamId, webcams, windowActive
} from './store'
import { useCanvasBox } from './onTop'
import { TopicsButton } from './topicsDialog'
import { Brackets, drag, Icon, Keys, Named, Popover, Segmented, Switch, type IconName } from './ui'

const REFRESH_MS = 1500

/** Keep a canvas and its glow showing what the source looks like right now. */
function LivePicture({ id }: { id: string }) {
  const main = useRef<HTMLCanvasElement>(null)
  const glow = useRef<HTMLCanvasElement>(null)
  const [state, setState] = useState<'waiting' | 'live' | 'gone'>('waiting')
  const [size, setSize] = useState({ width: 16, height: 9 })
  const active = windowActive.value
  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer = 0
    let shown = 0
    /** a picture only now and then */
    let single = false
    const view = new LivePictureView(main.current!, () => {
      setState('live')
      const c = main.current!
      setSize((s) => (s.width === c.width && s.height === c.height ? s : { width: c.width, height: c.height }))
      // the glow is a blur; nobody sees whether it changes 60 times a second
      if (shown++ % (single ? 1 : 12) === 0) glow.current!.getContext('2d', { alpha: false, willReadFrequently: true })!.drawImage(c, 0, 0, glow.current!.width, glow.current!.height)
    }, { lightweight: true })
    const watch = (): void =>
      api.pictures.watch(id, (p) => {
        if (stopped) return
        if (p === 'unavailable') {
          single = true
          void update()
        }
        else if (p === 'gone') {
          setState('gone')
          timer = window.setTimeout(watch, REFRESH_MS) // it may come back
        } else view.add(p)
      })
    /** single pictures, where the fast way does not exist */
    const update = async (): Promise<void> => {
      try {
        const jpeg = await api.sourcePicture(id)
        if (stopped) return
        if (!jpeg) setState('gone')
        else {
          const picture = await createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
          if (stopped) return
          view.still(picture)
          picture.close()
        }
      } catch (e) {
        console.error('live picture:', e)
      }
      if (!stopped) timer = window.setTimeout(() => void update(), REFRESH_MS)
    }
    watch()
    return () => {
      stopped = true
      api.pictures.stop()
      view.close()
      window.clearTimeout(timer)
    }
  }, [id, active])
  return (
    <>
      <canvas ref={glow} class="glow" width={32} height={18} aria-hidden="true" />
      <div class="live">
        <canvas ref={main} width={1280} height={720} role="img" aria-label="What will be recorded" hidden={state !== 'live'} />
        {state !== 'live' && <p class="live-empty">{state === 'gone' ? 'This window is closed or minimized. Open it, or choose another source.' : ''}</p>}
        <CameraBubble />
        {state === 'live' && <PartFrame canvas={main} size={size} />}
      </div>
    </>
  )
}

/** parts of the screen; less is not worth a video */
const SMALLEST_PART = 0.08

/** Over the picture of the screen: drawing the part that is recorded, and changing it. */
function PartFrame({ canvas, size }: { canvas: RefObject<HTMLCanvasElement | null>; size: { width: number; height: number } }) {
  const all = useCanvasBox(canvas)
  const [now, setNow] = useState<Rect | null>(null)
  const drawing = choosingPart.value
  const chosen = now ?? part.value
  if (all.width === 0 || source.value?.kind !== 'screen' || (!drawing && !chosen)) return null
  // the picture keeps its shape within the canvas
  const fit = Math.min(all.width / size.width, all.height / size.height)
  const [width, height] = [size.width * fit, size.height * fit]
  const stage = { left: `${all.left + (all.width - width) / 2}px`, top: `${all.top + (all.height - height) / 2}px`, width: `${width}px`, height: `${height}px` }
  const css = (r: Rect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` })
  const within = (v: number, most = 1): number => Math.min(most, Math.max(0, v))
  const between = (x0: number, y0: number, x1: number, y1: number): Rect => {
    const [ax, bx] = [within(Math.min(x0, x1)), within(Math.max(x0, x1))]
    const [ay, by] = [within(Math.min(y0, y1)), within(Math.max(y0, y1))]
    return { x: ax, y: ay, w: bx - ax, h: by - ay }
  }
  const large = (r: Rect): boolean => r.w >= SMALLEST_PART && r.h >= SMALLEST_PART
  /** follow the pointer, and keep what came out of it */
  const follow = (e: PointerEvent, to: (dx: number, dy: number) => Rect, done?: () => void): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    let last: Rect | null = null
    drag(e, (dx, dy) => {
      const next = to(dx / width, dy / height)
      if (drawing || large(next)) setNow(last = next)
    }, () => {
      if (last && large(last)) {
        settings.value = { ...settings.value!, part: last } // at once, or the old one would be seen until it is saved
        remember({ part: last })
        done?.()
      }
      setNow(null)
    })
  }
  if (drawing) {
    return (
      <div
        class="top-stage drawing" style={stage}
        onPointerDown={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const [x0, y0] = [(e.clientX - box.left) / width, (e.clientY - box.top) / height]
          follow(e, (dx, dy) => between(x0, y0, x0 + dx, y0 + dy), () => (choosingPart.value = false))
        }}
      >
        {now ? <div class="hide-drawn part-frame" style={css(now)} /> : <p class="hide-note">Draw a box around what you want to record</p>}
      </div>
    )
  }
  const r = chosen!
  const nudge = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!by) return
    e.preventDefault()
    const next = { ...r, x: within(r.x + by[0]! * 0.01, 1 - r.w), y: within(r.y + by[1]! * 0.01, 1 - r.h) }
    settings.value = { ...settings.value!, part: next }
    remember({ part: next })
  }
  return (
    <div class="top-stage" style={stage}>
      <div
        class="top-frame part-frame" style={css(r)} tabIndex={0} role="application" aria-label="What is recorded. Move it with the arrow keys." onKeyDown={nudge}
        onPointerDown={(e) => follow(e, (dx, dy) => ({ ...r, x: within(r.x + dx, 1 - r.w), y: within(r.y + dy, 1 - r.h) }))}
      >
        {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
          <i
            key={c} class={c}
            onPointerDown={(e) => {
              const [fixedX, fixedY] = [c.endsWith('l') ? r.x + r.w : r.x, c.startsWith('t') ? r.y + r.h : r.y]
              const [x, y] = [c.endsWith('l') ? r.x : r.x + r.w, c.startsWith('t') ? r.y : r.y + r.h]
              follow(e, (dx, dy) => between(fixedX, fixedY, x + dx, y + dy))
            }}
          />
        ))}
      </div>
    </div>
  )
}

/** Only the camera is recorded, so it is what is seen. */
function CameraPicture() {
  const id = webcamId.value
  const { stream, blocked } = useStream(true, { video: { ...exactly(id), width: { ideal: 1280 } } }, id ?? '')
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (video.current) video.current.srcObject = stream
  }, [stream])
  return (
    <div class="live only-camera">
      {blocked ? <p class="live-empty">The camera cannot be opened. If another program uses it, close that.</p> : <video ref={video} autoplay muted playsInline aria-label="What will be recorded" />}
    </div>
  )
}

/** Open a device while it is wanted and the window is visible; it is let go before a recording needs it. */
function useStream(wanted: boolean, constraints: MediaStreamConstraints, key: string): { stream: MediaStream | null; blocked: boolean } {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [blocked, setBlocked] = useState(false)
  const on = wanted && windowActive.value
  useEffect(() => {
    if (!on) return
    let mine: MediaStream | null = null
    let stopped = false
    navigator.mediaDevices.getUserMedia(constraints).then(
      (s) => {
        mine = s
        if (stopped) s.getTracks().forEach((t) => t.stop())
        else {
          setBlocked(false)
          setStream(s)
        }
      },
      () => !stopped && setBlocked(true)
    )
    return () => {
      stopped = true
      mine?.getTracks().forEach((t) => t.stop())
      setStream(null)
    }
  }, [on, key])
  return { stream, blocked }
}

const exactly = (id: string | null): MediaTrackConstraints => (id ? { deviceId: { exact: id } } : {})

function CameraBubble() {
  const id = webcamId.value
  const { webcam } = recorder.value
  const { stream, blocked } = useStream(webcam, { video: { ...exactly(id), width: { ideal: 640 } } }, id ?? '')
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (video.current) video.current.srcObject = stream
  }, [stream])
  if (!webcam) return null
  return (
    <div class="camera-bubble">
      {blocked ? <p><Icon name="alert" />The camera cannot be opened</p> : <video ref={video} autoplay muted playsInline />}
    </div>
  )
}

const BARS = 14
function MicMeter() {
  const id = micId.value
  const root = useRef<HTMLSpanElement>(null)
  const wantNative = api.platform === 'win32' && id === null && !!api.micMeter
  const [nativeState, setNativeState] = useState<'trying' | 'on' | 'off'>(wantNative ? 'trying' : 'off')
  const active = windowActive.value

  useEffect(() => {
    if (!wantNative) {
      setNativeState('off')
      return
    }
    if (!active) return
    let cancelled = false
    setNativeState('trying')
    const offLevel = api.micMeter!.onLevel((level) => {
      root.current?.style.setProperty('--level', level.toFixed(3))
    })
    void api.micMeter!.start().then(
      (ok) => {
        if (cancelled) {
          if (ok) api.micMeter!.stop()
          return
        }
        setNativeState(ok ? 'on' : 'off')
      },
      () => !cancelled && setNativeState('off')
    )
    return () => {
      cancelled = true
      offLevel()
      api.micMeter!.stop()
    }
  }, [wantNative, active])

  // Fall back to Chromium getUserMedia only when native WASAPI meter is unavailable or a specific mic is chosen.
  const { stream, blocked } = useStream(
    nativeState === 'off',
    { audio: { ...exactly(id), echoCancellation: false, noiseSuppression: true, autoGainControl: true } },
    id ?? ''
  )
  useEffect(() => {
    if (!stream) return
    const audio = new AudioContext()
    const analyser = audio.createAnalyser()
    analyser.fftSize = 1024
    audio.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    let shown = 0
    let lastSent = -1
    const tick = (): void => {
      analyser.getFloatTimeDomainData(samples)
      // up at once, down slowly, like a real meter
      shown = Math.max(loudness(samples), shown * 0.78)
      if (shown < 0.004) shown = 0
      if (Math.abs(shown - lastSent) > 0.004) {
        lastSent = shown
        root.current?.style.setProperty('--level', shown.toFixed(3))
      }
    }
    tick()
    const timer = window.setInterval(tick, 60)
    return () => {
      window.clearInterval(timer)
      void audio.close()
    }
  }, [stream])
  if (nativeState === 'off' && blocked) return <span class="meter-problem">not available</span>
  return (
    <span class="meter" ref={root} aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => <i key={i} style={{ '--at': i / BARS }} />)}
    </span>
  )
}

const KIND_ICONS: Record<CaptureSource['kind'], IconName> = { screen: 'monitor', window: 'window', camera: 'camera' }

const SourceTile = ({ s, chosen, pick }: { s: CaptureSource; chosen: boolean; pick(): void }) => (
  <button type="button" class="source-tile" aria-pressed={chosen} onClick={pick} title={s.name}>
    <span class="source-thumb">
      {s.thumbnail ? <img src={s.thumbnail} alt="" /> : <Icon name={KIND_ICONS[s.kind]} size={26} />}
    </span>
    <span class="source-name">
      {s.icon ? <img src={s.icon} alt="" width={16} height={16} /> : <Icon name={KIND_ICONS[s.kind]} />}
      <span>{s.name}</span>
    </span>
  </button>
)

function SourcePicker() {
  const now = source.value
  const all = sources.value ?? []
  const screens = all.filter((s) => s.kind === 'screen')
  const windows = all.filter((s) => s.kind === 'window')
  const pick = (id: string, close: () => void): void => {
    chooseSource(id)
    close()
    clearSourceThumbnails()
  }
  const group = (title: string, list: CaptureSource[], close: () => void) =>
    list.length > 0 && (
      <section>
        <h3>{title}</h3>
        <div class="source-grid">
          {list.map((s) => <SourceTile key={s.id} s={s} chosen={s.id === now?.id} pick={() => pick(s.id, close)} />)}
        </div>
      </section>
    )
  return (
    <Popover
      side="above" class="source-popover"
      button={(open, toggle) => (
        <button type="button" class="dock-item source-button" aria-expanded={open} onClick={() => { if (!open) void refreshSources(true); toggle() }}>
          {now?.icon ? <img src={now.icon} alt="" width={18} height={18} /> : <Icon name={now ? KIND_ICONS[now.kind] : 'monitor'} size={18} />}
          <Named what="Record this">{now ? (part.value ? `Part of ${now.name}` : now.name) : 'Nothing found'}</Named>
          <Icon name="chevron" size={14} />
        </button>
      )}
    >
      {(close) => <>{group('Screens', screens, close)}{group('Windows', windows, close)}{group('Without a screen', [CAMERA_SOURCE], close)}</>}
    </Popover>
  )
}

/** On/off button with a list of devices next to it when there is a choice. */
function Input(p: { field: 'mic' | 'webcam'; on: IconName; off: IconName; label: string; devices: MediaDeviceInfo[]; chosen: string | null }) {
  const active = recorder.value[p.field]
  const name = p.devices.find((d) => d.deviceId === p.chosen)?.label || p.label
  return (
    <span class="dock-pair" data-on={active}>
      <button type="button" class="dock-item" aria-pressed={active} title={active ? `${name} is on. Click to switch it off.` : `${p.label} is off. Click to switch it on.`} onClick={() => toggleInput(p.field)}>
        <Icon name={active ? p.on : p.off} size={18} />
        <Named what={p.label}>{!active ? 'Off' : p.field === 'mic' ? <MicMeter /> : 'On'}</Named>
      </button>
      <Popover
        side="above" align="right" class="menu"
        button={(open, toggle) => (
          <button type="button" class="dock-item narrow" aria-label={`Choose ${p.label.toLowerCase()}`} aria-expanded={open} onClick={() => { if (!open) void refreshDevices(); toggle() }}>
            <Icon name="chevron" size={14} />
          </button>
        )}
      >
        {(close) =>
          [{ deviceId: null, label: 'System default' }, ...p.devices].map((d, i) => (
            <button type="button" key={d.deviceId} class="menu-item" aria-pressed={d.deviceId === p.chosen} onClick={() => { chooseDevice(p.field, d.deviceId); close() }}>
              {d.label || `${p.label} ${i}`}
              {d.deviceId === p.chosen && <Icon name="check" />}
            </button>
          ))
        }
      </Popover>
    </span>
  )
}

export function Studio() {
  const now = source.value
  const { systemAudio } = recorder.value
  const auto = settings.value?.autoZoom !== false
  const nothing = sources.value !== null && sources.value.length === 0
  return (
    <section class="studio">
      <div class="stage">
        {now && (now.kind === 'camera' ? <CameraPicture /> : <LivePicture key={now.id} id={now.id} />)}
        {!now && nothing && (
          <div class="live">
            <p class="live-empty">
              Zoomies found no screen to record.
              <button type="button" class="button" onClick={() => void refreshSources()}><Icon name="refresh" />Look again</button>
            </p>
          </div>
        )}
        {!now && !nothing && <div class="live" />}
        <Brackets />
      </div>
      <div class="dock">
        <SourcePicker />
        <span class="dock-line" />
        <Input field="mic" on="mic" off="micOff" label="Microphone" devices={mics.value} chosen={micId.value} />
        {api.platform === 'win32' && (
          <button type="button" class="dock-item" data-on={systemAudio} aria-pressed={systemAudio} title={`Music, videos and calls ${systemAudio ? 'are recorded too' : 'are not recorded'}. Click to change it.`} onClick={() => toggleInput('systemAudio')}>
            <Icon name={systemAudio ? 'speaker' : 'speakerOff'} size={18} />
            <Named what="Computer sound">{systemAudio ? 'On' : 'Off'}</Named>
          </button>
        )}
        <Input field="webcam" on="camera" off="cameraOff" label="Camera" devices={webcams.value} chosen={webcamId.value} />
        <TopicsButton />
        <button type="button" class="record" disabled={!now} onPointerEnter={api.recordSoon} onFocus={api.recordSoon} onClick={() => void startRecording()}>
          <i /> Record
        </button>
      </div>
      <div class="dock-more">
        {now?.kind === 'screen' && (part.value
          ? <button type="button" class="button quiet part-button" title="Record all of this screen again" onClick={() => { settings.value = { ...settings.value!, part: null }; remember({ part: null }) }}><Icon name="x" />Whole screen</button>
          : (
            <button type="button" class="button quiet part-button" aria-pressed={choosingPart.value} title="Record only a part of this screen: draw a box around it in the picture above" onClick={() => (choosingPart.value = !choosingPart.value)}>
              <Icon name={choosingPart.value ? 'x' : 'zoom'} />{choosingPart.value ? 'Cancel' : 'Only a part'}
            </button>
          ))}
        {now?.kind !== 'camera' && <span title={`On: zooms in where you click. Off: only you zoom, with ${ZOOM_SHORTCUT} or later in the editor.`}>
          <Switch on={auto} label="Auto zoom" onChange={(autoZoom) => remember({ autoZoom })} />
        </span>}
        {now?.kind !== 'camera' && (sources.value ?? []).filter((s) => s.kind === 'screen').length > 1 && (
          <span title="While you record, your other screen shows what is filmed, with the zooms">
            <Switch on={settings.value?.liveView !== false} label="Live view" onChange={(liveView) => remember({ liveView })} />
          </span>
        )}
        <span class="dock-countdown" title="Time to get ready after you press Record">
          Countdown
          <Segmented
            label="Countdown" value={settings.value?.countdown ?? 3} onChange={(countdown) => remember({ countdown })}
            options={COUNTDOWNS.map((c) => ({ value: c, label: c ? `${c} s` : 'Off' }))}
          />
        </span>
        {api.platform === 'win32' && (
          <button type="button" class="button quiet stream-button" disabled={!now || now.kind === 'camera' || part.value !== null} title={now?.kind === 'camera' || part.value ? 'Only whole screens and windows can go live. Choose one first.' : 'Opens a clean window with the zooms and your camera, for OBS to stream. Nothing is broadcast yet.'} onClick={() => void startStream()}>
            <Icon name="stream" /><span>Go live<span class="with-obs"> with OBS</span></span>
          </button>
        )}
      </div>
      <p class="hint">
        <span>Stop <Keys keys="Ctrl+Shift+X" /></span>
        {now?.kind !== 'camera' && <span>Zoom yourself <Keys keys={ZOOM_SHORTCUT} /></span>}
        <span class="hint-more">Said it wrong <Keys keys={MISTAKE_KEYS.mistake} /></span>
      </p>
    </section>
  )
}

const LIVE_VIEWS: Record<SceneView, string> = { face: 'Face', side: 'Both', screen: 'Screen' }

/** Shown while the window for OBS is open. */
export function StreamingNow() {
  const { phase, sameScreen, fps, view, noCamera } = stream.value
  return (
    <section class="studio streaming-now">
      <h2><i data-on={phase === 'on'} />{phase === 'on' ? 'Ready for OBS' : 'Opening the window for OBS…'}</h2>
      <p>
        The window <b>Zoomies Live</b> shows {source.value?.kind === 'window' ? <b>{source.value.name}</b> : 'your screen'} with the zooms.
        Nothing is broadcast until you start it in OBS.
      </p>
      <ol>
        <li>In OBS, under Sources, press <b>+</b> and add a <b>Window Capture</b>.</li>
        <li>As window choose <b>Zoomies Live</b>, and switch off <b>Capture Cursor</b>.</li>
        <li>In Advanced Audio Properties set the Sync Offset of your microphone and sound to <b>{STREAM_DELAY_SEC * 1000} ms</b>: the picture runs {STREAM_DELAY_SEC} second late, so that zooms are there when you click.</li>
      </ol>
      {sameScreen && (
        <p class="streaming-note"><Icon name="alert" />The window is on the screen you are showing. Keep other windows in front of it, or viewers see the picture inside the picture.</p>
      )}
      {noCamera && (
        <p class="streaming-note"><Icon name="alert" />Your camera could not be opened, so your face is not in the picture. If another program uses it, close that and go live again.</p>
      )}
      {view !== undefined && (
        <div class="live-views" role="group" aria-label="What viewers see">
          {VIEWS.map((v) => (
            <button
              key={v} type="button" class="dock-item" aria-pressed={v === (view ?? 'screen')} disabled={phase !== 'on'}
              onClick={() => { if (v !== view) void api.streamView(v) }}
            >
              <Icon name={v} size={18} />{LIVE_VIEWS[v]}
            </button>
          ))}
        </div>
      )}
      <div class="live-actions">
        <button type="button" class="record" disabled={phase !== 'on'} onPointerEnter={api.recordSoon} onFocus={api.recordSoon} onClick={() => void startRecording()}>
          <i /> Record
        </button>
        <button type="button" class="button close-stream" disabled={phase !== 'on'} onClick={() => void api.stopStream()}>Close window</button>
      </div>
      <p>Zoom yourself: <Keys keys={ZOOM_KEYS.toggle} /> at the pointer, the same keys to go back out. <Keys keys={ZOOM_KEYS.closer} /> and <Keys keys={ZOOM_KEYS.wider} /> for closer and wider.</p>
      <p>Going live saves nothing. Press <b>Record</b> too, and you can edit it afterwards, with every zoom and view you chose live.</p>
      {view !== undefined && (
        <p class="hint">More of your face <Keys keys={VIEW_KEYS.face} /> More of the screen <Keys keys={VIEW_KEYS.screen} /></p>
      )}
      <p class="hint">
        Hold <Keys keys={AIM_KEYS} /> over what you show, then wheel, drag or click {fps ? <span class="tabular">{fps} pictures per second</span> : null}
      </p>
    </section>
  )
}

/** Shown when the user comes back to the window during a recording. */
export function RecordingNow() {
  const { phase, activeDir } = recorder.value
  const [, tick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 250)
    return () => window.clearInterval(t)
  }, [])
  const finishing = phase === 'stopping'
  return (
    <section class="studio recording-now">
      <div class="big-time tabular">{activeDir ? clock((Date.now() - recordingSince.value) / 1000) : '0:00'}</div>
      <p>{finishing ? 'Preparing your video…' : activeDir ? 'Recording' : 'Getting ready…'}</p>
      <button type="button" class="record" disabled={!activeDir || finishing} onClick={() => void api.stopRecording(true)}>
        <i class="square" /> Stop
      </button>
    </section>
  )
}
