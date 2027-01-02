# Zoomies roadmap

What to do next, in order. `PLAN.md` says what the app is and what never changes;
`PROGRESS.md` is the log of what was done and measured.

**How to use it:** "continue" means the first open step. A step is done when its
*Done when* line is true and written down in `PROGRESS.md`; then tick it here. Steps
marked **Diego** need a yes first: skip them, do the next one, and say so in the report.

## Where things stand (2026-12-25)

Work goes on in **`main`** (0.26.0): Zoomies with the timeline editor, OBS live window,
face-and-screen views, speed improvements, AI program tools, and voiceovers. All older lines
(`redesign-0.4`, `zoomies`, `zoomies-agent`, and the pre-redesign `main`) have been retired.

## 1. One app

- [x] **1.1 Name, logo, installer** on the redesign (0.9.0, 2026-12-24).
- [ ] **1.2 The window for OBS**: built (0.10.0, 2026-12-24), with this version's own camera
  and look; `npm run check:stream` passes. *Done when* Diego has seen it in OBS
  (TRY-ON-WINDOWS.md, part 0). Until then, go on with 1.3.
- [x] **1.2b The start screen's picture of a window was slow** (0.10.4, 2026-12-24): a window that stood
  still never sent its first picture, so slow single pictures took over. Now it comes within
  0.7 s (1.8 s with the PC busy), and a moving window shows 31-44 per second with the PC busy.
- [x] **1.2c The list of sources was slow** (0.12.2, 2026-12-25): the names are there in 2-15 ms, the pictures follow once the list is open.
- [ ] **1.2d Smooth on a busy PC** (Diego, 2026-12-24, his first real clip lagged). Done in 0.12.1: no freeze at cuts, no cuts through
  what is being shown. Left: pictures are still dropped when other programs take the processor.
  *Done when* a whole screen filmed and played while a build runs keeps 50 pictures per second in recording, live view and preview.
- [ ] **1.3 Low memory.** Measure this version with `npm run check:load`, then
  keep the graphics driver off the start screen via a separate graphics helper process,
  one file thread, and reading sound in pieces.
  Begun (0.10.3, 2026-12-24): start screen 948 -> 539 MB, live 926 -> 718 MB, measured with
  `npm run check:load`. Sound read in pieces done (0.12.2, 2026-12-25): editor with 10 minutes 903-971 -> 582-602 MB.
  Further trimmed (2026-12-25): start screen 468 MB avg / 520 MB peak at 2.2% CPU (5 processes; `audio` in-process, `Aim` lazy-opened, direct WebGL2 live canvas, post-live `GPU+` 325 -> 238 MB).
  What is left (`GPU+` 153 MB, `ffmpeg` 76 MB, `video_capture` 55 MB) needs the selective native Windows helper outlined in `NATIVE-HELPER.md`.
  *Done when* the goals in the table at the end are met.
- [x] **1.4 Retire the old lines.** (2026-12-25) Retired all old branches, tags, releases,
  and pre-rename references so there is one repository (`zoomies`), one branch (`main`),
  and one app folder.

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
  **Tried in 0.14.0** (2026-12-25, `npm run check:speech`, read English, on Linux): 14 of 436 words wrong, first words after a pause
  on time. The program for Windows has not run.
  **Exact in 0.17.0:** with 700 words of real conversations 9 of 10 light up within 0.15 s, before it was 1.2 s. Open: captions of accented English can
  come out in the speaker's own language, because the language is guessed from the sound. Since 0.18.0 it can be chosen in Captions.
- [ ] **2.3b Sound.** Noise out, evenly loud, no "um". **Built in 0.17.0:** the first two, on unless switched off. *Done when* Diego likes his own voice
  better with it than without (TRY-ON-WINDOWS.md 3e).
  **"Um" tried and left out** (2026-12-25): the speech program hears about 70 % of them, but about a third of the cuts would have taken more than
  0.1 s of a neighbouring word along, also with exact times and with cuts moved to the quietest spot. Not worth it until something places them better.
