import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withNewCaptions } from '../shared/captions/captions'
import type { AppSettings } from '../shared/ipc'
import { applyStyle, sameStyle, styleOf } from '../shared/recording/styles'
import { defaultProjectFile, type ProjectFile } from '../shared/recording/types'
import { mergeSettings } from './settings'
import { Styles } from './styles'

let dir: string
let store: string
let settings: AppSettings
let styles: Styles
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zoomies-styles-'))
  store = join(dir, 'kept')
  settings = { countdown: 3, autoZoom: true, autoViews: true, motion: {}, styles: [], usualStyle: null, preferences: [], language: null, editNew: false, liveView: true, exportsFolder: dir, mic: true, systemAudio: true, webcam: false, micId: null, webcamId: null, sourceId: null, updateSource: null, autoUpdate: true }
  // the way they come back from disk
  styles = new Styles({ get: () => settings, save: (c) => (settings = mergeSettings(settings, JSON.parse(JSON.stringify(c)))) }, store)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const captions = { enabled: true, size: 1.4, segments: [{ id: 'cap-0', startSec: 1, endSec: 2, text: 'Hi', words: null }] }
const mine: ProjectFile = {
  ...defaultProjectFile(), title: 'One video', aspect: '9:16', cursor: { size: 1.5 }, zoomStrength: 0.8, motion: { speed: 'calm' }, captions,
  cuts: [{ start: 1, end: 2 }], webcamBubble: { enabled: false, corner: 'bl' }
}

it('keeps the look of one video for another, and nothing that belongs to the recording', async () => {
  await styles.save('  My   shorts ', dir, mine)
  expect(styles.names).toEqual(['My shorts'])
  const other: ProjectFile = { ...defaultProjectFile(), title: 'Another', trim: { start: 1, end: 9 }, audio: { mic: 1.5 } }
  const made = applyStyle(other, await styles.for('My shorts', dir))
  expect(made).toMatchObject({ title: 'Another', trim: { start: 1, end: 9 }, aspect: '9:16', cursor: { size: 1.5 }, zoomStrength: 0.8, motion: { speed: 'calm' }, webcamBubble: { enabled: true, corner: 'bl' } })
  expect(made.cuts).toBeUndefined()
  expect(made.captions).toBeUndefined()
  // the style says nothing about sound, so it is normal again
  expect(made.audio).toBeUndefined()
  // captions that are made later get the size of the style, once
  const spoken = withNewCaptions(made, { enabled: true, segments: captions.segments })
  expect(spoken.captions!.size).toBe(1.4)
  expect(spoken.captionSize).toBeUndefined()
  expect(sameStyle(styleOf(spoken), styleOf(mine))).toBe(true)
  expect(sameStyle(styleOf({ ...spoken, zoomStrength: 1.2 }), styleOf(mine))).toBe(false)
})

it('keeps its own copy of a background picture, and drops it with the style', async () => {
  await writeFile(join(dir, 'background-5.png'), 'picture')
  const project: ProjectFile = { ...defaultProjectFile(), background: { ...defaultProjectFile().background, backdrop: 'image', image: 'background-5.png' } }
  await styles.save('Photo', dir, project)
  await rm(join(dir, 'background-5.png'))
  const parts = await styles.for('Photo', dir)
  expect(await readFile(join(dir, parts.background.image!), 'utf8')).toBe('picture')
  expect(sameStyle(parts, styleOf(project))).toBe(true)
  styles.setUsual('Photo')
  expect(settings.usualStyle).toBe('Photo')
  await styles.save('Plain', dir, defaultProjectFile())
  expect(await readdir(store)).toHaveLength(1)
  await styles.save('Calm', dir, mine)
  styles.setUsual('Calm')
  expect(settings.motion).toEqual({ speed: 'calm' })
  styles.setUsual(null)
  expect(settings.motion).toEqual({})
  await styles.remove('Calm')
  styles.setUsual('Photo')
  await styles.remove('Photo')
  expect(await readdir(store)).toEqual([])
  expect(settings).toMatchObject({ usualStyle: null, styles: [{ name: 'Plain' }] })
})

it('replaces a style of the same name and says what is wrong', async () => {
  await styles.save('A', dir, mine)
  await styles.save('A', dir, { ...mine, aspect: '1:1' })
  expect(settings.styles).toHaveLength(1)
  expect((await styles.for('A', dir)).aspect).toBe('1:1')
  await expect(styles.save('  ', dir, mine)).rejects.toThrow('a name')
  await expect(styles.for('B', dir)).rejects.toThrow('there is "A"')
  expect(() => styles.setUsual('B')).toThrow('no style')
  expect(mergeSettings(settings, { usualStyle: 'B' }).usualStyle).toBeNull()
})
