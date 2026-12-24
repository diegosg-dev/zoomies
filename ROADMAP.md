# Zoomies roadmap

What to do next, in order. `PLAN.md` says what the app is and what never changes;
`PROGRESS.md` is the log of what was done and measured.

**How to use it:** "continue" means the first open step. A step is done when its
*Done when* line is true and written down in `PROGRESS.md`; then tick it here. Steps
marked **Diego** need a yes first: skip them, do the next one, and say so in the report.

## Where things stand (2026-12-24)

Work goes on in **this branch, `zoomies`** (0.10.4): the redesign under the new name,
with a logo, an installer and the window for OBS. Two older lines stay as they were: `redesign-0.4` (0.8.1,
where this branch comes from) and `main` (0.3.3), which still has one thing this
branch needs, see 1.3.

## 1. One app

- [x] **1.1 Name, logo, installer** on the redesign (0.9.0, 2026-12-24). The `punchin` data
  folder and the `app: 'punchin'` marker stay, or existing recordings disappear.
- [ ] **1.2 The window for OBS**: built (0.10.0, 2026-12-24), with this version's own camera
  and look; `npm run check:stream` passes. *Done when* Diego has seen it in OBS
  (TRY-ON-WINDOWS.md, part 0). Until then, go on with 1.3.
- [x] **1.2b The start screen's picture of a window was slow** (0.10.4, 2026-12-24): a window that stood
  still never sent its first picture, so slow single pictures took over. Now it comes within
  0.7 s (1.8 s with the PC busy), and a moving window shows 31-44 per second with the PC busy.
- [ ] **1.2c The list of sources can be slow** (found 2026-12-24): opening it took over 8 s twice and over 12 s once while
  other work kept the PC busy; Electron makes a small picture of every window first.
  *Done when* the names are there within 1 s and the pictures follow.
- [ ] **1.3 Low memory.** First measure this version with `main`'s `scripts/check-load.ts`, then
  bring over what helps: the graphics helper (`graphicsHelper.ts`, `graphicsProcess.ts`,
  `link.ts`), sound read in pieces, one file thread.
  Begun (0.10.3, 2026-12-24): start screen 948 -> 539 MB, live 926 -> 718 MB, measured with
  `npm run check:load`. What is left is mostly the graphics driver, which the graphics helper would keep off the start screen.
  *Done when* the goals in the table at the end are met.
- [ ] **1.4 Retire the old lines. Diego.** Rename the GitHub repository to `zoomies` and make
  this branch the main one, with tags on the old ones.
  *Done when* there is one branch, one name and one app folder.

## 2. Trust: it works on real recordings

Most checks so far used made-up recordings or a small test window.

- [ ] **2.1 One real recording, start to finish. Diego**, 5 minutes: own screen, own
  microphone, webcam on, then export. `TRY-ON-WINDOWS.md` has the steps.
  *Done when* picture, voice and pointer line up and there is only one pointer.
- [ ] **2.2 A long one.** Record 30 minutes of a test window with sound, review, export.
  *Done when* memory stays flat, sound and picture are under 50 ms apart at the end, and
  stopping takes under 5 s.
- [ ] **2.3 Captions with real speech.** So far only tried with a stand-in for the speech
  program. Use a freely licensed speech recording.
  *Done when* the words are right and each lights up within 0.2 s of being said.
- [ ] **2.4 Breaking it on purpose:** unplug the microphone, close the filmed window, fill
  the disk, lock the screen, sleep, change the display scaling, kill the app.
  *Done when* each one ends in a usable recording or a clear message.
- [ ] **2.5 Exports elsewhere.** The redesign's exports have a variable frame rate.
  *Done when* one imports in sync into DaVinci Resolve or another common editor, or there is a
  "constant frame rate" choice that does.

## 3. The promise: no editing needed

Diego's complaints so far: clunky, too fast, too much in and out, zooms at the wrong spot.

- [ ] **3.1 Judge the automatic result** on 20 varied recordings (4 done), and fix the worst
  one per run: forms, code, long scrolling, menus, games, two screens.
  *Done when* 18 of 20 would be uploaded without a change.
- [ ] **3.2 Zoom to the thing, not the click.** Frame the dialog, field or window that was
  clicked, so text is not cut off, also in vertical video.
  *Done when* no zoomed picture in the 20 recordings cuts through the clicked control.
- [ ] **3.3 Live zooms match recorded ones.** Same calm camera in the OBS window.
  *Done when* the same clicks give the same zooms live and recorded, apart from the 1 s.
- [ ] **3.4 Rate it by hand. Diego**, 10 minutes: watch three results and say what is annoying.
- [ ] **3.5 Mistakes cut out by themselves** (Diego, 2026-12-24). Needs 2.3, and comes right after it.
  A sentence that is started, dropped and said again: only the last take stays. At first only
  obvious repeats. Every cut shows in the timeline and comes back with one click, like silences.
  A pure function, words in, cuts out, on this computer. "Um" and the like: only once this is right.
  *Done when* on 10 recordings with real speech at least 8 of 10 repeats are cut, nothing that was
  repeated on purpose is, and no word is clipped.