- [ ] **2.4 Breaking it on purpose:** unplug the microphone, close the filmed window, fill
  the disk, lock the screen, sleep, change the display scaling, kill the app.
  *Done when* each one ends in a usable recording or a clear message.
- [x] **2.5 Exports elsewhere** (0.21.0, 2026-12-26). The redesign's exports have a variable frame rate.
  *Done when* one imports in sync into DaVinci Resolve or another common editor, or there is a
  "constant frame rate" choice that does.
  The choice is there: "For another editing program" in the export window, `steady` for AI programs. In Blender's video editor every flash is on its beep;
  so is the usual export there. DaVinci Resolve and Premiere themselves have not been tried (TRY-ON-WINDOWS.md 5).

## 3. The promise: no editing needed

Diego's complaints so far: clunky, too fast, too much in and out, zooms at the wrong spot.

- [ ] **3.1 Judge the automatic result** on 20 varied recordings (4 done), and fix the worst
  one per run: forms, code, long scrolling, menus, games, two screens.
  *Done when* 18 of 20 would be uploaded without a change.
- [ ] **3.2 Zoom to the thing, not the click.** Frame the dialog, field or window that was
  clicked, so text is not cut off, also in vertical video.
  *Done when* no zoomed picture in the 20 recordings cuts through the clicked control.
  **Built in 0.14.0**, tried with made-up recordings only: the Windows calls behind it have never run (TRY-ON-WINDOWS.md 3b).
  Controls are only known in classic Windows programs, not in browsers.
- [ ] **3.3 Live zooms match recorded ones.** Same calm camera in the OBS window.
  *Done when* the same clicks give the same zooms live and recorded, apart from the 1 s.
  **Built in 0.15.0:** live zooms and the live view show the whole window or field too. One made-up dialog gives the same zoom
  live and recorded; real clicks on Windows have not been compared (TRY-ON-WINDOWS.md 3d).
  **Live made calm** (2026-12-26, Diego: the live version was "unusable", the one edited by an AI program "spectacular"): on that recording 7 zooms
  and 2 moves instead of 6 and 20 (`npm run judge:live`). Next: the automatic zooms of the finished video need the same rules. They still make 16 zooms at 2x there.
- [ ] **3.4 Rate it by hand. Diego**, 10 minutes: watch three results and say what is annoying.

## 3a. The first pass does what the AI edit did (Diego, 2026-12-26: "i like it a lot")

`FIRST-PASS.md` says what an AI program changed on Diego's recording and which rules follow from it. Do these before the rest of part 3, in this order.

- [ ] **3a.1 Face and voice together.** The camera was about 0.24 s late against the voice. Measure how late it hands over its pictures while
  recording and put that in `webcamOffsetSec`; a slider in the editor for what is left, also for older recordings.
  *Done when* a clap in front of the camera is seen and heard within 50 ms, in light and in the dark.
- [ ] **3a.2 Frame whole things.** Automatic zooms show the whole card, menu or section, as close as its size allows (1.25x to 1.9x), and stand still.
  *Done when* on Diego's recording no automatic zoom cuts through text or a box.
- [ ] **3a.3 Zoom when it is talked about.** Begin and end with the sentence, leave when the page scrolls or changes, none for navigation clicks.
  *Done when* in or out agrees with the AI edit at least 85% of the time (live today: 68%).
- [ ] **3a.4 Pauses and mistakes.** Keep a silence in which the screen moves by itself, drop cut words from the captions, and find sentences
  started again in other words. *Done when* the Artemis animation stays and no caption shows a word that was cut.
- [ ] **3a.5 The small camera keeps out of the way:** no corner by chance, none that covers text. *Done when* preview and export always agree.

## 3b. Talk and show (Diego, 2026-12-24)

Diego wants to make fewer fully animated videos and more where he talks to the camera and shows things,
in the manner of Theo (t3.gg), with an animation here and there. Zoomies is made for that first, but
**nothing in it may only fit his channel**: his look is a saved style like anyone else's.
Do 2.3 (captions with real speech) before 3b.2.

