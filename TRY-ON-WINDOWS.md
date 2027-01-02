# Try on Windows

Diego made the first real recordings on this laptop (Windows 11, Intel Iris Xe) on
2026-12-23; nobody has gone through the points below with them yet. What was
tried with made-up recordings is under "Already tried" at the end. This list is what to check, most important first.

Download 0.26.0 from the releases page of the repository on GitHub (public since 2026-12-29).
Install it with `Zoomies-Setup-0.26.0.exe`, or unpack `Zoomies-0.26.0-win.zip` and
start `Zoomies.exe`. Windows may warn about an unknown publisher, because the
app is not signed: "More info", "Run anyway".

## 000000. Speed, RAM, and native Windows helper (`speed-and-native`, 10 minutes)

Build the native helper once on Windows before measuring:

```powershell
npm run build:native
npm run check:speed
npm run check:load
npm run check:stream
```

1. **Phase 1 (thumbnails & start preview):** open the source picker and watch Task Manager.
   *Expected:* no `video_capture` utility process, no start-screen `ffmpeg.exe`, source picker with pictures under 80 ms, start screen under ~350 MB RAM, and colors on the preview match the real screen.
2. **Phase 2 (native `Zoomies Live` window):** press **Go live** (with and without webcam), aim with **Ctrl+Alt**, switch views with **Ctrl+Alt+Left / Right**, and capture `"Zoomies Live"` in OBS.
   *Expected:* peak Live RAM under 450 MB, smooth 60 fps with 1 s delay, crisp zooms/motion blur/rounded corners/cursor/webcam, and clean fallback when started with `ZOOMIES_NATIVE_LIVE=0` or `ZOOMIES_NATIVE_HELPER=0`.

## 00000. Voiceover section and takes (new in 0.26.0, 5 minutes)

1. Open **Voiceover** in the left menu and press **Record voice**. Pick your microphone, speak a few seconds, stop, listen to the review player and save.
   *Expected:* it appears under **Plans** as *Voice recorded*, and you can listen to or retake it from there or from the plan's page.
2. In **Voiceover**, press **Import a video** on a finished Short (or pick an existing recording under **Videos**).
   *Expected:* it opens in the editor under **Sound** with the voiceover dialog ready at the playhead; while recording, the video plays muted and stops with the video.
3. Save the take, adjust the **Voiceover** volume slider, play the preview, then export.
   *Expected:* the voiceover lines up with the edited video in both preview and exported MP4, and stays intact when duplicating the recording.

## 0000. New things to record and edit (new in 0.25.0, 10 minutes)

None of the recording below has run on Windows.

1. **A part of a screen:** on the Record page choose a screen, press **Only a part**, draw a box and record ten seconds with a few clicks inside it.
   *Expected:* the video shows exactly that part, sharp, and the pointer and the zooms are where you clicked. Try it once more on a second
   screen, and on one with a scale other than 100%.
2. **Only the camera:** choose **Only my camera** and record ten seconds while you talk.
   *Expected:* you fill the video, lips and voice fit together, and the recorder bar has no zoom or view buttons.
3. **Import:** Recorded, **Import a video**, take one from your phone. *Expected:* it opens in the editor the right way up, with sound, and your file is unchanged.
4. **Text and marks:** press **T** and write something, then add an arrow and a spotlight in a place where the video zooms in.
   *Expected:* the marks stay on their place while it zooms, and the exported video looks like the editor.
5. **Loudness:** mark a part of the timeline and make it silent. *Expected:* it is silent in the exported video too, and the rest is as loud as before.
6. Export, **Only save a picture of …**. *Expected:* a picture of the moment at the playhead.
7. Say to Claude Code: "Search my recordings for … and put a title on that part." *Expected:* it finds the place and the title appears in the open editor.

## 000. Film loosely, let Claude finish it (new in 0.18.0, 10 minutes) — start here

