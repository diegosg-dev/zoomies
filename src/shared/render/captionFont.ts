import latin from '@fontsource/inter/files/inter-latin-700-normal.woff2?url'
import latinExt from '@fontsource/inter/files/inter-latin-ext-700-normal.woff2?url'
import { CAPTION_FONT } from './scene'

let loading: Promise<void> | null = null

/** Make the caption font available to canvases of this page. */
export function loadCaptionFont(): Promise<void> {
  loading ??= (async () => {
    const faces = [
      new FontFace(CAPTION_FONT, `url("${latin}")`, { weight: '700' }),
      new FontFace(CAPTION_FONT, `url("${latinExt}")`, {
        weight: '700',
        unicodeRange: 'U+0100-02BA, U+1E00-1E9F, U+1EF2-1EFF, U+20A0-20AB, U+20AD-20C0'
      })
    ]
    for (const f of faces) document.fonts.add(await f.load())
  })()
  return loading
}