- [ ] **3b.1 Face and screen.** Three pictures: face alone, face beside the screen, screen with the small
  bubble (the only one so far). A key changes between them while recording; the timeline can change
  it later. If nobody chooses: the face while the screen stands still, the screen once something happens.
  *Done when* a 5-minute recording changes at sensible moments by itself, and calmly.
  **Built in 0.11.0** (2026-12-24), tried with made-up recordings only. Open until Diego has seen a real five
  minutes: do the changes come at the right moments, and is the camera sharp and smooth at 1080p?
- [ ] **3b.1b The same while live** (Diego: "while filming (and live streaming) I can control and click and zoom").
  **Built in 0.12.0** (2026-12-24): the camera and the three views in the window for OBS, and Record while live, so that
  everything chosen live can be edited afterwards. *Done when* Diego has done one stream with it, in OBS, and edited it.
- [x] **3b.2 Mistakes cut out by themselves.** A sentence that is started, dropped and said again: only the
  last take stays. At first only obvious repeats. Every cut shows in the timeline and comes back with
  one click, like silences. A pure function, words in, cuts out, on this computer. "Um" comes later.
  *Done when* on 10 recordings with real speech at least 8 of 10 repeats are cut, nothing that was
  repeated on purpose is, and no word is clipped.
  **Done in 0.14.0** (2026-12-25): 10 of 10 repeats cut, none by mistake, none clipped, with read sentences by ten real voices put together by
  a script. One false alarm in 20,138 words of read books. Needs captions first. Still worth hearing from Diego: his own way of starting over.
- [ ] **3b.2b A key after a mistake** (2026-12-25). **Built in 0.16.0:** Ctrl+Alt+M or the arrow in the bar cuts the attempt before it, back to the last
  pause; Claude is told and can correct where it begins. *Done when* 8 of 10 real mistakes are cut at the right word without help.
- [ ] **3b.3 An hour in one go,** with webcam and sound: 2.2, but longer.
  *Done when* 60 minutes keep picture, face and voice together and can be reviewed without waiting.
- [ ] **3b.4 List of topics.** Links and notes to talk about, beside the recording and never in it. A key goes
  to the next one; each becomes a chapter. The list is a plain text file, so an AI program can write it.
  **Chapters built in 0.14.0:** made in the editor (key C) or by an AI program, saved in the video, ready to paste.
  **List and key built in 0.15.0:** Ctrl+Alt+N and Ctrl+Alt+B, `topics.txt`, the tool `topics` for AI programs. To be tried on Windows (3d).
- [ ] **3b.4b Planned videos** (Diego, 2026-12-27: "allow agents to create the video ideas … a sort of video management thing inside zoomies").
  **Built:** a list on the start screen (idea, planned, filmed, published), the tools `video_plans` and `plan_videos` for AI programs, "Film next"
  lends its topics to the recorder, and the recording is linked to its plan. Since 2026-12-27 a plan opens as a page, writing on the left and
  what is seen while filming on the right, no longer as a popup. *Done when* Diego has filmed one video that an AI program planned.
- [x] **3b.5 Something on top.** Put a video, animation or picture at a moment; the voice goes on under it.
  *Done when* an animation made in code sits on the right word, in preview and export alike.
  **Done in 0.14.0** (2026-12-25), tried here with a picture, a video and two see-through animations. Their own sound is not used.
- [x] **3b.6 Saved styles:** background, layout, captions, camera. Choose one, or make it the usual one. (0.14.0, 2026-12-25)

## 3b2. Private things, waiting, and shorts (Diego, 2026-12-28: "the blur and 2 and 3")

- [x] **Built in 0.23.0** (2026-12-29), checked in the real app on Linux with `npm run check:hide`.
- [ ] **Tried on a real recording. Diego** (TRY-ON-WINDOWS.md, 3f). *Done when* a real secret is hidden, a real wait is found, and one short made by Claude is worth publishing.

## 3b3. More to record and to edit (Diego, 2026-12-29: "support for more diverse recording")

