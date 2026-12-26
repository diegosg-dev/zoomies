import { MATROSKA, MP4, QTFF, WEBM } from 'mediabunny'

/**
 * What the exporter can open; every format mediabunny knows would double the size of this part of the app.
 * A video on top is copied as it is when it can be played, whatever its name says: phones write QuickTime
 * files that end up being called .mp4, and some programs write plain Matroska into a .webm. Both are read
 * by the same code as MP4 and WebM, so they cost nothing.
 */
export const INPUT_FORMATS = [MP4, QTFF, WEBM, MATROSKA]
