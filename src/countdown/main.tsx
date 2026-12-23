import '@fontsource-variable/mona-sans/wdth.css'
import './countdown.css'
import { signal } from '@preact/signals'
import { render } from 'preact'
import type { OverlayApi } from '../shared/ipc'

// listening before anything is drawn, so that the first number is never missed
const count = signal<number | null>(null)
;(window as unknown as { overlay: OverlayApi }).overlay.onCount((n) => (count.value = n))

/** A viewfinder that closes in with every second, and flies open when it is over. */
function Numbers() {
  const n = count.value
  if (n === null) return null
  return (
    <div class="count" data-go={n === 0}>
      <div class="finder" key={`f${n}`}><i /><i /><i /><i /></div>
      {n > 0 && <b key={n}>{n}</b>}
      {n > 0 && <p>Esc to cancel</p>}
    </div>
  )
}

render(<Numbers />, document.querySelector('#app')!)
