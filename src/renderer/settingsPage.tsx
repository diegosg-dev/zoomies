import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ASSISTANT_NAME, type AssistantId } from '../shared/ai/assistant'
import { AIM_KEYS, COUNTDOWNS, MISTAKE_KEYS, TOPIC_KEYS, VIEW_KEYS, ZOOM_KEYS, ZOOM_SHORTCUT, type AppSettings } from '../shared/ipc'
import type { UpdateStatus } from '../shared/update'
import {
  api, availableAssistants, chooseDevice, currentAssistant, failed, installReadyUpdate, micId, mics, recorder, refreshAssistants, refreshDevices, remember, settings, toast, toggleInput, updateStatus, webcamId, webcams,
  type SettingsSection
} from './store'
import { Icon, Keys, Mark, Popover, Segmented, Switch, type IconName } from './ui'

/** A titled card with one setting per row. */
const Card = ({ title, children }: { title?: string; children: ComponentChildren }) => (
  <section class="settings-card">
    {title && <h2>{title}</h2>}
    <div>{children}</div>
  </section>
)

/** What it is on the left, what to do about it on the right. */
const Row = ({ label, hint, children }: { label: string; hint?: ComponentChildren; children?: ComponentChildren }) => (
  <div class="settings-row">
    <div class="settings-text">
      {label}
      {hint && <small>{hint}</small>}
    </div>
    {children}
  </div>
)