1. Camera and microphone on. Record three to five minutes the way you like: talk to the camera, show something, say a sentence
   three times, cough, press **Ctrl+Alt+M** after a slip, zoom by hand once.
2. Stop. *Expected:* the editor opens with **Ask** at the right. A grey arrow in the timeline = that mistake is cut, a red one = it is still in.
3. Press **Make a first cut** and watch. *Expected:* the best take of everything stays; your face where you tell something, the screen where you
   show something; the small camera hides nothing. The zoom you made by hand is only a hint: Claude may keep, change or remove it.
4. Play it. Where something is wrong press **M**, type what, and press Enter. Do that for everything you notice. If a zoom or cut is
   quicker to repair by hand, do that instead.
5. Press **Next round**. *Expected (new in 0.19.0):* every comment gets an answer, what you changed by hand is still as you left it, and one press
   undoes the round. An answer that is not good enough: the round arrow next to it opens the comment again.
6. Write one comment that begins with "I prefer". *Expected:* after the round it stands under **What you like, in every video**. Remove it there if it is wrong.
   **Tell me how many rounds it took,** and which comment Claude did not understand.
7. Captions, **You speak**: choose English if your captions ever came out in another language, then **Listen again**.
8. Camera: click a part in the lane under the zooms. Corner, closeness and the small camera can be changed for that part only.

## 00. Record, slip, ask (new in 0.16.0, 5 minutes)

1. Record a minute with your voice. Say one sentence wrong on purpose, press **Ctrl+Alt+M**, and say it again.
   *Expected:* the arrow in the recorder bar turns into a green tick for a moment, and the zoom, view and topic keys work as before.
2. Stop. *Expected:* the bad attempt is cut out, and a small round arrow in the sound shows where you pressed the key.
   Tell me if the cut begins too early or too late.
3. Press **Edit with AI**, then **Make a first cut**, and watch. Then type something like "a bit less zoom".
   *Expected:* it says what it is doing, the video changes by itself, and **Undo all of it** takes back the last wish.
   It uses your Claude Code and its limits. Tell me what it got wrong.
4. If you like it: switch on **First cut by itself** at the bottom of the same panel.

## 0. Streaming with OBS (5 minutes)

1. Choose what to show at the left of the bar, press **Go live**, and follow the
   three steps on the screen in OBS.
   *Expected:* OBS shows only the picture with its background, no title bar or border.
2. In OBS press **Start Recording** (not streaming), talk, click a few things, stop, play it.
   *Expected:* the zoom is there when you click; your voice fits the picture with the
   1000 ms Sync Offset; nothing flickers or tears.
3. With one screen only: showing the entire screen puts the picture inside the picture
   wherever the Zoomies Live window can be seen. Choose a window instead, or cover it.
4. While live, hold **Ctrl+Alt** (the Alt key at the left) over what you show: **wheel** = closer or
   wider, **drag** = show this area, **click** = zoom in here or back.
   *Expected:* an orange edge and a hint appear for you, not in OBS. Afterwards clicks zoom by themselves again.

5. **Your face live (new in 0.12.0):** switch the camera on before you press **Go live**. In OBS remove your own camera
   source, or you are in the picture twice. **Ctrl+Alt+Left / Right** or the three buttons change between face, both and screen.
   *Expected:* it changes calmly about a second later, and your lips fit your voice.
   If Zoomies says the camera could not be opened, OBS is probably still using it.
6. **Record what you stream:** press **Record** on the "Ready for OBS" page. Zoom, change the view, press Stop.
   *Expected:* the stream goes on, and the editor opens with the same zooms and views, ready to be changed.

## 0c. Let Claude edit (5 minutes)

1. Settings, AI programs, **Connect Claude Code**. Then start Claude Code again.
2. Open a recording with your voice and tell Claude Code, for example: "In my open Zoomies recording, cut the part where
   I start over, zoom less, and show me the result". Without connecting, **Edit with AI**, **Copy for another AI program** and pasting does the same.
   *Expected:* the changes appear in the open editor by themselves, with **Undo**, and a line that says who did what.
   Tell me what Claude got wrong or could not do.

