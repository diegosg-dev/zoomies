/**
 * The newest public release on GitHub, for when no installer lies on the server itself. Nobody has to copy anything after a
 * release, and if the releases go private, the page says "launching soon" by itself. RELEASES=off switches it off.
 */
const REPO = process.env.RELEASES ?? 'diegosg-dev/zoomies'
const FRESH_MS = 10 * 60_000
const RETRY_MS = 60_000
/** GitHub not answering is no reason to take the download away: what was last seen counts this long. */
const KEEP_MS = 24 * 3600_000
const MOST_BYTES = 10_000

/** Version and file of a latest.yml, or null if it names anything but our own installer. */
export function releaseFrom(yml) {
  const version = /^version:\s*'?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)'?\s*$/m.exec(yml)?.[1]
  const file = /^path:\s*'?([^'\s]+)'?\s*$/m.exec(yml)?.[1]
  return version && file === `Zoomies-Setup-${version}.exe` ? { version, file, yml } : null
}

export function createReleases({ repo = REPO, fetchImpl = fetch, now = Date.now } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { latest: async () => null, urlOf: () => null }
  const base = `https://github.com/${repo}/releases`
  let known = null
  let seenAt = -Infinity
  let nextLook = -Infinity
  let looking = null

  const look = async () => {
    try {
      const res = await fetchImpl(`${base}/latest/download/latest.yml`, { signal: AbortSignal.timeout(6000) })
      if (res.ok) {
        const text = await res.text()
        known = text.length <= MOST_BYTES ? releaseFrom(text) : null
        seenAt = now()
        nextLook = now() + FRESH_MS
        return
      }
      // gone or private: that is an answer. Anything else is GitHub having a bad moment.
      if (res.status === 404) known = null
    } catch { /* not reachable */ }
    nextLook = now() + RETRY_MS
    if (now() - seenAt > KEEP_MS) known = null
  }

  return {
    async latest() {
      if (now() >= nextLook) {
        looking ??= look().finally(() => { looking = null })
        // whoever comes while an old answer is known does not wait for the new one
        if (!known) await looking
      }
      return known
    },
    urlOf: (release) => `${base}/download/v${release.version}/${release.file}`
  }
}
