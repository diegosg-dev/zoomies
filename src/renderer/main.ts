export {}

declare global {
  interface Window {
    punchin?: { version: string }
  }
}

const version = window.punchin?.version
const app = document.querySelector('#app')
if (app) {
  const p = app.querySelector('p')
  if (p) p.textContent = `Record your screen. Stop. Get a finished video. (v${version ?? 'dev'})`
}