## 0b. Face and screen (10 minutes)

1. Switch the camera on, choose the screen and record five minutes the way you want to make videos: talk to the
   camera, then show something, then talk again. Do not press anything special.
   *Expected:* the video opens with your face, goes to the screen shortly before you do something there, and comes
   back when nothing has happened for a while. Tell me if it changes too often, too seldom, too early or too late.
2. Record another minute and change it yourself: **Ctrl+Alt+Left** = more of your face, **Ctrl+Alt+Right** = more of
   the screen, or the three buttons in the recorder bar. The lit button pressed again: Zoomies decides.
3. In the editor, the lane under the zooms shows who fills the picture. Click a part to change it, or press **1**
   (face), **2** (both), **3** (screen) at the playhead.
4. Look at your face in full size: sharp, moving smoothly, and your lips fit your voice?
   The camera is now recorded at 1080p instead of 720p. If your face **stands still** anywhere, tell me.

## 1. The first recording (5 minutes)

1. The start screen shows a picture of what will be recorded. Choose the screen
   at the left of the bar below it, leave the microphone on and press **Record**.
   *Expected:* Zoomies gets out of the way, 3-2-1 appears (Escape gives up), and
   then a small recorder bar with the time.
2. Click a few things, type somewhere, talk, stay silent for a few seconds. Try
   pause and continue in the recorder bar. Then press Ctrl+Shift+X.
   *Expected:* the editor opens after a few seconds: the video zooms in where you
   clicked, pauses are cut out, the pointer is big and smooth.
3. Look for these mistakes, which are the likely ones:
   - **two pointers** (a small one and the big one): the capture did not leave
     the real pointer out
   - the zoom goes to the **wrong place**: screen scaling is converted wrongly
     (this laptop uses 125 %)
   - zooms, clicks or voice come **too early or too late** (0.5.0 and 0.5.1 did this;
     use a new recording, old ones cannot be repaired), especially after a
     pause
   - Zoomies, its countdown or its recorder bar is visible in the recording
   - a yellow frame around the screen while recording is normal on Windows 10
   - the picture **freezes or jumps** where the screen did move: since 0.5.0
     pictures of an unchanged screen are left out
4. Press **Export**, choose a size, and drag the finished file somewhere or show
   it in its folder.
   *Expected:* the video in `Videos\Zoomies` looks like the preview.

If recording does not start, the message says why; please copy it.

## 1b. Screenshots of Zoomies (new in 0.23.2, 2 minutes)

1. Take a screenshot with **Win+Shift+S** on Record, Planned, Recorded and in the editor. *Expected:* Zoomies is in each of them.
2. On Record, choose the entire screen. *Expected:* the preview is a still picture without Zoomies in it, and is taken again when you come back from another program.
3. Record the entire screen for a few seconds, once with the countdown and once with it off. *Expected:* Zoomies and its recorder bar are nowhere in the video.

## 1c. Camera in the dual-screen live view (new in 0.23.3, 2 minutes)

1. With two monitors and the webcam on, press **Record**. *Expected:* your camera shows up in the live view on the second screen once capture starts, without disrupting the recording.
2. Switch between **Only your face**, **Face beside the screen**, and **The screen** using the buttons in the live view header (or **Ctrl+Alt+Left / Right**). *Expected:* the live view switches layouts immediately and the finished video reflects the views you chose.
3. Click **Start over** or **Stop**. *Expected:* the camera preview releases cleanly and comes back on the next take (or turns off on stop).

## 1d. Edit videos with Antigravity (new in 0.23.4, 2 minutes)

1. Install Antigravity CLI (`agy`) from antigravity.google and sign in with `agy login`.
2. Open a recording in Zoomies and press **Edit with AI**. If both Claude Code and Antigravity are installed, pick **Antigravity** (in the panel or under Settings → AI programs).
3. Ask for a change (or press **Make a first cut**). *Expected:* it shows what it is doing, updates the video live, continues the same conversation on follow-ups, and **Undo all of it** takes back the wish.
4. Under Settings → AI programs, press **Connect** next to **Antigravity** to register Zoomies' MCP tools for Antigravity CLI, App, and IDE.

