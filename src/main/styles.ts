import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MOST_STYLES, styleOf, type SavedStyle, type StyleParts } from '../shared/recording/styles'
import type { ProjectFile } from '../shared/recording/types'
import type { SettingsStore } from './settings'
import { adoptBackground } from './library'

/**
 * The user's saved looks. They are in the settings; the pictures some of them
 * have as background are in a folder of their own, because the recording they
 * came from may be deleted one day.
 */
export class Styles {
  constructor(private readonly settings: Pick<SettingsStore, 'get' | 'save'>, private readonly folder: string) {}

  get names(): string[] {
    return this.settings.get().styles.map((s) => s.name)
  }

  /** Under a name that is taken it replaces the old one. */
  async save(name: string, dir: string, project: ProjectFile): Promise<void> {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!clean) throw new Error('Give the style a name.')
    const { styles } = this.settings.get()
    if (!this.names.includes(clean) && styles.length >= MOST_STYLES) throw new Error(`There is room for ${MOST_STYLES} styles. Delete one first.`)
    let parts = styleOf(project)
    const { image, backdrop } = parts.background
    if (image && backdrop === 'image') {
      await mkdir(this.folder, { recursive: true })
      parts = { ...parts, background: { ...parts.background, image: await adoptBackground(this.folder, join(dir, image)) } }
    } else if (image) {
      const { image: _, ...background } = parts.background
      parts = { ...parts, background }
    }
    const one: SavedStyle = { name: clean, parts }
    this.settings.save({ styles: this.names.includes(clean) ? styles.map((s) => (s.name === clean ? one : s)) : [...styles, one] })
    await this.tidy()
  }

  /** What it changes in a recording; its picture is in the recording's folder afterwards. */
  async for(name: string, dir: string): Promise<StyleParts> {
    const style = this.settings.get().styles.find((s) => s.name === name)
    if (!style) throw new Error(`There is no style "${name}"; there is ${this.names.map((n) => `"${n}"`).join(', ') || 'none'}.`)
    const { background } = style.parts
    if (!background.image) return style.parts
    const image = `background-${Date.now()}${/\.\w+$/.exec(background.image)?.[0] ?? '.png'}`
    await copyFile(join(this.folder, background.image), join(dir, image)).catch(() => { throw new Error(`The background picture of the style "${name}" is gone.`) })
    return { ...style.parts, background: { ...background, image } }
  }

  /** null = new recordings look like Zoomies makes them */
  setUsual(name: string | null): void {
    if (name !== null && !this.names.includes(name)) throw new Error(`There is no style "${name}".`)
    const { styles, usualStyle, motion } = this.settings.get()
    const speedOf = (n: string | null) => styles.find((s) => s.name === n)?.parts.motion ?? {}
    // the speed is needed while filming already; one that was chosen by itself stays when the style goes
    const own = usualStyle === null || JSON.stringify(speedOf(usualStyle)) !== JSON.stringify(motion)
    this.settings.save({ usualStyle: name, ...(name !== null ? { motion: speedOf(name) } : own ? {} : { motion: {} }) })
  }

  async remove(name: string): Promise<void> {
    if (this.settings.get().usualStyle === name) this.setUsual(null)
    this.settings.save({ styles: this.settings.get().styles.filter((s) => s.name !== name) })
    await this.tidy()
  }

  /** Delete pictures that no style uses any more. */
  private async tidy(): Promise<void> {
    const used = new Set(this.settings.get().styles.map((s) => s.parts.background.image))
    for (const f of await readdir(this.folder).catch(() => [])) if (/^background-[\w-]+\.\w+$/.test(f) && !used.has(f)) await rm(join(this.folder, f), { force: true })
  }
}
