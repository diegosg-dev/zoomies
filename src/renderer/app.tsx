import { useEffect, useState } from 'preact/hooks'
import { Editor } from './editor'
import { ExportDialog } from './exportDialog'
import { Library } from './library'
import { Menu } from './menu'
import { PlanBar, planOpen, PlanPage, Plans } from './plans'
import { VoiceoverPage } from './voiceoverPage'
import { TopicsDialog } from './topicsDialog'
import { SettingsPage } from './settingsPage'
import { ShortcutsDialog, shortcutsOpen } from './shortcuts'
import { closeEditor, currentAssistantName, editor, exporting, exportOpen, installReadyUpdate, page, recorder, settingsAt, stream, updateStatus } from './store'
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

/** Edits save themselves; without this nobody would know. */
function SaveState() {
  const state = editor.value!.saved.value
  return <span class="save-state" data-state={state}>{state === 'yes' ? 'Saved' : state === 'soon' ? 'Saving…' : 'Not saved'}</span>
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
  const session = editor.value
  // a recording that opens by itself goes first, and leads back to the start
  useEffect(() => { if (session) settingsAt.value = null }, [session])
  const { phase } = recorder.value
  const busy = phase === 'recording' || phase === 'stopping' || phase === 'countdown'
  const plan = busy ? null : planOpen()
  return (
    <>
      <header class="titlebar">
        {session ? (
          <>
            <button type="button" class="back" onClick={() => { if (!plan && page.value !== 'voiceover') page.value = 'recorded'; void closeEditor() }}>
              <Icon name="back" size={18} />
              {plan ? 'Plan' : page.value === 'voiceover' ? 'Voiceover' : 'Recorded'}
            </button>
            <Title />
            <SaveState />
            <span class="grow" />
            <ExportChip />
            <UpdateChip />
            <IconButton icon="undo" label="Undo (Ctrl+Z)" disabled={!session.canUndo.value} onClick={() => session.undo()} />
            <IconButton icon="redo" label="Redo (Ctrl+Shift+Z)" disabled={!session.canRedo.value} onClick={() => session.redo()} />
            <IconButton icon="help" label="Keyboard shortcuts (?)" onClick={() => (shortcutsOpen.value = true)} />
            <button type="button" class="button" title={`Say what should change, and ${currentAssistantName.value} does it while you watch`} aria-pressed={session.panel.value === 'ask'} onClick={() => (session.panel.value = 'ask')}>
              <Icon name="ask" />
              {session.asking.value ? `${currentAssistantName.value} is editing…` : 'Edit with AI'}
            </button>
            <button type="button" class="button primary" onClick={() => (exportOpen.value = true)}>
              <Icon name="export" />
              Export
            </button>
          </>
        ) : settingsAt.value ? (
          <>
            <button type="button" class="back" onClick={() => (settingsAt.value = null)}>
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
          </>
        )}
      </header>
      {session ? (
        <Editor key={session.dir} session={session} />
      ) : settingsAt.value ? (
        <SettingsPage first={settingsAt.value} onClose={() => (settingsAt.value = null)} />
      ) : plan ? (
        <PlanPage key={plan.id} plan={plan} />
      ) : (
        <div class="shell">
          <Menu onSettings={() => (settingsAt.value = 'recording')} />
          <main key={page.value} class={`home at-${page.value}`}>
            {page.value === 'planned' ? <Plans />
              : page.value === 'recorded' ? <Library />
              : page.value === 'voiceover' ? <VoiceoverPage />
              : busy ? <RecordingNow /> : stream.value.phase !== 'off' ? <StreamingNow /> : <Studio />}
          </main>
        </div>
      )}
      {exportOpen.value && <ExportDialog />}
      <TopicsDialog />
      <ShortcutsDialog />
      <Toasts />
    </>
  )
}