## 1e. The clearer interface (new in 0.24.0, 3 minutes)

1. Open Record. *Expected:* every input says On or Off, nothing scrolls, and the title bar's window buttons cover nothing.
2. Open a recording. *Expected:* every panel on the right and every row of the timeline has its name.
3. Press **Cut** (or X), pull an end of the marked part, press X again. *Expected:* the part is gone from the video, and a double-click on it brings it back.
4. Press **Export**, then **Change** next to "Saves to". *Expected:* the folder is asked for, and the export lands there.

## 2. Directing the zoom while you record (0.8.0)

On the filmed screen, also with only one screen:

1. Press **Record** and hold **Ctrl+Alt** (the Alt key at the left). *Expected:* an orange edge and
   a short hint appear. They are not in the video.
2. Still holding: **turn the wheel** = closer or wider, **drag** = show exactly this area,
   **click** = zoom in here, click again = back. Let go of the keys and work on.
   *Expected:* the program below gets none of this.
3. Keys alone: **Ctrl+Alt+Z** in and out, **Ctrl+Alt+Up / Down** closer and wider,
   **Ctrl+Alt+X** stay here or follow the mouse again.
   *Expected (new):* **Ctrl+Alt+Z**, and the magnifying glass in the recorder bar, also lead out of a zoom that Zoomies made by itself.
   Live, no automatic zoom begins in the 10 seconds after that.

On the other screen, in the live view:

4. Turn the wheel over the picture, drag it, use Whole / 1.5× / 2× / 3×, **Follow the mouse** and **Speed**.
5. Stop. *Expected:* the video shows what you directed; every zoom is in the timeline and can be changed.

From your first zoom by hand the automatic ones stop. **Automatic zooms** in the live view brings them back.

## 3. How the zooms look (0.7.0)

1. Open a recording you already have, choose **Zoom** at the right, press play.
   *Expected:* the picture blurs a little while the camera moves, and text is crisp once it stands.
2. Try **Calm / Normal / Quick / Instant** and the slider **Motion blur**. The one you like:
   **Use for new recordings**.
3. Click a zoom in the timeline, choose **Magnifying glass**. *Expected:* a round glass over
   the spot, everything else stays where it is.

## 3b. Zooms that show the whole window (3 minutes)

Never tried on Windows: the calls that ask where a window is were written on Linux.

1. Record the whole screen. Open a small dialog (for example Notepad, Ctrl+F or File > Print), click a corner of it, wait, stop.
2. The zoom should show all of the dialog, and stand still while you work in it.
3. `events.json` in the folder of the recording has lines with `"type": "window"`. They hold places and sizes only.
   If a title of a window is in there, or there are no such lines at all, tell Claude.
4. Record one with two screens or with 125 % scaling: do the places still fit?

## 3c. New in 0.14.0 (5 minutes)

Tried in the real app on Linux with made-up recordings, not on Windows.

1. **Said twice:** record two minutes with your voice, break off a sentence twice and say it again. In the editor: Captions, **Make captions**.
   *Expected:* the broken-off attempts are cut out, nothing else. The switch "Cut out repeated sentences" brings them back.
2. **On top** (right side): add a picture, a video, and if you have one a see-through animation (PNG, WebM or MOV). Drag it in the video,
   pull its ends in the timeline, export. *Expected:* the export looks like the preview, and your voice goes on.
3. **Chapters:** press **C** at three places, type titles, export, **Copy chapters**. *Expected:* VLC shows them in its time bar.
4. **Look**, at the bottom: **Save this look**, then **Make usual**. *Expected:* the next recording opens with it.

## 3d. New in 0.15.0 (5 minutes)

