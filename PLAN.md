# Zoomies plan

Follow the working rules in `AGENTS.md`. Local only: commit to `main`, never add a remote or push unless Diego asks.

**The app:** a Windows screen recorder for YouTubers, in the style of Screen Studio (which is Mac-only). Press record, use the computer, press stop, and get a finished video: smooth zooms where you clicked, a clean enlarged cursor, a nice background with rounded corners, silences cut and captions added.

**What makes it different:** free tools such as OpenScreen and Recordly already do zooms, but leave you in an editor. Zoomies' promise is *no editing*: the automatic result should be good enough to upload. Editing is optional and small.

Write it from scratch. You may read open-source projects to learn how they solve a problem, but do not copy code, and never copy Screen Studio's name, artwork or text. Check the licence of every dependency and list it in `LICENSES.md`.

## Fixed choices
- Electron, strict TypeScript, Vite, Vitest. Target Windows 10/11. No accounts, cloud, tracking or paid services. Recordings never leave the computer, unless the user connects an AI program to edit them (`ROADMAP.md`, 3b).
- A recording is a folder: raw video without the cursor drawn in if possible, separate mic and system audio, optional webcam, and `events.json` with timestamped mouse moves, clicks, scrolls and window bounds on the same clock as the video.
- **Privacy:** never record which keys were typed. At most record that typing happened and when.
- The raw recording is never altered. All edits live in `project.json` and can be undone.
- Decisions are pure functions: events in, camera path out; audio in, cuts out. Preview and export use the same renderer, so they match.
- FFmpeg for export, called as a separate program. Captions with a local speech model such as whisper.cpp, downloaded only when the user asks.

## This machine is Linux with no screen
Build and test everything except live Windows capture here, using made-up recordings: generated video plus scripted events. Export real frames and look at them. Keep Windows capture behind a small interface with a fake version for tests. Never claim Windows capture works; list what needs trying in `TRY-ON-WINDOWS.md` as short steps with the expected result.

## Each run
1. Read `PROGRESS.md` (create it on the first run). Check the tree is clean and that tests, typecheck and build pass before adding anything. Keep `node_modules` and recordings out of git.
2. Do the next milestone. If it is finished and less than 3 hours have passed since you started, do the next one.
3. Commit with tests, and update `PROGRESS.md` with what works, real results and known problems.

## Milestones
1. Recording format, test-recording generator, and the zoom planner: group nearby clicks, zoom in just before the action, hold, follow gently, zoom out when idle. No jitter, no zoom shorter than about a second, and never show outside the screen. Tests for each rule.
2. Renderer and MP4 export: zoom with spring easing, background, padding, rounded corners, shadow, smoothed enlarged cursor and click effect. Finish with a sample MP4 made from a test recording.
3. Desktop app: choose a screen or window, mic, system audio and webcam; countdown; record; stop shortcut; recover the recording after a crash. Write `TRY-ON-WINDOWS.md`.
4. Windows build as a portable zip made on this machine. If that needs Windows, write down exactly what is missing and carry on.
5. Review screen: play the automatic result, delete or resize a zoom, change background and zoom strength, export. Nothing more.
6. Cut silences, with natural padding, no clipped words, and picture and sound kept in sync. Show how much time was saved.
7. Captions: local transcription, word highlighting, editable text, SRT export.
8. Webcam bubble that shrinks or moves away during zooms.
9. Vertical version for Shorts that follows the action, from the same recording.
10. Speed: export of a 10-minute 1080p recording at 60 fps, measured and improved. Memory must stay flat on long recordings.
11. Judge the automatic results on 20 varied test recordings, and fix the worst one per run.

When milestone 11 finds nothing worth fixing, say it is finished and stop.
