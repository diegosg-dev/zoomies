import { useEffect, useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { ImportButton } from './library'
import { Voiceover } from './narration'
import { openPlan } from './plans'
import { dateOf, library, openEditor, opening, plans, refreshPlans } from './store'
import { Icon, Segmented } from './ui'

/** Dedicated place to record voiceovers alone, against a plan, or over an existing or imported video. */
export function VoiceoverPage() {
  const [tab, setTab] = useState<'videos' | 'plans'>('videos')
  useEffect(() => {
    void refreshPlans()
  }, [])
  const videos = library.value
  const all = plans.value.plans
  return (
    <section class="voice-page">
      <header class="page-head">
        <h1>Voiceover</h1>
        <ImportButton forVoiceover />
        <Voiceover onSaved={() => setTab('plans')} />
      </header>
      <p class="page-none">Record your voice on its own, follow a plan, or speak while a video plays.</p>
      <Segmented<'videos' | 'plans'>
        label="Record a voiceover for"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'videos', label: 'Videos' },
          { value: 'plans', label: 'Plans' }
        ]}
      />
      {tab === 'videos' ? (
        <>
          {videos?.length === 0 && <p class="page-none">Import a finished video or Short to add a voiceover.</p>}
          <ul class="voice-list">
            {videos?.map((r) => (
              <li key={r.dir} class="voice-item">
                {r.poster && <img src={r.poster} alt="" />}
                <button type="button" class="voice-open" disabled={!!opening.value} onClick={() => void openEditor(r.dir, true)}>
                  <b>{r.title ?? dateOf(r.manifest.createdAt)}</b>
                  <small>{clock(r.videoSec ?? r.manifest.durationSec)}</small>
                </button>
                <button type="button" class="button" disabled={!!opening.value} onClick={() => void openEditor(r.dir, true)}>
                  <Icon name="mic" />
                  {opening.value === r.dir ? 'Opening…' : 'Voiceover'}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          {!all.length && <p class="page-none">Choose Record voice to save your first take here.</p>}
          <ul class="voice-list">
            {all.map((plan) => (
              <li key={plan.id} class="voice-item">
                <button type="button" class="voice-open" onClick={() => (openPlan.value = plan.id)}>
                  <b>{plan.title}</b>
                  <small>{plan.take ? 'Voice recorded' : 'No take yet'}</small>
                </button>
                <Voiceover plan={plan} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
