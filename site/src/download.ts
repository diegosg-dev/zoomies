/** The installer on the server, as its latest.yml describes it. Nothing there: the page says "not out yet". */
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

export async function findInstaller(): Promise<Installer | null> {
  try {
    const res = await fetch('./download/latest.yml')
    return res.ok ? installerFrom(await res.text()) : null
  } catch {
    return null
  }
}
