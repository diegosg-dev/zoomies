#!/usr/bin/env node
// Ensures a full FFmpeg (mp4/wav muxers, libx264, pcm_s16le, lavfi) is available
// for development and tests. Resolution order: $PUNCHIN_FFMPEG, `ffmpeg` on
// PATH, `.tools/ffmpeg` (bootstrapped here from the imageio-ffmpeg static build
// into a gitignored project-local `.tools/` dir). On Windows it is the pinned
// build that ships inside the app. Prints the resolved binary.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const toolsDir = resolve(root, '.tools')
const isWindows = process.platform === 'win32'
const target = isWindows ? resolve(toolsDir, 'win', 'ffmpeg', 'ffmpeg.exe') : resolve(toolsDir, 'ffmpeg')

function capable(bin) {
  try {
    const run = (args) => execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const muxers = run(['-hide_banner', '-muxers'])
    const encoders = run(['-hide_banner', '-encoders'])
    const devices = run(['-hide_banner', '-devices'])
    return /\bmp4\b/.test(muxers) && /\bwav\b/.test(muxers) && encoders.includes('libx264') && encoders.includes('pcm_s16le') && devices.includes('lavfi')
  } catch {
    return false
  }
}

if (process.env.PUNCHIN_FFMPEG && capable(process.env.PUNCHIN_FFMPEG)) {
  console.log(process.env.PUNCHIN_FFMPEG)
  process.exit(0)
}
// on Windows the shipped build is used even if there is another one, so tests run what users get
if (!isWindows && capable('ffmpeg')) {
  console.log('ffmpeg')
  process.exit(0)
}
if (capable(target)) {
  console.log(target)
  process.exit(0)
}

if (isWindows) {
  await import('./fetch-win-tools.mjs')
  if (!capable(target)) {
    console.error('The downloaded FFmpeg does not work on this computer.')
    process.exit(1)
  }
  console.log(target)
  process.exit(0)
}

// bootstrap: imageio-ffmpeg ships a full static ffmpeg binary
mkdirSync(toolsDir, { recursive: true })
const venv = resolve(toolsDir, 'venv')
const py = resolve(venv, 'bin', 'python')
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`)
}
try {
  if (!existsSync(py)) {
    if (spawnSync('uv', ['--version'], { stdio: 'ignore' }).status === 0) {
      run('uv', ['venv', venv])
      run('uv', ['pip', 'install', '--python', py, 'imageio-ffmpeg'])
    } else {
      run('python3', ['-m', 'venv', venv])
      run(resolve(venv, 'bin', 'pip'), ['install', 'imageio-ffmpeg'])
    }
  }
  const exe = execFileSync(py, ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim()
  copyFileSync(exe, target)
  chmodSync(target, 0o755)
  if (!capable(target)) throw new Error('bootstrapped ffmpeg failed the capability check')
  console.log(target)
} catch (err) {
  console.error(String(err))
  console.error('Could not provide a capable ffmpeg. Install one manually and set PUNCHIN_FFMPEG.')
  process.exit(1)
}
