/**
 * The pictures of the real app. On a wide page one of them is shown at a time: first all of it, then it moves in on the
 * spot the text is about, as a video by Zoomies would. On a narrow one
 * they are a row to swipe through, already close (styles.css).
 */
const LOOK_MS = 1300

export function startApp(root: HTMLElement, calm: MediaQueryList): void {
  const tricks = [...root.querySelectorAll<HTMLElement>('.trick')]
  const zoom = root.querySelector<HTMLButtonElement>('#app-zoom')!
  let shown = -1
  let timer = 0

  const close = (yes: boolean): void => {
    clearTimeout(timer)
    root.dataset.close = String(yes)
    zoom.textContent = yes ? 'Show all of it' : 'Move in'
  }
  const show = (n: number): void => {
    shown = n
    tricks.forEach((t, i) => {
      t.dataset.on = String(i === n)
      t.querySelector('button')!.setAttribute('aria-pressed', String(i === n))
    })
    const img = tricks[n]!.querySelector('img')!
    close(calm.matches)
    if (calm.matches) return
    // not before there is something to see
    void img.decode().catch(() => {}).then(() => {
      if (shown === n) timer = window.setTimeout(() => close(true), LOOK_MS)
    })
  }

  tricks.forEach((t, i) => {
    const name = t.querySelector('h3')!
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = name.textContent
    b.addEventListener('click', () => {
      show(i)
      // in the row to swipe through; on a wide page it is in view already
      t.scrollIntoView({ block: 'nearest', inline: 'start', behavior: calm.matches ? 'auto' : 'smooth' })
    })
    name.replaceChildren(b)
    // the text and the space around it can be pressed too
    t.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('button, figure')) show(i)
    })
  })
  zoom.hidden = false
  zoom.addEventListener('click', () => close(root.dataset.close !== 'true'))
  tricks.forEach((t, i) => { t.dataset.on = String(i === 0) })
  close(false)
  const seen = new IntersectionObserver((e) => {
    if (!e[0]?.isIntersecting) return
    seen.disconnect()
    if (shown < 0) show(0)
  }, { threshold: 0.5 })
  seen.observe(root.querySelector('.tricks')!)
}
