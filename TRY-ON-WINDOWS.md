# Try on Windows

PunchIn targets Windows 10/11. This dev machine is Linux with no screen, so
everything except live capture was built and tested here with made-up
recordings. **Live Windows capture is not implemented yet** — the backend sits
behind `src/shared/capture/capture.ts`. Windows builds (v0.2.0+) run in clearly
labeled **DEMO mode**: sources marked "DEMO — generated, not your actual screen"
produce generated recordings so the full record -> export flow can be tried;
`src/main/windowsBackend.ts` swaps to real capture when it is implemented.
Nothing below has been run on Windows.

## To implement first (the Windows capture backend)

1. Source picker: `desktopCapturer.getSources({ types: ['screen', 'window'] })`
   in the main process, exposed through `listSources()`.
   Expected: the app's source dropdown lists real screens and windows.
2. Screen/window video without the cursor: capture via `getDisplayMedia` (or
   `desktopCapturer` + `chromeMediaSourceId`) with the cursor hidden, saved as
   `video.mp4`. Mic via `getUserMedia({ audio: true })`, system loopback audio
   via `getDisplayMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } } })`
   where Windows allows it, webcam via `getUserMedia({ video: true })` — each to
   its own file (`mic.wav`, `system.wav`, `webcam.mp4`).
   Expected: a recording folder with cursorless video and separate audio files.
3. Input events for `events.json`: global mouse move/click/scroll and window
   bounds on the same clock as the video (needs a small native helper or
   low-level hooks; Electron alone cannot see global input). Typing is recorded
   only as "typing happened at t" — never which keys.
   Expected: `events.json` validates and click times match video frames within
   ~100 ms.

## To try once the backend exists

1. `npm install && npm run dev`, pick a screen, Record, click around ~10 s,
   press Ctrl+Shift+X.
   Expected: 3-2-1 countdown, recording indicator with elapsed time, stop via
   button or shortcut; a complete recording folder appears in the list.
2. Crash recovery: start a recording, kill the app, restart.
   Expected: the partial recording shows under "Recover after a crash";
   "Mark recovered" lists it as a normal recording.
3. Export a recording to MP4 (renderer from milestone 2).
   Expected: smooth zooms on clicks, enlarged cursor with click ripple,
   rounded-corner background with shadow, mic+system audio in sync.
4. Review screen: click **Review** on a recording.
   Expected: the preview plays the automatic result — zooms, enlarged
   cursor, click glow, silences cut — with mic/system audio in sync;
   play/pause and the seek bar work; a "Silences cut — Xs saved" note
   appears when cutting removed time.
5. Review edits: toggle a zoom off (delete), drag its scale slider
   (resize), move the zoom-strength slider, change background color,
   padding, corner radius and backdrop, then Export.
   Expected: the preview updates live to match every edit; the exported
   MP4 shows them (deleted zoom stays full screen, resized zoom is
   stronger, new background) and the recording's `project.json` contains
   the edits. "Reset all edits" restores the automatic result.
   Note: the preview renders below full resolution for speed, so it can
   look softer than the export, and on long recordings it may drop frames
   (milestone 10 speed work) — audio must stay in sync regardless.
6. Captions: open Review, click **Transcribe audio** in the Captions section.
   Expected on a DEMO recording: captions appear (demo recordings carry a
   scripted speech file, so this works without a speech model). On a REAL
   recording: a clear error explains that no local speech model is
   configured — real transcription needs whisper.cpp, whose binary and model
   are downloaded only when you ask (set `PUNCHIN_WHISPER_CLI` and
   `PUNCHIN_WHISPER_MODEL` to point at them; the whisper.cpp JSON output
   parsing is written but NOT yet verified against a real binary).
   Then toggle captions off/on, edit a caption text, and Export.
   Expected: the preview shows the caption pill with the spoken word
   highlighted; the exported MP4 has the captions burned in and a matching
   `.srt` sits next to it, timed to the exported (silence-cut) video;
   editing a text removes that segment's word highlighting.
