# Try on Windows

Nothing here has been run on Windows yet. Live capture sits behind the small
interface in `src/shared/capture/capture.ts`; only the fake (generated test
recording) exists so far. PunchIn targets Windows 10/11 — this Linux machine
has no screen, so all of the above was built and tested with made-up recordings.

Try these on a Windows 10/11 machine, in order:

1. `npm install && npm run dev`, choose a screen, press record, click around
   for ~10 seconds, press the stop shortcut.
   Expected: a recording folder appears containing `video.mp4` with NO mouse
   cursor drawn in, `mic.wav`, `system.wav`, `events.json` (moves, clicks,
   scrolls, window bounds on the video clock), `recording.json`, `project.json`.
2. Clock check: click once at a known moment, then compare that click's time in
   `events.json` with the video frame where the click lands.
   Expected: they match within about 100 ms.
3. Crash recovery: start a recording, kill the app, restart it.
   Expected: the partial recording folder survives and can be opened/planned.
4. Export a sample recording to MP4 (milestone 2 renderer).
   Expected: smooth zoom on each click, enlarged cursor with click effect,
   rounded-corner background, mic and system audio in sync.