function DeviceMenu(p: { field: 'mic' | 'webcam'; label: string; devices: MediaDeviceInfo[]; chosen: string | null }) {
  const all = [{ deviceId: null, label: 'System default' }, ...p.devices.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${p.label} ${i + 1}` }))]
  const now = all.find((d) => d.deviceId === p.chosen) ?? all[0]!
  return (
    <Popover
      align="right" class="menu"
      button={(open, toggle) => (
        <button type="button" class="button settings-select" aria-label={`${p.label}: ${now.label}`} aria-expanded={open} title={now.label} onClick={toggle}>
          <span>{now.label}</span>
          <Icon name="chevron" size={14} />
        </button>
      )}
    >
      {(close) => all.map((d) => (
        <button type="button" key={d.deviceId} class="menu-item" aria-pressed={d.deviceId === p.chosen} onClick={() => { chooseDevice(p.field, d.deviceId); close() }}>
          <span>{d.label}</span>
          {d.deviceId === p.chosen && <Icon name="check" />}
        </button>
      ))}
    </Popover>
  )
}

const RecordingSection = ({ s }: { s: AppSettings }) => (
  <>
    <Card title="Start">
      <Row label="Countdown" hint="Time to get ready after you press Record">
        <Segmented
          label="Countdown" value={s.countdown} onChange={(countdown) => remember({ countdown })}
          options={COUNTDOWNS.map((c) => ({ value: c, label: c ? `${c} seconds` : 'Off' }))}
        />
      </Row>
    </Card>
    <Card title="While you record">
      <Switch on={s.autoZoom} label="Zoom in where you click" hint={`When this is off, you zoom yourself with ${ZOOM_SHORTCUT}`} onChange={(autoZoom) => remember({ autoZoom })} />
      <Switch
        on={s.autoViews} label="Change between face and screen" hint="With the camera on: your face while the screen stands still, the screen once something happens"
        onChange={(autoViews) => remember({ autoViews })}
      />
      <Switch on={s.liveView} label="Live view on your other screen" hint="With two screens: shows what is filmed, with the zooms" onChange={(liveView) => remember({ liveView })} />
    </Card>
  </>
)

function DevicesSection() {
  useEffect(() => void refreshDevices(), [])
  const { mic, systemAudio, webcam } = recorder.value
  return (
    <>
      <Card title="Sound">
        <Switch on={mic} label="Record the microphone" onChange={() => toggleInput('mic')} />
        <Row label="Microphone"><DeviceMenu field="mic" label="Microphone" devices={mics.value} chosen={micId.value} /></Row>
        {api.platform === 'win32' && (
          <Switch on={systemAudio} label="Record the sound of the computer" hint="Music, videos and calls" onChange={() => toggleInput('systemAudio')} />
        )}
      </Card>
      <Card title="Camera">
        <Switch on={webcam} label="Record the camera" onChange={() => toggleInput('webcam')} />
        <Row label="Camera"><DeviceMenu field="webcam" label="Camera" devices={webcams.value} chosen={webcamId.value} /></Row>
      </Card>
    </>
  )
}

const VideosSection = ({ s }: { s: AppSettings }) => (
  <Card title="Finished videos">
    <Row label="Save to" hint={<span class="settings-path" title={s.exportsFolder}>{s.exportsFolder}</span>}>
      <button type="button" class="button" onClick={() => void api.pickExportsFolder().then((n) => (settings.value = n), failed('Could not change the folder.'))}>Change</button>
    </Row>
  </Card>
)

function AiSection() {
  const [connecting, setConnecting] = useState<AssistantId | null>(null)
  useEffect(() => { void refreshAssistants().catch(() => undefined) }, [])
  const installed = availableAssistants.value ?? []
  const active = currentAssistant.value
  const connect = (program: AssistantId): void => {
    setConnecting(program)
    const call = program === 'agy' ? api.connectAgy() : api.connectClaude()
    void call
      .then(() => toast('info', `Connected. Start ${ASSISTANT_NAME[program]} again, then ask it for something like “cut the part where I start over”.`), failed('Could not connect.'))
      .finally(() => setConnecting(null))
  }
  const editorHint = installed.length > 1
    ? 'Uses the AI program on this computer and needs no connection here'
    : installed.length === 1
      ? `Uses ${ASSISTANT_NAME[installed[0]!]} on this computer and needs no connection here`
      : 'Install Claude Code or Antigravity to edit videos from inside the editor'
  return (
    <>
      <Card title="In the editor">
        <Row label="Edit with AI" hint={editorHint}>
          {installed.length > 1 && active && (
            <Segmented
              label="Edit with AI" value={active}
              options={installed.map((id) => ({ value: id, label: ASSISTANT_NAME[id] }))}
              onChange={(assistant) => remember({ assistant })}
            />
          )}
        </Row>
      </Card>
      <Card title="Edit from another program">
        <Row label="Claude Code" hint="Ask it to plan a video, or to cut, zoom or caption a recording">
          <button type="button" class="button primary" disabled={connecting !== null} onClick={() => connect('claude')}>{connecting === 'claude' ? 'Connecting…' : 'Connect'}</button>
        </Row>
        <Row label="Antigravity" hint="Connects Antigravity CLI, App, and IDE to your recordings">
          <button type="button" class="button primary" disabled={connecting !== null} onClick={() => connect('agy')}>{connecting === 'agy' ? 'Connecting…' : 'Connect'}</button>
        </Row>
        <Row label="Other AI programs" hint="Paste the setup into their MCP settings">
          <button type="button" class="button" onClick={() => void api.copyAgentSetup().then(() => toast('info', 'Copied. Paste it into the MCP settings of the other program.'), failed('Could not copy.'))}>
            <Icon name="copy" />Copy setup
          </button>
        </Row>
      </Card>
      <p class="settings-note">Connected programs can read, watch, edit and export your recordings when you ask them to. You can undo every edit. They cannot record or delete.</p>
    </>
  )
}

const SHORTCUTS: Array<{ title: string; keys: Array<[string, string]> }> = [
  {
    title: 'While recording or live',
    keys: [
      ['Ctrl+Shift+X', 'Stop recording, from anywhere'],
      [MISTAKE_KEYS.mistake, 'That went wrong: leaves out what you said last, so say it again'],
      [ZOOM_SHORTCUT, 'Zoom in at the pointer, and out again'],
      [ZOOM_KEYS.closer, 'Zoom closer'],
      [ZOOM_KEYS.wider, 'Zoom wider'],
      [ZOOM_KEYS.stay, 'Hold the zoom still, or follow the mouse again'],
      [AIM_KEYS, 'Hold, then wheel, drag or click to zoom'],
      [VIEW_KEYS.face, 'More of your face'],
      [VIEW_KEYS.screen, 'More of the screen'],
      [TOPIC_KEYS.next, 'Next topic'],
      [TOPIC_KEYS.back, 'Previous topic']
    ]
  },
  {
    title: 'In the editor',
    keys: [
      ['Space', 'Play or pause'],
      ['←+→', 'One frame back or on; with Shift one second'],
      ['Z', 'Add a zoom at the playhead'],
      ['1', 'Your face from the playhead on; 2 for both, 3 for the screen'],
      ['Delete', 'Remove the chosen zoom, or cut out the marked part'],
      ['Ctrl+Z', 'Undo'],
      ['Ctrl+Shift+Z', 'Redo'],
      ['Ctrl+E', 'Export']
    ]
  }
]

const ShortcutsSection = () => (
  <>{SHORTCUTS.map(({ title, keys }) => (
    <Card key={title} title={title}>{keys.map(([k, what]) => <Row key={k} label={what}><Keys keys={k} /></Row>)}</Card>
  ))}</>
)

function updateText(u: UpdateStatus): { title: string; detail?: string } {
  switch (u.phase) {
    case 'checking': return { title: 'Checking for updates…' }
    case 'downloading': return { title: `Getting version ${u.version}…`, detail: `${Math.round(u.fraction * 100)}%` }
    case 'ready': return { title: `Version ${u.version} is ready`, detail: 'Zoomies closes for a moment and opens again' }
    case 'up-to-date':
      return { title: 'Zoomies is up to date', detail: `Last checked at ${new Date(u.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` }
    case 'error': return { title: 'Could not check for updates', detail: u.message }
    case 'idle': return { title: 'Updates' }
  }
}

function AboutSection({ s }: { s: AppSettings }) {
  const u = updateStatus.value
  const busy = u.phase === 'checking' || u.phase === 'downloading'
  const { title, detail } = updateText(u)
  return (
    <>
      <div class="settings-about">
        <span><Mark size={34} /></span>
        <div>
          <strong>Zoomies</strong>
          <small>Version {api.version}</small>
        </div>
      </div>
      <Card title="Updates">
        <div role="status">
          <Row label={title} hint={detail}>
            {u.phase === 'ready' ? (
              <button type="button" class="button primary" onClick={() => void installReadyUpdate()}>Restart to update</button>
            ) : (
              <button type="button" class="button" disabled={busy} onClick={() => void api.checkForUpdates().catch(failed('Could not check for updates.'))}>Check now</button>
            )}
          </Row>
          {u.phase === 'downloading' && <div class="bar"><i style={{ '--part': u.fraction }} /></div>}
        </div>
        <Switch on={s.autoUpdate} label="Update automatically" hint="Looks for updates at the start and installs them when you close Zoomies" onChange={(autoUpdate) => remember({ autoUpdate })} />
      </Card>
      <Card title="Privacy">
        <Row label="Your recordings stay on this computer" hint="Except what an AI program needs when you ask one to edit. Which keys you press is never saved" />
      </Card>
    </>
  )
}

const SECTIONS = [
  { id: 'recording', icon: 'monitor', label: 'Recording', about: 'How a new recording starts and what Zoomies does by itself.' },
  { id: 'devices', icon: 'mic', label: 'Camera and sound', about: 'What is recorded along with your screen.' },
  { id: 'videos', icon: 'export', label: 'Videos', about: 'Where your finished videos go.' },
  { id: 'ai', icon: 'layers', label: 'AI programs', about: 'Let an AI program plan and edit your videos with you.' },
  { id: 'shortcuts', icon: 'cursor', label: 'Shortcuts', about: 'Everything you can do from the keyboard.' },
  { id: 'about', icon: 'refresh', label: 'Updates and about', about: 'Your version of Zoomies.' }
] as const satisfies ReadonlyArray<{ id: SettingsSection; icon: IconName; label: string; about: string }>

/** Fills the window below the title bar; every change is saved at once. */
/** `first`: the part to begin with */
export function SettingsPage({ first, onClose }: { first: SettingsSection; onClose(): void }) {
  const [id, setId] = useState(first)
  const page = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    page.current?.focus({ preventScroll: true }) // so that Tab begins here
    // an open menu keeps Escape for itself
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => { content.current!.scrollTop = 0 }, [id])
  const s = settings.value
  const section = SECTIONS.find((x) => x.id === id)!
  return (
    <main class="settings" ref={page} tabIndex={-1}>
      <nav aria-label="Settings">
        {SECTIONS.map((x) => (
          <button type="button" key={x.id} aria-current={x.id === id ? 'page' : undefined} onClick={() => setId(x.id)}>
            <Icon name={x.icon} size={18} />
            {x.label}
            {x.id === 'about' && updateStatus.value.phase === 'ready' && <i aria-label="Update ready" role="img" />}
          </button>
        ))}
      </nav>
      <div class="settings-content" ref={content}>
        <div key={id}>
          <header>
            <h1>{section.label}</h1>
            <p>{section.about}</p>
          </header>
          {s && id === 'recording' && <RecordingSection s={s} />}
          {id === 'devices' && <DevicesSection />}
          {s && id === 'videos' && <VideosSection s={s} />}
          {id === 'ai' && <AiSection />}
          {id === 'shortcuts' && <ShortcutsSection />}
          {s && id === 'about' && <AboutSection s={s} />}
        </div>
      </div>
    </main>
  )
}
