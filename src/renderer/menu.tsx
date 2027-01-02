import { isDone } from '../shared/plans'
import { library, page, plans, recorder, recoverable, stream, type Page } from './store'
import { Icon } from './ui'

function Item({ to, name, count, alert }: { to: Page; name: string; count?: number; alert?: string }) {
  const live = to === 'record' && (recorder.value.phase === 'recording' || stream.value.phase === 'on')
  return (
    <button type="button" class={`menu-${to}`} aria-current={page.value === to ? 'page' : undefined} onClick={() => (page.value = to)}>
      {to === 'record' ? <i class="menu-dot" data-on={live} /> : <Icon name={to === 'planned' ? 'chapters' : to === 'voiceover' ? 'mic' : 'play'} size={18} />}
      {name}
      {alert ? <small class="alert" title={alert} aria-label={alert} role="img"><Icon name="alert" /></small> : count ? <small class="tabular">{count}</small> : null}
    </button>
  )
}

/** The main sections of the app. Each has the window to itself, so nothing is hidden further down. */
export const Menu = ({ onSettings }: { onSettings(): void }) => (
  <nav class="menu-side" aria-label="Zoomies">
    <Item to="record" name="Record" />
    <Item to="planned" name="Planned" count={plans.value.plans.filter((p) => !isDone(p)).length} />
    <Item to="recorded" name="Recorded" count={library.value?.length} alert={recoverable.value.length > 0 ? 'A recording was interrupted and can be recovered' : undefined} />
    <Item to="voiceover" name="Voiceover" />
    <span class="grow" />
    <button type="button" class="menu-settings" onClick={onSettings}><Icon name="gear" size={18} />Settings</button>
  </nav>
)