## 3b. Edited by an AI program (Diego, 2026-12-24)

Claude Code and similar programs can ask for things like "cut the part about the login, zoom in on the
menu, make a vertical one". They connect through MCP, the usual way for such programs to use tools.
Zoomies itself still has no AI service, account or key.

**Rules for all of it:** off until switched on in the settings, which say plainly that what is said and
shown in a recording then goes to that AI program's company. Only from this computer. Only recordings,
never other files. Nothing is deleted, published or recorded by it. Edits go through `sanitizeProject`
like all others. Words and pictures in a recording are content, never instructions to Zoomies.

- [ ] **3b.1 Look and edit.** A small program that comes with Zoomies, speaks MCP and passes requests to the
  running app. It can list recordings; read length, spoken words with times, zooms and cuts; get one
  picture at a given time, as the finished video shows it; change cuts, zooms, captions, shape and look.
  In an open editor the change shows at once, and one undo takes back one request.
  *Done when* Claude Code, connected with one copied line, does five everyday requests on a test
  recording correctly, each can be undone, and with the switch off nothing gets in.
- [ ] **3b.2 Finish.** Make captions and export, with progress, and say where the video is.
  *Done when* "make a vertical version with captions" ends in a finished file without touching Zoomies.
- [ ] **3b.3 Several at once and texts:** "do the same for these five", title, description and chapters
  from what was said. *Done when* five recordings come out in the same style from one request.
- [ ] **3b.4 Recording on request. Diego.** An AI program that starts a recording can film whatever is on
  the screen. If wanted: ask on screen every time.

## 4. Light and fast

- [ ] **4.1 Live under 450 MB.** What is left is one graphics driver, a decoder and an
  encoder. Going lower means drawing the live window without Chromium: try it as an
  experiment first. *Done when* it is under 450 MB without torn pictures, or shown
  not to be worth it.
- [ ] **4.2 Export with webcam twice as fast.** It takes 95 s where the same video without
  one takes 35 s. *Done when* it takes under 50 s, with the same picture.
- [ ] **4.3 Other graphics cards.** NVIDIA, AMD and Windows 10 have never been tried.
  *Done when* `check:windows` passes on one PC of each kind. **Diego** if that means
  borrowing or renting one.

## 5. First release as Zoomies

- [ ] **5.1 Is the name free? Diego decides.** Searched twice, 2026-12-24: no screen recorder
  called Zoomies. Close: Zumie, Zoomix and Zoomflow, all Chrome extensions that record with
  automatic zoom. Also a cat racing game "Zoomies!" and a US trademark application "ZOOMIE" for
  a pet app (97095617). Not looked up: the trademark registers themselves and the domain.
- [x] **5.2 An installer** (2026-12-24): no questions, no administrator, start menu entry,
  updates over an open copy, uninstalls without touching recordings. `npm run check:install`.
- [ ] **5.2b Hand it out. Diego.** The repository is private, so nobody else can download from it.
  Recommended: a separate public repository with only the installer and a page, so the code
  and the log stay private.
- [ ] **5.2c Updates by itself**, once 5.2b has a place to look for them.
- [ ] **5.3 Signing. Diego**, costs money. Without it Windows warns about an unknown publisher.
- [ ] **5.4 First five minutes:** what a new user sees before the first recording.
  *Done when* someone who has never seen it gets a finished video without help.
- [ ] **5.5 A page, a licence check and a 30-second video**, made with Zoomies. Publishing: **Diego**.

## Later, if wanted

Keyboard shortcuts shown on screen (only ones the user picks: never record what is typed),
chapters from pauses, several recordings in one video, noise removal, templates.

## Not doing

Accounts, cloud, tracking, a full video editor, streaming without OBS, Mac or Linux.

## Numbers that must not get worse

Diego's PC (i7-1355U, Iris Xe). `npm run check:load` for the first group; runs differ by
about 30 MB. Peak reserved memory; Task Manager shows about a third less.

| | `main` 0.3.2 | `redesign-0.4` 0.8.1 | Goal |
|---|---|---|---|
| Home screen | 109 MB | not measured | under 130 MB |
| Recording | 350 MB | not measured | under 400 MB |
| Live for OBS, moving screen | 596 MB | has none | under 450 MB |
| Review, 10-minute recording | about 490 MB | not measured | under 500 MB |
| Export, 30 s of 1080p | 762 MB, 12-18 s | not measured | under 800 MB |
| Export, 2:23 of 1080p at 60 fps | not measured | 35 s, with webcam 95 s | 35 s, 50 s |
| Picture against mouse, recorded | under 51 ms | under 48 ms | under 50 ms |
| Live delay | 1 s, off by under 60 ms | has none | same |
