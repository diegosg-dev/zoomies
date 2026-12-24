import { AIM_KEYS, COUNTDOWNS, ZOOM_KEYS, ZOOM_SHORTCUT } from '../shared/ipc'
import { api, failed, remember, settings } from './store'
import { Dialog, IconButton, Keys, Segmented } from './ui'

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl+Shift+X', 'Stop recording, from anywhere'],
  [AIM_KEYS, 'Hold while recording or live: wheel, drag or click to zoom'],
  [ZOOM_SHORTCUT, 'While recording or live: zoom in at the pointer, and out again'],
  [ZOOM_KEYS.closer, 'The same, closer; with Down wider'],
  [ZOOM_KEYS.stay, 'The zoom stays where it is, or follows the mouse again'],
  ['Space', 'Play or pause'],
  ['←+→', 'One frame back or on; with Shift one second'],
  ['Z', 'Add a zoom at the playhead'],
  ['Delete', 'Remove the chosen zoom, or cut out the marked part'],
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z', 'Redo'],
  ['Ctrl+E', 'Export']
]

export function SettingsDialog({ onClose }: { onClose(): void }) {
  const s = settings.value
  if (!s) return null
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
        <h3>Finished videos go to</h3>
        <div class="path-row">
          <span title={s.exportsFolder}>{s.exportsFolder}</span>
          <button type="button" class="button" onClick={() => void api.pickExportsFolder().then((n) => (settings.value = n), failed('Could not change the folder.'))}>Change</button>
        </div>
      </div>
      <div class="field">
        <h3>Shortcuts</h3>
        <dl class="shortcuts">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys}><dt>{what}</dt><dd><Keys keys={keys} /></dd></div>
          ))}
        </dl>
      </div>
      <p class="fine">Zoomies {api.version}. Recordings never leave this computer, and which keys you press is never saved.</p>
    </Dialog>
  )
}
