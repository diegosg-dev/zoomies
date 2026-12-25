/**
 * The two requests every video goes through, the same each time: a first cut, and then rounds of
 * improvement with the user's comments and hand edits. The editor sends them at the press of a
 * button, and other AI programs get them as prompts (mcp.ts) or from the command (commandLine.ts).
 * What one user likes is not in here: that is in their preferences.
 */
export interface Standard {
  id: 'first_cut' | 'next_round'
  name: string
  hint: string
  wish: string
}

export const FIRST_CUT: Standard = {
  id: 'first_cut', name: 'Make a first cut', hint: 'Best takes, mistakes out, zooms, camera, chapters and a title',
  wish: `Make a good first cut of this recording, one I could upload. Do it in this order:
1. Read it with get_recording. preferences is what I like in every video: keep to all of it, it counts more than the steps below.
2. If there are no captions yet, make them, so that you know what is said. Leave them switched off in the video if I had none.
3. Use check_video. I film loosely: I say things several times, make mistakes and talk about the recording. Keep one good take of everything, usually the last, and cut out false starts, coughs and talk that is not for the viewers. Check what the mistake key cut. When you are not sure whether something was meant, leave it in.
4. If there is a camera: my face where I tell something, the screen where I show something, and the small camera never over what I talk about. Get a little closer where I make my main point.
5. Zoom where a viewer on a phone could not read what I talk about, and take away zooms that show nothing. Few, long and calm. The zooms and views I chose while filming are hints: change them where something else works better.
6. If the video is longer than three minutes, give it chapters. If it has no title, give it one.
7. Carry out open comments, if I left any, and answer them.
8. Read the text of the finished video in check_video: it has to make sense from beginning to end. Repair what it finds and what looks broken across your cuts. Do not export.`
}

export const NEXT_ROUND: Standard = {
  id: 'next_round', name: 'Next round', hint: 'Works through your comments, and learns from what you changed by hand',
  wish: `Make this video better with my feedback. Do it in this order:
1. Read it again with get_recording: comments is what I want changed, and where; changed_by_user is what I changed by hand after you; preferences is what I like in every video.
2. What I changed by hand is how I want it. Leave it like that, unless a comment asks for something else. Where the same thing is clearly wrong in other places of this video, do it there too.
3. Carry out every comment that has no answer yet, at its place, and look at the result. If it is about the whole video, do it everywhere. If it is a question, answer it and change nothing.
4. Answer each of them with comments in edit, together with the change it asked for: one short sentence about what is different now, or why you did not do it.
5. If a comment says what I like in general, such as "I prefer", "always" or "never", note it with preferences. Not what is only about this video.
6. Leave alone what I said nothing about. Only if there are no open comments and no changes of mine: go through the video like a strict editor and improve its three weakest places.
7. Use check_video and repair what your changes broke. Do not export.`
}

export const STANDARDS: readonly Standard[] = [FIRST_CUT, NEXT_ROUND]
