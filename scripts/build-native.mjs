#!/usr/bin/env node
// Builds the optional Rust Windows helper (`native/` -> `zoomies-native.exe`)
// and copies it to `.tools/win/native/zoomies-native.exe` for dev and packaging.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = join(root, 'native', 'Cargo.toml')
const args = ['build', '--release', '--manifest-path', manifest]
if (process.platform !== 'win32') {
  console.error('build:native must be run on Windows (or with a Windows linker) to produce zoomies-native.exe.')
  process.exit(1)
}
const res = spawnSync('cargo', args, { stdio: 'inherit' })
if (res.status !== 0) process.exit(res.status ?? 1)

const built = join(root, 'native', 'target', 'release', 'zoomies-native.exe')
if (!existsSync(built)) {
  console.error(`Expected binary not found at ${built}`)
  process.exit(1)
}
const dest = join(root, '.tools', 'win', 'native', 'zoomies-native.exe')
mkdirSync(dirname(dest), { recursive: true })
copyFileSync(built, dest)
console.log(`Native helper ready at ${dest}`)
