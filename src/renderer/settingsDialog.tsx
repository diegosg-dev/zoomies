import { useEffect, useState } from 'preact/hooks'
import { AIM_KEYS, COUNTDOWNS, MISTAKE_KEYS, VIEW_KEYS, ZOOM_KEYS, ZOOM_SHORTCUT } from '../shared/ipc'
import { normalizeUpdateSource } from '../shared/update'
import { api, failed, installReadyUpdate, remember, settings, toast, updateStatus } from './store'
import { Dialog, IconButton, Keys, Segmented, Switch } from './ui'

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl+Shift+X', 'Stop recording, from anywhere'],
  [MISTAKE_KEYS.mistake, 'While recording: that went wrong. Leaves out what you said last; say it again'],
  [AIM_KEYS, 'Hold while recording or live: wheel, drag or click to zoom'],
  [ZOOM_SHORTCUT, 'While recording or live: zoom in at the pointer, and out again'],
  [ZOOM_KEYS.closer, 'The same, closer; with Down wider'],
  [ZOOM_KEYS.stay, 'The zoom stays where it is, or follows the mouse again'],
  [VIEW_KEYS.face, 'While recording with the camera: more of your face; with Right more of the screen'],
  ['Space', 'Play or pause'],
  ['←+→', 'One frame back or on; with Shift one second'],
  ['Z', 'Add a zoom at the playhead'],
  ['1', 'Your face from the playhead on; 2 for both, 3 for the screen'],
  ['Delete', 'Remove the chosen zoom, or cut out the marked part'],
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z', 'Redo'],
  ['Ctrl+E', 'Export']
]

export function SettingsDialog({ onClose }: { onClose(): void }) {
  const [connecting, setConnecting] = useState(false)
  const s = settings.value
  const [sourceDraft, setSourceDraft] = useState(s?.updateSource ?? '')
  useEffect(() => {
    setSourceDraft(s?.updateSource ?? '')
  }, [s?.updateSource])
  const connect = (): void => {
    setConnecting(true)
    void api.connectClaude()
      .then(() => toast('info', 'Connected. Start Claude Code again, then ask it for something like “cut the part where I start over”.'), failed('Could not connect.'))
      .finally(() => setConnecting(false))
  }
  if (!s) return null
  const u = updateStatus.value
  const busyUpdate = u.phase === 'checking' || u.phase === 'downloading'
  const updateSummary =
    u.phase === 'checking' ? 'Checking for updates…'
      : u.phase === 'downloading' ? `Downloading ${u.version} (${Math.round(u.fraction * 100)}%)…`
        : u.phase === 'ready' ? `Version ${u.version} is ready to install.`
          : u.phase === 'up-to-date' ? `Up to date (${u.version}).`
            : u.phase === 'error' ? u.message
              : s.updateSource ? `Version ${api.version}.` : 'Choose a folder, GitHub owner/repo, or web address.'
  const saveSource = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed) {
      if (s.updateSource !== null) remember({ updateSource: null })
      return
    }
    const normalized = normalizeUpdateSource(trimmed)
    if (!normalized) {
      toast('error', 'Enter a full folder path, GitHub owner/repo, or https:// address.')
      setSourceDraft(s.updateSource ?? '')
      return
    }
    setSourceDraft(normalized)
    if (normalized !== s.updateSource) remember({ updateSource: normalized })
  }
  return (
    <Dialog label="Settings" class="settings" onClose={onClose}>
      <header>
        <h2>Settings</h2>
        <IconButton icon="x" label="Close" onClick={onClose} />
      </header>
      <div class="field">
        <h3>Countdown before recording</h3>
        <Segmented
          label="Countdown" value={s.countdown} onChange={(countdown) => remember({ countdown })}
          options={COUNTDOWNS.map((c) => ({ value: c, label: c ? `${c} seconds` : 'Off' }))}
        />
      </div>
      <div class="field">
        <h3>Recording with the camera</h3>
        <Switch
          on={s.autoViews} label="Change between face and screen" hint="Your face while the screen stands still, the screen once something happens"
          onChange={(autoViews) => remember({ autoViews })}
        />
      </div>
      <div class="field">
        <h3>Finished videos go to</h3>
        <div class="path-row">
          <span title={s.exportsFolder}>{s.exportsFolder}</span>
          <button type="button" class="button" onClick={() => void api.pickExportsFolder().then((n) => (settings.value = n), failed('Could not change the folder.'))}>Change</button>
        </div>
      </div>
      <div class="field">
        <h3>AI programs</h3>
        <p class="fine">“Edit with AI” in the editor uses the Claude Code on this computer and needs nothing here. To edit from a conversation in Claude Code or another program, connect it. They can read, watch, edit and export your recordings when you ask them to, and every edit can be undone. They cannot record or delete.</p>
        <div class="path-row">
          <button type="button" class="button" disabled={connecting} onClick={connect}>{connecting ? 'Connecting…' : 'Connect Claude Code'}</button>
          <button type="button" class="button" onClick={() => void api.copyAgentSetup().then(() => toast('info', 'Copied. Paste it into the MCP settings of the other program.'), failed('Could not copy.'))}>Copy setup for others</button>
        </div>
      </div>
      <div class="field">
        <h3>Updates</h3>
        <div class="path-row">
          <span class={u.phase === 'error' ? 'update-error' : undefined} title={updateSummary}>{updateSummary}</span>
          {u.phase === 'ready' ? (
            <button type="button" class="button primary" onClick={() => void installReadyUpdate()}>Restart to update</button>
          ) : (
            <button type="button" class="button" disabled={busyUpdate} onClick={() => void api.checkForUpdates().catch(failed('Update check failed.'))}>
              {busyUpdate ? 'Checking…' : 'Check for updates'}
            </button>
          )}
        </div>
        <div class="path-row">
          <input
            class="text-input" value={sourceDraft} aria-label="Update from" placeholder="Folder, GitHub owner/repo, or https://…"
            onInput={(e) => setSourceDraft(e.currentTarget.value)}
            onBlur={() => saveSource(sourceDraft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
          <button type="button" class="button" onClick={() => void api.pickUpdateFolder().then((n) => (settings.value = n), failed('Could not choose the folder.'))}>Folder…</button>
        </div>
        <Switch
          on={s.autoUpdate} label="Update automatically" hint="Check on launch and install ready updates when Zoomies closes"
          onChange={(autoUpdate) => remember({ autoUpdate })}
        />
      </div>
      <div class="field">
        <h3>Shortcuts</h3>
        <dl class="shortcuts">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys}><dt>{what}</dt><dd><Keys keys={keys} /></dd></div>
          ))}
        </dl>
      </div>
      <p class="fine">Zoomies {api.version}. Recordings never leave this computer, except what an AI program needs when you ask one to edit, and which keys you press is never saved.</p>
    </Dialog>
  )
}
