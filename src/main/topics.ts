import { readFileSync } from 'node:fs'
import { MOST_TOPICS_TEXT } from '../shared/recorder/topics'
import { replaceFile } from './library'

/** The list of topics as a text file. Read anew each time: other programs may write it too. */
export class TopicList {
  constructor(private readonly path: string, private readonly changed: (text: string) => void) {}

  get(): string {
    try {
      return readFileSync(this.path, 'utf8').slice(0, MOST_TOPICS_TEXT)
    } catch {
      return '' // none yet
    }
  }

  async save(text: string): Promise<void> {
    await replaceFile(this.path, text.slice(0, MOST_TOPICS_TEXT))
    this.changed(this.get())
  }
}
