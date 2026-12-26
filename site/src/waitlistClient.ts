export function isLikelyEmail(raw: string): boolean {
  const s = raw.trim()
  const at = s.indexOf('@')
  if (at <= 0 || at === s.length - 1 || /\s/.test(s) || s.length > 254) return false
  const domain = s.slice(at + 1)
  return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.') && !domain.includes('..')
}

export type WaitlistResponse =
  | { ok: true; status: 'joined' | 'already_joined' }
  | { ok: false; error?: string }

export function startWaitlist(form: HTMLFormElement | null): void {
  if (!form) return
  const input = form.querySelector<HTMLInputElement>('#waitlist-email')!
  const button = form.querySelector<HTMLButtonElement>('#waitlist-submit')!
  const status = form.querySelector<HTMLElement>('#waitlist-status')!

  const setStatus = (msg: string, state: 'idle' | 'error' | 'joined' | 'already'): void => {
    status.textContent = msg
    status.dataset.state = state
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const email = input.value.trim()
    if (!isLikelyEmail(email)) {
      setStatus('Please enter a valid email address.', 'error')
      input.focus()
      return
    }

    button.disabled = true
    const idleLabel = button.textContent ?? 'Join the waitlist'
    button.textContent = 'Joining...'
    setStatus('', 'idle')

    try {
      const res = await fetch('./api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      })
      const data = (await res.json().catch(() => ({ ok: false }))) as WaitlistResponse
      if (!res.ok || !data.ok) {
        setStatus((!data.ok && data.error) || 'Could not save your email right now. Please try again.', 'error')
        return
      }
      input.value = ''
      if (data.status === 'already_joined') {
        setStatus('You’re already on the list. We’ll write the day Zoomies is ready.', 'already')
      } else {
        setStatus('Good dog. You’re on the list — we’ll email you when Zoomies is ready.', 'joined')
      }
    } catch {
      setStatus('Could not reach the waitlist right now. Please try again in a moment.', 'error')
    } finally {
      button.disabled = false
      button.textContent = idleLabel
    }
  })
}
