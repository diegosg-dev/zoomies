<img src="assets/icon.svg" width="64" height="64" alt="">

# Zoomies

Created in [T3 Code](https://t3.codes).

A screen recorder for Windows that finishes the video for you: it zooms in where
you click, enlarges and smooths the pointer, cuts silences, changes between your face and the screen, puts your webcam and
captions on top, and exports wide or vertical MP4s. Everything stays on your
computer, unless you ask an AI program to edit.

Press record, use the computer, press stop. The result opens finished; if you
want to change something, there is a timeline with every zoom and cut on it.

**Also:** once there are captions, a sentence you began and said again is cut out, and only the last attempt stays. Put
pictures, videos or see-through animations on top of the video while your voice goes on. Mark chapters: they are saved in
the video and ready to paste for YouTube. Save a look you like and use it for the next video, or for all new ones.

**Your voice:** fans, typing and hum are taken out where there are any, and your voice comes out as loud as in other videos, evenly all
the way through. What you recorded stays as it is; both can be switched off under Sound.

**Four places, one menu:** Record, Planned, Recorded and Voiceover are each a click away on the left, and nothing is further down the page.

**Voiceover:** open **Voiceover** in the left menu to record just your voice, follow a planned video's notes while recording, or speak over an existing recording or imported Short (the picture plays muted while you talk). Standalone takes are saved under **Plans** and can be pulled into any video later. In the editor's **Sound** panel, move the playhead where you want to speak, record or choose a planned take, preview it, adjust its volume separately from the original sound, and export it mixed on top of the edited timeline. Each video or plan holds one replaceable take of up to five minutes.

**Planned videos:** keep your video ideas under Planned, each with what it is about, what to say and how far it is. Any AI program
connected in Settings can suggest some and work them out ("suggest five videos and plan them in Zoomies"), and remove those you no longer want.
Each opens on a page of its own: you write on the left, and on the right you see it as you will while filming, with links and
snippets that work. Press "Film this", and the recorder shows its topics; afterwards the recording carries its title and belongs to it.

**Record what you need:** a whole screen, one window, only a part of a screen, or only your camera. Under Recorded, "Import a video" brings in one
made somewhere else, such as on your phone; Zoomies edits a copy.

**Topics:** write down what you want to talk about, with notes and links. While you record, the current topic stands above the
recorder bar, which is never in the video; Ctrl+Alt+N goes to the next one and Ctrl+Alt+B back. Each becomes a chapter.

**Streaming:** "Go live" opens a clean window called Zoomies Live, with the same zooms and
look and your camera, 1 second behind. OBS shows it as a Window Capture and does the streaming. Press Record as well,
and the stream can be edited afterwards. 
Hold Ctrl+Alt and use the mouse (wheel, drag, click) to direct the zoom yourself, live or recording.

**Screenshots of Zoomies** work like those of any other program. Only while you record or are live, Zoomies hides from everything that captures
the screen, so that it is never in your video.

**Went wrong? Press Ctrl+Alt+M** while recording, or the arrow in the recorder bar, and say it again. The bad attempt is cut out, back
to the pause before it. The timeline shows where you pressed it, and a double-click on the cut brings it back.

**Cut something out:** drag over the sound in the timeline, or press X at the playhead and pull the ends, then "Cut out". A cut stays visible,
and a double-click brings it back. Pauses and repeated sentences are under Cuts too. The question mark in the editor lists all keys.

**Hide what is private:** press H and draw a box over an address, a key or a name. It cannot be read in the video any more, also when it
zooms in, in the whole video or only in a part you marked. The box stays where it is: when the page scrolls, hide the new place too. What
you say is not hidden, and the recording on your computer still has everything.

**Text, arrows and frames:** press T to write on the video, or point at something with an arrow, a frame or a spotlight. A mark stays on its place
when the video zooms in. One part of the sound can be made louder, quieter or silent. In the captions you can cut a line out of the video and replace a word everywhere.

**Try things out:** "Duplicate" gives you the same recording with the same edits once more. The export window can also save a single picture, for a thumbnail.

**Speed up waiting:** under Cuts, one press finds where you only waited for something, and lets it go by 2 to 16 times faster without
sound. Or mark any part of the timeline and press "Speed up".

**Shorts:** mark a part and press "Make a short", or ask Claude to "Make shorts" and it picks the best parts. Each becomes a vertical
recording of its own, with your captions; the long video stays as it is.

**Edit with AI:** press the button in the editor and say what should change, or take a ready-made wish such as "Make a first cut".
Claude reads what was said and clicked, looks at the finished picture, changes the video while you watch, and says what it did.
One press undoes all of it, and you can go on with "a bit less". It can also begin by itself after every recording (off at first).
Then watch it: press **M** where something is wrong and write down what. **Next round** hands all comments back at once; Claude also sees
what you changed by hand and leaves it like that, and answers every comment. Tell it "I prefer ..." and it notes that for all your
videos, in a list you can change. This uses the Claude Code on your computer and its limits: what you said, where you clicked and pictures of
that video go to Claude, and nothing is sent unless you ask or switch that on.

You can also edit from a conversation in Claude Code: Settings, AI programs, "Connect". "Copy setup" is the same for any
program that speaks MCP. They can do nearly everything the editor can, and also search what you said in all your recordings, try an edit and look at it
before it is made, import a video, make a second version, use your saved styles and save a picture. AI programs cannot start a recording or delete one, only planned videos.

## Install it

Windows 11, or Windows 10 version 2004 and later. Open `Zoomies-Setup-0.26.0.exe`: it
installs without questions or administrator rights and starts Zoomies. Windows may
warn about an unknown publisher, because the app is not signed yet: "More info", then
"Run anyway". To remove it, use Settings, Apps; your recordings stay.

`Zoomies-0.26.0-win.zip` is the same app without installing.

It looks for new versions at the start and installs them when you close it; the button is under Settings, Updates and about.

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
  `npm run check:agent` uses Zoomies the way an AI program does. `npm run check:ask` tries "Edit with AI" with the real Claude Code
  and made-up answers, so it costs nothing. `npm run check:picture` compiles the shaders in a browser and compares them with the canvas. `npm run check:hide` draws a box with the mouse, speeds up a wait, makes a short and looks into the exported file. `npm run check:export` measures whether sound and picture
  stay together in a video made for another editing program. `npm run check:speech` measures the cutting of repeated
  sentences with real voices, `npm run score:ai` how well an AI program fulfils 15 fixed wishes; both say at the top how.
- `npm run icon` redraws `assets/icon.png` and `icon.ico` from `assets/icon.svg`.
- [ROADMAP.md](ROADMAP.md): what comes next. [TRY-ON-WINDOWS.md](TRY-ON-WINDOWS.md): what has been tried on a real Windows
  computer and what has not. [PLAN.md](PLAN.md), [PROGRESS.md](PROGRESS.md):
  plan and log. [LICENSES.md](LICENSES.md): everything it is built from.

## License

Look, but don't touch: this is not open source. You may read the code and run the official app, and your videos are
yours. Everything else needs written permission: [LICENSE.md](LICENSE.md).
