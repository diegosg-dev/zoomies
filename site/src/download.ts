/** The installer on the server, as its latest.yml describes it. Nothing there: the page stays "launching soon". */
export interface Installer {
  version: string
  /** relative, so it works in any folder */
  href: string
  /** e.g. '149 MB' */
  size: string | null
}

export function installerFrom(yml: string): Installer | null {
  const version = /^version:\s*'?(\d+\.\d+\.\d+[0-9A-Za-z.-]*)'?\s*$/m.exec(yml)?.[1]
  const file = /^path:\s*'?(Zoomies-Setup-[0-9A-Za-z.-]+\.exe)'?\s*$/m.exec(yml)?.[1]
  if (!version || file !== `Zoomies-Setup-${version}.exe`) return null
  const bytes = Number(/^\s+size:\s*(\d+)\s*$/m.exec(yml)?.[1])
  return { version, href: `./download/${file}`, size: bytes > 0 ? `${Math.round(bytes / 1048576)} MB` : null }
}

/** null: there is none. undefined: nobody knows, because the server did not answer. */
export async function findInstaller(): Promise<Installer | null | undefined> {
  try {
    const res = await fetch('./download/latest.yml')
    if (res.ok) return installerFrom(await res.text())
    return res.status === 404 ? null : undefined
  } catch {
    return undefined
  }
}

/** Phones and other computers get a way to take the page to their PC instead of 150 MB they cannot open. */
export const isWindows = (userAgent: string): boolean => /Windows NT/.test(userAgent)