1. **Topics:** press **Topics** in the bar of the start screen and write three, one with a note and a link under it. Record, and press
   **Ctrl+Alt+N** twice while you talk, **Ctrl+Alt+B** once. *Expected:* the topic stands above the recorder bar and the bar stays where it is;
   a click on the link opens it; neither the topic nor the bar is in the video; the editor shows one chapter for each topic.
2. **Live zooms on whole windows:** go live, open a small dialog and click its corner. *Expected:* OBS shows all of the dialog and stands still
   while you work in it, like the finished video in 3b.
3. Do Ctrl+Alt+N and Ctrl+Alt+B do anything else in a program you use? Zoomies takes them only while recording with topics.

## 3e. New in 0.17.0: your voice (5 minutes)

Measured with other people's voices on Linux. Whether yours sounds good only you can hear.

1. Record a minute and type while you talk, then lean back and go on. Open **Sound** at the right, play, and switch **Remove noise** and
   **Even loudness** off and on. *Expected:* it goes on playing; with both on the typing is much quieter and leaning back is hardly heard.
   Tell me if your voice sounds dull, or a laugh gets lost.
2. Export it and play it next to a YouTube video. *Expected:* about as loud. Exports before 0.17.0 had the voice quieter than the preview.
3. **Make captions** on something you said fast. *Expected:* each word lights up when you say it. Old captions need **Listen again**.
   If you speak English with an accent and the captions come out in another language, tell me which.

## 3f. New in 0.23.0: hide, speed up, shorts (10 minutes)

Needs 0.23.0 or later.

- Film a page with a made-up key on it, and wait for something for half a minute (an install, a build). Then talk on.
- In the editor press **H** and draw a box over the key. *Expected:* it cannot be read, also while the video zooms in there, and not in the exported file.
- Sound, "Speed up waiting". *Expected:* only the waiting goes by faster, the preview stays smooth, and your voice is on time after it.
- Mark a good part in the timeline, "Make a short", "Open it". *Expected:* a vertical video of that part; the long one is unchanged.
- "Edit with AI", "Make shorts". *Expected:* one to three shorts under Recorded that make sense by themselves.

## 4. Other things to record

- One window instead of the screen; move and resize it while recording.
  Close it while recording: the recording should end by itself and be usable.
- A second monitor, best with a different scaling than the first.
- Computer sound (play a video) together with the microphone.
- Camera: a small picture in the corner that gets out of the way of zooms.
  Lips and voice should match.
- A game or a video in full screen, at 60 frames per second.
- Start again and delete, both in the recorder bar.

## 5. Editing and export

- **Captions with real speech**: the first time it downloads a speech model
  (190 MB) after you press the button; later it works offline. *Only tested with
  a stand-in for the speech program.* If it says that the "Visual C++
  Redistributable" is needed, install it from the link shown.
- Your own picture as background.
- Export with "For another editing program" on and open it in DaVinci Resolve or your own editing program: sound and
  picture stay together to the end. Upload one made without it to YouTube; that kind has a variable frame rate.
- Dragging the finished file from the export window into a folder or browser.

## 6. When things go wrong

- End Zoomies in the Task Manager while recording, start it again.
  *Expected:* the recording is offered for recovery, and works.
- Check in the Task Manager that no `ffmpeg.exe` keeps running after that.
- Unplug the microphone and record: there should be a clear message.

## Already tried on Windows

On 2026-12-23, with made-up recordings and a fake microphone and camera:

- All tests, and the Windows package starting (details in PROGRESS.md).
- Start screen, settings, editor: playing, moving, resizing, adding, deleting
  zooms, cutting, undo, all panels, vertical, captions from a scripted transcript.
- Export wide and vertical with sound, webcam and subtitles; cancelling leaves
  nothing behind.
- How the countdown and the recorder bar look, but not over a real recording.
- The calls that find screens and windows (125 % scaling), and that the mouse
  module loads. It was not started. `whisper-cli.exe` starts and prints its help.
