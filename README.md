<img src="assets/icon.svg" width="64" height="64" alt="">

# Zoomies

Created in [T3 Code](https://t3.codes).

A screen recorder for Windows that finishes the video for you: it zooms in where
you click, enlarges and smooths the pointer, cuts silences, changes between your face and the screen, puts your webcam and
captions on top, and exports wide or vertical MP4s. Everything stays on your
computer.

Press record, use the computer, press stop. The result opens finished; if you
want to change something, there is a timeline with every zoom and cut on it.

**Also:** once there are captions, a sentence you began and said again is cut out, and only the last attempt stays. Put
pictures, videos or see-through animations on top of the video while your voice goes on. Mark chapters: they are saved in
the video and ready to paste for YouTube. Save a look you like and use it for the next video, or for all new ones.

**Topics:** write down what you want to talk about, with notes and links. While you record, the current topic stands above the
recorder bar, which is never in the video; Ctrl+Alt+N goes to the next one and Ctrl+Alt+B back. Each becomes a chapter.

**Streaming:** "Go live" opens a clean window called Zoomies Live, with the same zooms and
look and your camera, 1 second behind. OBS shows it as a Window Capture and does the streaming. Press Record as well,
and the stream can be edited afterwards. 
Hold Ctrl+Alt and use the mouse (wheel, drag, click) to direct the zoom yourself, live or recording.

**Edit with AI:** press the button in the editor, paste into Claude Code and say what you want. It reads what was said and
clicked, looks at the finished picture, cuts, zooms, corrects captions, puts pictures on top, makes chapters, uses your saved styles, writes your list of topics, exports, and is told when something it tried is
wrong. Changes show up at once and can be undone. Settings, "Connect Claude Code" makes this work in every
conversation without pasting; "Copy setup for others" is the same for any program that speaks MCP. AI programs
cannot start a recording or delete one.

## Install it

Windows 11, or Windows 10 version 2004 and later. Open `Zoomies-Setup-0.15.2.exe`: it
installs without questions or administrator rights and starts Zoomies. Windows may
warn about an unknown publisher, because the app is not signed yet: "More info", then
"Run anyway". To remove it, use Settings, Apps; your recordings stay.

`Zoomies-0.15.2-win.zip` is the same app without installing.

It contains FFmpeg (GPL-3.0) and other free software: [LICENSES.md](LICENSES.md) says
where to get their source code.

## Working on it

- `npm install`, then `npm run dev` starts the app, `npm test` runs the tests.
  On Windows the first test run downloads FFmpeg and whisper.cpp into `.tools/`
  and checks their checksums. If npm skipped Electron's own download, run
  `node node_modules/electron/install.js` once.
- `npm run check` runs types, tests and build. `npm run dist:win` builds the installer and
  the zip into `dist/`; `npm run check:install` then installs, records, exports, updates
  and uninstalls it for real. `npm run check:stream` measures the window for OBS,
  `npm run check:agent` uses Zoomies the way an AI program does. `npm run check:speech` measures the cutting of repeated
  sentences with real voices, `npm run score:ai` how well an AI program fulfils 14 fixed wishes; both say at the top how.
- `npm run icon` redraws `assets/icon.png` and `icon.ico` from `assets/icon.svg`.
- [ROADMAP.md](ROADMAP.md): what comes next. [TRY-ON-WINDOWS.md](TRY-ON-WINDOWS.md): what has been tried on a real Windows
  computer and what has not. [PLAN.md](PLAN.md), [PROGRESS.md](PROGRESS.md):
  plan and log. [LICENSES.md](LICENSES.md): everything it is built from.
