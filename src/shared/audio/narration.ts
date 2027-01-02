/** A single take on the finished timeline. Cuts only affect the original tracks. */
export interface Narration {
  file: string
  start: number
  gain: number
}

export const takeFile = (name: unknown): name is string =>
  typeof name === 'string' && /^narration-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.webm$/.test(name)

export const TAKE_SECONDS = 300