- [ ] **Built in 0.25.0:** a part of a screen, only the camera, and importing a video; texts, arrows, frames and spotlights,
  the loudness of a part, cutting a caption line, replacing a word, Duplicate, saving a picture. *Done when* each kind has been recorded once on
  Windows (TRY-ON-WINDOWS.md, 0000).
- [ ] **Not built, to choose from:** background music under the whole video, joining two recordings, a phone or a second camera recorded at the same time.

## 3c. Works with other tools (Diego, 2026-12-24)

Zoomies records and makes the first good version. Whoever wants more goes on in their own tools, with
code, an AI program or an ordinary editor. It gets no comments of its own (**since 2026-12-25 it does**, see 3c.1f). **Changed by Diego on 2026-12-25:** "very agentic for editing but
controllable live". So the editor has a place to ask for changes, done by the user's own Claude Code: no account, key or model of Zoomies' own.

- [ ] **3c.1 An open folder.** "Hand over" writes clean video, face and sound separately, with words, clicks,
  chapters, zooms and cuts in plain, documented files. No account, nothing is sent anywhere.
  *Done when* a short page explains it, and Claude Code, given only the folder, makes a correct change
  that Zoomies then shows and can undo.
  **First part built in 0.12.0:** "Edit with AI" puts a guide and an overview (words, cuts, zooms, views) into the recording's
  folder; changes to `project.json` appear in the open editor and can be undone. Open: the separate clean files.
- [ ] **3c.1b Tools for AI programs** (Diego, 2026-12-25: a friend said the AI part is not good enough, and was right). **Built in
  0.13.0**: read, look at the finished picture, edit with every mistake explained, undo, captions, export; as a command and
  over MCP, connected in Settings. **More in 0.14.0:** it is warned about bad cuts, sees movement as a strip of pictures, knows what is
  selected, can stop a job, and is judged by 15 fixed wishes (`npm run score:ai`; so far only done by the Claude that wrote them, so no
  fair result yet). *Done when* Diego has changed one real video with it and Claude Code.
  **More in 0.25.0** (Diego, 2026-12-29: "support more mcp tools and better editing agency all around"): texts, marks and the loudness of a part through `edit`;
  search in all recordings, hear how it is said (`listen`), try an edit before it is made, import, a second version, saved styles, save a picture.
- [ ] **3c.1d Ask in the editor** (Diego, 2026-12-25). **Built in 0.16.0:** type a wish or take a ready one, watch it happen, one press undoes it; a first
  cut by itself after each recording, off at first; wishes for every video. *Done when* Diego has made one real video in which
  the first cut and at most three more wishes were enough.
- [ ] **3c.1e Film loosely, the agent finishes it** (Diego, 2026-12-25: "we perform the video, film retakes, do mistakes … then give it to an agent
  and it has the necessary context"). **This is the main thing now;** live and OBS stay as they are. **Built in 0.18.0:** `check_video` (takes said twice however far
  apart, mistakes still in, sounds that are no words, cut words, clicks nobody sees, a camera in the way, the text as heard), the camera for a while
  (corner, size, away, closer), wishes "Fix my mistakes" and "Direct the camera". *Done when* three real recordings with retakes and mistakes
  come out right with the first cut and at most three more wishes each.
  Next, in this order: what goes wrong in the first real one; Claude hears *how* something is said, to choose between takes (loudness, speed, hesitation per
  sentence); cuts that fall between two breaths.
