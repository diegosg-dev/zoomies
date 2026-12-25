#!/usr/bin/env node
// Update the installed copy of Zoomies on Windows in one command.
// When Zoomies is already installed, syncs `dist/win-unpacked` directly (~15 s);
// pass `--installer` (or run on a fresh PC) to build and run the full NSIS setup.
// Pass `--pull` to `git pull --ff-only` first.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.error('npm run update only runs on Windows.')
  process.exit(1)
}

const root = fileURLToPath(new URL('..', import.meta.url))
const args = new Set(process.argv.slice(2))
const run = (cmd, cmdArgs) => {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', shell: cmd === 'npm' || cmd === 'npx' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}
const listZoomiesProcs = () => {
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process -Filter "Name=\'Zoomies.exe\'" | Select-Object -ExpandProperty CommandLine'],
    { encoding: 'utf8' }
  )
  return (r.stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}
const isZoomiesRunning = () => listZoomiesProcs().length > 0
const isGuiRunning = () => listZoomiesProcs().some((cmd) => !/cli\.js/i.test(cmd))
const stopRunningZoomies = async () => {
  spawnSync('taskkill', ['/IM', 'Zoomies.exe'], { stdio: 'ignore' })
  for (let i = 0; i < 25; i++) {
    if (!isZoomiesRunning()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  spawnSync('taskkill', ['/IM', 'Zoomies.exe', '/F'], { stdio: 'ignore' })
  for (let i = 0; i < 15; i++) {
    if (!isZoomiesRunning()) return
    await new Promise((r) => setTimeout(r, 200))
  }
}

const started = Date.now()
if (args.has('--pull')) {
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
  if (dirty.stdout.trim()) {
    console.error('Working tree has local changes; commit or stash them before --pull.')
    process.exit(1)
  }
  run('git', ['pull', '--ff-only'])
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const installDir = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'zoomies')
const installedExe = join(installDir, 'Zoomies.exe')
const wasOpen = isGuiRunning() && !args.has('--no-relaunch')
const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE

if (!existsSync(installedExe) || args.has('--installer')) {
  run('npm', ['run', 'dist:win'])
  const setup = join(root, 'dist', `Zoomies-Setup-${version}.exe`)
  if (!existsSync(setup)) {
    console.error(`Missing ${setup}`)
    process.exit(1)
  }
  console.log(`Installing Zoomies ${version} silently...`)
  const res = spawnSync(setup, ['/S', '--updated', ...(wasOpen ? ['--force-run'] : [])], { stdio: 'inherit', env: cleanEnv })
  if (res.status !== 0) process.exit(res.status ?? 1)
} else {
  run('node', ['scripts/fetch-win-tools.mjs'])
  run('npx', ['electron-vite', 'build'])
  run('npx', ['electron-builder', '--win', '--x64', '--dir'])
  const unpacked = join(root, 'dist', 'win-unpacked')
  if (!existsSync(join(unpacked, 'Zoomies.exe'))) {
    console.error(`Missing ${join(unpacked, 'Zoomies.exe')}`)
    process.exit(1)
  }
  if (isZoomiesRunning()) {
    console.log('Closing running Zoomies...')
    await stopRunningZoomies()
  }
  console.log(`Updating ${installDir} to ${version}...`)
  const copy = spawnSync(
    'robocopy',
    [unpacked, installDir, '/MIR', '/XF', 'Uninstall Zoomies.exe', 'uninstallerIcon.ico', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'],
    { stdio: 'inherit' }
  )
  if ((copy.status ?? 8) >= 8) {
    console.error(`Failed to copy files to ${installDir} (robocopy exit ${copy.status}).`)
    process.exit(1)
  }
  const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\33a745e6-d385-5cdf-b42d-9dbfe515c274'
  if (spawnSync('reg', ['query', regKey], { stdio: 'ignore' }).status === 0) {
    spawnSync('reg', ['add', regKey, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f'], { stdio: 'ignore' })
  }
  if (wasOpen) {
    const child = spawn(installedExe, ['--updated'], { detached: true, stdio: 'ignore', env: cleanEnv })
    child.unref()
  }
}

console.log(`Zoomies ${version} updated in ${((Date.now() - started) / 1000).toFixed(0)} s${wasOpen ? ' (relaunched)' : ''}.`)
