import { useEffect, useState } from 'preact/hooks'
import { Editor } from './editor'
import { ExportDialog } from './exportDialog'
import { Library } from './library'
import { PlanBar, planOpen, PlanPage, Plans } from './plans'
import { TopicsDialog } from './topicsDialog'
import { SettingsPage } from './settingsPage'
import { closeEditor, editor, exporting, exportOpen, installReadyUpdate, recorder, stream, updateStatus } from './store'
import { RecordingNow, StreamingNow, Studio } from './studio'
import { Icon, IconButton, Mark, Toasts } from './ui'

/** Editable name of the open recording. */
function Title() {
  const session = editor.value!
  const [draft, setDraft] = useState<string | null>(null)
  const save = (): void => {
    if (draft !== null && draft.trim() !== session.title.value) session.edit((p) => ({ ...p, title: draft }))
    setDraft(null)
  }
  return (
    <input
      class="title-input" aria-label="Name of this recording" spellcheck={false} maxLength={120}
      value={draft ?? session.title.value}
      style={{ width: `${Math.max(8, (draft ?? session.title.value).length + 2)}ch` }}
      onFocus={(e) => { setDraft(session.title.value); e.currentTarget.select() }}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { setDraft(null); e.stopPropagation() }
      }}
    />
  )
}

/** An export that goes on while its dialog is closed. */
function ExportChip() {
  const x = exporting.value
  if (x?.status !== 'working' || exportOpen.value) return null
  const part = x.total > 0 ? x.done / x.total : 0
  return (
    <button type="button" class="export-chip" onClick={() => (exportOpen.value = true)}>
      <i style={{ '--part': part }} />
      Exporting {Math.floor(part * 100)}%
    </button>
  )
}

/** An update that is downloaded and waiting for a restart. */
function UpdateChip() {
  const u = updateStatus.value
  if (u.phase !== 'ready') return null
  return (
    <button type="button" class="update-chip" onClick={() => void installReadyUpdate()}>
      Update to {u.version}
    </button>
  )
}

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const session = editor.value
  // a recording that opens by itself goes first, and leads back to the start
  useEffect(() => { if (session) setSettingsOpen(false) }, [session])
  const { phase } = recorder.value
  const busy = phase === 'recording' || phase === 'stopping' || phase === 'countdown'
  const plan = busy ? null : planOpen()
  return (
    <>
      <header class="titlebar">
        {session ? (
          <>
            <button type="button" class="back" onClick={() => void closeEditor()}>
              <Icon name="back" size={18} />
              {plan ? 'Plan' : 'Recordings'}
            </button>
            <Title />
            <span class="grow" />
            <ExportChip />
            <UpdateChip />
            <IconButton icon="undo" label="Undo (Ctrl+Z)" disabled={!session.canUndo.value} onClick={() => session.undo()} />
            <IconButton icon="redo" label="Redo (Ctrl+Shift+Z)" disabled={!session.canRedo.value} onClick={() => session.redo()} />
            <button type="button" class="button" title="Say what should change, and Claude does it while you watch" aria-pressed={session.panel.value === 'ask'} onClick={() => (session.panel.value = 'ask')}>
              <Icon name="ask" />
              {session.asking.value ? 'Claude is editing…' : 'Edit with AI'}
            </button>
            <button type="button" class="button primary" onClick={() => (exportOpen.value = true)}>
              <Icon name="export" />
              Export
            </button>
          </>
        ) : settingsOpen ? (
          <>
            <button type="button" class="back" onClick={() => setSettingsOpen(false)}>
              <Icon name="back" size={18} />
              Back
            </button>
            <span class="settings-title">Settings</span>
            <span class="grow" />
            <ExportChip />
            <UpdateChip />
          </>
        ) : plan ? (
          <PlanBar plan={plan} />
        ) : (
          <>
            <span class="wordmark"><Mark /> Zoomies</span>
            <span class="grow" />
            <ExportChip />
            <UpdateChip />
            <IconButton icon="gear" label="Settings" onClick={() => setSettingsOpen(true)} />
          </>
        )}
      </header>
      {session ? (
        <Editor key={session.dir} session={session} />
      ) : settingsOpen ? (
        <SettingsPage onClose={() => setSettingsOpen(false)} />
      ) : plan ? (
        <PlanPage key={plan.id} plan={plan} />
      ) : (
        <main class="home">
          {busy ? <RecordingNow /> : stream.value.phase !== 'off' ? <StreamingNow /> : <Studio />}
          <Plans />
          <Library />
        </main>
      )}
      {exportOpen.value && <ExportDialog />}
      <TopicsDialog />
      <Toasts />
    </>
  )
}
