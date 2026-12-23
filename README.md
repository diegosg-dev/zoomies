<img src="assets/icon.svg" width="64" height="64" alt="">

# PunchIn

Created in [T3 Code](https://t3.codes).

A screen recorder for Windows that finishes the video for you: it zooms in where
you click, enlarges and smooths the pointer, cuts silences, puts your webcam and
captions on top, and exports wide or vertical MP4s. Everything stays on your
computer.

Press record, use the computer, press stop. The result opens finished; if you
want to change something, there is a timeline with every zoom and cut on it.

## Working on it

- `npm install`, then `npm run dev` starts the app, `npm test` runs the tests.
  On Windows the first test run downloads FFmpeg and whisper.cpp into `.tools/`
  and checks their checksums. If npm skipped Electron's own download, run
  `node node_modules/electron/install.js` once.
- `npm run dist:win` builds the Windows app into `dist/`.
- `npm run icon` redraws `assets/icon.png` from `assets/icon.svg`.
- [TRY-ON-WINDOWS.md](TRY-ON-WINDOWS.md): what has been tried on a real Windows
  computer and what has not. [PLAN.md](PLAN.md), [PROGRESS.md](PROGRESS.md):
  plan and log. [LICENSES.md](LICENSES.md): everything it is built from.
