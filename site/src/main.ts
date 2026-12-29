import './styles.css'
import { startApp } from './app'
import { drawDog, letteringSvg, track } from './art'
import { saleOf, shop } from './config'
import { startDemo } from './demo'
import { startDive } from './dive'
import { findInstaller, isWindows, type Installer } from './download'
import { startEdit } from './edit'
import { startLive } from './live'
import { startWaitlist } from './waitlistClient'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
document.documentElement.classList.add('js')

/* ---------- the shop: the page is written for "download it", this changes it when that is not so ---------- */
const buttons = [...document.querySelectorAll<HTMLAnchorElement>('[data-buy]')]
const say = (id: string, text: string): void => { document.querySelector(id)!.textContent = text }
const sale = saleOf(shop)
if (sale.open) {
  for (const a of buttons) {
    a.href = sale.url
    a.textContent = `Buy for ${sale.price}`
  }
  say('#tag-price', sale.price)
  say('#tag-note', 'per year')
  say('#price-title', 'One price, all of it.')
  say('#price-text', shop.terms)
} else {
  if (!isWindows(navigator.userAgent)) elsewhere()
  void findInstaller().then((found) => {
    if (found) describe(found)
    else if (found === null) notOut()
  })
}

function describe({ version, href, size }: Installer): void {
  for (const a of buttons) if (a.getAttribute('href') === './download') a.href = href
  say('#price-version', `Version ${version}${size ? `, ${size}` : ''}, for Windows 11 and recent Windows 10.`)
  if (size) say('[data-size]', `, ${size}`)
}

/** On a phone or a Mac the installer is of no use: the buttons lead to the tag, and there the page can be sent on. */
function elsewhere(): void {
  for (const a of buttons) {
    if (a.closest('#price')) a.classList.add('plain')
    else {
      a.href = '#price'
      a.textContent = a.classList.contains('small') ? 'Get it' : 'Get it for Windows'
    }
  }
  const send = document.querySelector<HTMLButtonElement>('#send')!
  const url = new URL('./', location.href).href
  send.hidden = false
  send.classList.remove('plain')
  send.parentElement!.prepend(send)
  const canShare = typeof navigator.share === 'function'
  if (!canShare) send.textContent = 'Copy the link for my PC'
  send.addEventListener('click', () => {
    if (canShare) return void navigator.share({ title: 'Zoomies', url }).catch(() => {})
    // without https there is no clipboard, then the address itself has to do
    void Promise.resolve(navigator.clipboard?.writeText(url)).then(
      () => say('#send-status', navigator.clipboard ? 'Copied. Open it on your PC.' : `Open ${url} on your PC.`),
      () => say('#send-status', `Open ${url} on your PC.`)
    )
  })
}

/** No installer anywhere. */
function notOut(): void {
  for (const a of buttons) {
    a.href = a.closest('#price, footer') ? '#try' : '#price'
    a.textContent = a.closest('#price, footer') ? 'Try the zoom meanwhile' : a.classList.contains('small') ? 'Get it' : 'When can I get it?'
    a.classList.remove('plain')
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-out], #send')) el.hidden = true
  say('#price-title', 'Not out just yet.')
  say('#price-text', 'Zoomies is still being tested on real Windows PCs. We’re planning a simple annual license. The price goes on this tag the day it’s ready.')
  say('#tag-price', 'Soon')
  say('#tag-note', 'good dog, wait')
  if (shop.waitlist) document.querySelector<HTMLElement>('#waitlist')!.hidden = false
}
if (shop.supportEmail) {
  const a = document.querySelector<HTMLAnchorElement>('#support')!
  a.href = `mailto:${shop.supportEmail}`
  a.hidden = false
}

for (const el of document.querySelectorAll('[data-wordmark]')) el.innerHTML = letteringSvg()

/* ---------- small dogs ---------- */
function fit(canvas: HTMLCanvasElement): { c: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const { width: w, height: h } = canvas.getBoundingClientRect()
  canvas.width = Math.max(1, Math.round(w * dpr))
  canvas.height = Math.max(1, Math.round(h * dpr))
  const c = canvas.getContext('2d')!
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { c, w, h }
}
const straight = (w: number, y: number) => track([{ x: 0, y }, { x: w / 2, y }, { x: w, y }], false)

/** The dog on the menu gets longer the further you have read. */
const reader = document.querySelector<HTMLCanvasElement>('#reader')!
let waiting = false
const drawReader = (): void => {
  waiting = false
  const { c, w, h } = fit(reader)
  const far = window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight)
  const size = 13
  const length = 26 + Math.max(0, Math.min(1, far)) * (w - 92)
  drawDog(c, { track: straight(w, h - size * 1.02), head: 24 + length, length, size, run: 0, gait: 0 })
}
const askReader = (): void => {
  if (!waiting) requestAnimationFrame(drawReader)
  waiting = true
}
window.addEventListener('scroll', askReader, { passive: true })

/** Reading on hides the menu, so that it covers nothing. Going back up brings it back. */
const menu = document.querySelector<HTMLElement>('.menu')!
let lastY = window.scrollY
window.addEventListener('scroll', () => {
  const y = window.scrollY
  if (Math.abs(y - lastY) < 8) return
  menu.dataset.away = String(y > lastY && y > document.querySelector<HTMLElement>('#top')!.offsetHeight - window.innerHeight)
  lastY = y
}, { passive: true })

/** As long as the page is wide. */
const longest = document.querySelector<HTMLCanvasElement>('#longest')!
const drawLongest = (): void => {
  const { c, w, h } = fit(longest)
  const size = h * 0.46
  const sag = track([{ x: 0, y: h * 0.42 }, { x: w * 0.3, y: h * 0.5 }, { x: w * 0.7, y: h * 0.5 }, { x: w, y: h * 0.42 }], false)
  drawDog(c, { track: sag, head: sag.length - size * 2, length: sag.length - size * 3.4, size, run: 0, gait: 0 })
}

const redraw = (): void => {
  drawReader()
  drawLongest()
}
redraw()
window.addEventListener('resize', redraw)

startDive(document.querySelector<HTMLElement>('#top')!, calm)
startApp(document.querySelector<HTMLElement>('#app')!, calm)
startDemo(document.querySelector<HTMLElement>('#try')!, calm)
startEdit(document.querySelector<HTMLElement>('#edit')!, calm)
startLive(document.querySelector<HTMLElement>('#live')!, calm)
startWaitlist(document.querySelector<HTMLFormElement>('#waitlist'))