- [ ] **3c.1f Rounds** (Diego, 2026-12-25: "standardize the first request and the first cut and then we can … perform comments on the edited part … then we
  give it back and it runs another loop of improvement", hand edits count too, and "a sort of memory"). **Built in 0.19.0:** one fixed first cut and one fixed
  next round (`ai/standard.ts`), comments on the timeline, Claude told what was changed by hand, preferences it can note itself.
  **Since 2026-12-26** each answer lists what it changed, with the words that were cut, and leads there with a click. *Done when* one real video
  is ready after the first cut and at most two rounds, and the second video needs fewer comments than the first.
- [ ] **3c.1c May an AI program record? Diego decides.** "Record a demo of this app" would film the screen because a program
  asked, so it needs at least a question on the screen every time.
- [ ] **3c.2 For ordinary editors:** the cuts as a timeline DaVinci Resolve or Premiere can open (with 2.5).
- [ ] **3c.3 For videos made in code:** a small file that draws the recording at any second, so it can be a scene
  in a web page. First test: a copy of an SGDev scene; the real video folders stay untouched.
- [ ] **3c.4 Actions land on words.** For a voice recorded separately: waits get shorter or longer so that a click
  comes with the chosen word.

## 4. Light and fast

- [ ] **4.1 Live under 450 MB.** Improved from 732-775 MB / 8 processes to 695 MB avg (745 MB peak) / 6 processes at 60 fps and 3.6% CPU (2026-12-25). Going under 450 MB means moving `Zoomies Live` out of Chromium into a small native Win32 D3D11 + WGC helper — see `NATIVE-HELPER.md` (Phase 2). *Done when* it is under 450 MB without torn pictures, or shown not to be worth it. *2027-01-02:* 333 MB, 338 MB at most, with `zoomies-native.exe` (PROGRESS.md); open: a real webcam in it, and the program in the release.
- [ ] **4.2 Export with webcam twice as fast.** It took 95 s where the same video without
  one took 35 s. *Done when* it takes under 50 s, with the same picture.
  A fifth faster in 0.12.2; single-pass WebGL2 compositor + zero-copy `VideoFrame` export built on 2026-12-25 took `check:speed` 1080p60 webcam export from 17.4 s (1.00x) to 9.4 s (1.86x realtime). Needs a real 2:23 test clip to confirm under 50 s and tick off.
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
- [x] **5.2b Hand it out** (2026-12-29, Diego: "make the repo public with an insane license"): the repository itself is public,
  under `LICENSE.md`, which allows reading and running the official app and nothing else.
  Diego wants it private again at some point. **Before that**, the installers need a public place of their own
  and a release that looks there (`RELEASES` in `src/main/updater.ts`), or every installed copy stops finding updates.
- [ ] **5.2c Updates by itself:** since 0.23.1 a released copy looks at the public releases. A copy built on a computer still
  looks in its own `dist` first. *Done when* an installed 0.23.1 has updated itself to the next version on Windows.
- [ ] **5.3 Signing. Diego**, costs money. Without it Windows warns about an unknown publisher.
- [ ] **5.4 First five minutes:** what a new user sees before the first recording.
  *Done when* someone who has never seen it gets a finished video without help.
- [ ] **5.5 A page, a licence check and a 30-second video**, made with Zoomies. Publishing: **Diego**.

## Later, if wanted

Keyboard shortcuts shown on screen (only ones the user picks: never record what is typed),
chapters from pauses, several recordings in one video, templates.

## Not doing

Accounts, cloud, tracking, a full video editor, streaming without OBS, Mac or Linux.

## Numbers that must not get worse

Diego's PC (i7-1355U, Iris Xe). `npm run check:load` for the first group, `npm run check:speed` for waiting times; runs differ by
about 30 MB. Peak reserved memory; Task Manager shows about a third less.

| | Baseline (0.3.2) | Redesign (0.8.1) | Goal |
|---|---|---|---|
| Home screen | 109 MB | not measured | under 130 MB |
| Recording | 350 MB | not measured | under 400 MB |
| Live for OBS, moving screen | 596 MB | has none | under 450 MB |
| Review, 10-minute recording | about 490 MB | not measured | under 500 MB |
| Export, 30 s of 1080p | 762 MB, 12-18 s | not measured | under 800 MB |
| Export, 2:23 of 1080p at 60 fps | not measured | 35 s, with webcam 95 s | 35 s, 50 s |
| Picture against mouse, recorded | under 51 ms | under 48 ms | under 50 ms |
| Live delay | 1 s, off by under 60 ms | has none | same |
