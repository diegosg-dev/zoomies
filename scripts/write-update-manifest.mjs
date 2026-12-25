#!/usr/bin/env node
// Writes `dist/latest.yml` next to `Zoomies-Setup-<version>.exe` so local
// folders and web hosts work as an update source for Zoomies.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const fileName = `Zoomies-Setup-${version}.exe`
const exePath = join(root, 'dist', fileName)
if (!existsSync(exePath)) {
  console.error(`Missing ${exePath}`)
  process.exit(1)
}

const hash = createHash('sha512')
await new Promise((resolve, reject) => {
  const s = createReadStream(exePath)
  s.on('data', (c) => hash.update(c))
  s.on('error', reject)
  s.on('end', resolve)
})
const sha512 = hash.digest('base64')
const { size, mtime } = statSync(exePath)
const yml = [
  `version: ${version}`,
  'files:',
  `  - url: ${fileName}`,
  `    sha512: ${sha512}`,
  `    size: ${size}`,
  `path: ${fileName}`,
  `sha512: ${sha512}`,
  `releaseDate: '${mtime.toISOString()}'`,
  ''
].join('\n')

const outPath = join(root, 'dist', 'latest.yml')
writeFileSync(outPath, yml, 'utf8')
console.log(`Wrote ${outPath} (${version}, ${(size / 1048576).toFixed(1)} MB)`)
