import './styles.css'
import { drawDog, letteringSvg, track, type Pt } from './art'
import { saleOf, shop } from './config'
import { startDemo } from './demo'
import { startDive } from './dive'
import { startEdit } from './edit'
import { startLive } from './live'
import { startWaitlist } from './waitlistClient'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
document.documentElement.classList.add('js')

/* ---------- the shop: the page is written for "not on sale", this opens it ---------- */
const sale = saleOf(shop)
if (sale.open) {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-buy]')) {
    a.href = sale.url
    a.textContent = `Buy for ${sale.price}`
  }
  document.querySelector('#tag-price')!.textContent = sale.price
  document.querySelector('#tag-note')!.textContent = 'per year'
  document.querySelector('#price-title')!.textContent = 'One price, all of it.'
  document.querySelector('#price-text')!.textContent = shop.terms
  const waitlistForm = document.querySelector<HTMLElement>('#waitlist')
  const priceActions = document.querySelector<HTMLElement>('#price-actions')
  if (waitlistForm) waitlistForm.hidden = true
  if (priceActions) priceActions.hidden = false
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

/** Curled up, because there is nothing left to do. */
const sleeper = document.querySelector<HTMLCanvasElement>('#sleeper')!
const drawSleeper = (): void => {
  const { c, w, h } = fit(sleeper)
  const size = Math.min(w, h) * 0.2
  const roll: Pt[] = []
  for (let i = 0; i <= 40; i++) {
    const a = 0.9 + (i / 40) * Math.PI * 3.35
    const r = size * (0.45 + (i / 40) * 1.5)
    roll.push({ x: w / 2 + Math.cos(a) * r * 1.12, y: h / 2 + Math.sin(a) * r * 0.92 })
  }
  const line = track(roll, false)
  c.fillStyle = 'rgb(29 10 3 / 0.1)'
  c.beginPath()
  c.ellipse(w / 2, h / 2 + size * 1.75, size * 2.7, size * 0.75, 0, 0, Math.PI * 2)
  c.fill()
  c.fillStyle = '#321005'
  c.beginPath()
  c.arc(w / 2, h / 2, size, 0, Math.PI * 2)
  c.fill()
  drawDog(c, { track: line, head: line.length, length: line.length, size, run: 0, gait: 0, asleep: true })
}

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
  drawSleeper()
  drawLongest()
}
redraw()
window.addEventListener('resize', redraw)

startDive(document.querySelector<HTMLElement>('#top')!, calm)
startDemo(document.querySelector<HTMLElement>('#try')!, calm)
startEdit(document.querySelector<HTMLElement>('#edit')!, calm)
startLive(document.querySelector<HTMLElement>('#live')!, calm)
startWaitlist(document.querySelector<HTMLFormElement>('#waitlist'))
