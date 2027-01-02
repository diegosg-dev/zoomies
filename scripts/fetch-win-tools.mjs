#!/usr/bin/env node
// Fetches the Windows programs that go into the Windows package but that npm
// does not install on another system: FFmpeg, and koffi's Windows binary.
// Everything is pinned and checked against a known checksum, and ends up in the
// gitignored `.tools/win/`.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, inflateRawSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, '.tools', 'win')

const FFMPEG = {
  version: '9.1',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  keep: (name) => ['bin/ffmpeg.exe', 'LICENSE', 'README.txt'].includes(name)
}

// v1.9.1 is the newest release that comes with a Windows program
const WHISPER = {
  version: '1.9.1',
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.1/whisper-bin-x64.zip',
  sha256: '7d8be46ecd31828e1eb7a2ecdd0d6b314feafd82163038ab6092594b0a063539',
  keep: (name) => /^(whisper-cli\.exe|whisper\.dll|ggml[\w-]*\.dll)$/.test(name),
  license: {
    url: 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.9.1/LICENSE',
    sha256: '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'
  }
}

async function download(url, algorithm, encoding, expected) {
  console.log(`downloading ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const data = Buffer.from(await res.arrayBuffer())
  const got = createHash(algorithm).update(data).digest(encoding)
  if (got !== expected) throw new Error(`${url}: checksum mismatch, expected ${expected}, got ${got}`)
  return data
}

function* zipEntries(zip) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  let at = zip.readUInt32LE(end + 16)
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)]
    const [nameLen, extraLen, commentLen] = [28, 30, 32].map((o) => zip.readUInt16LE(at + o))
    const local = zip.readUInt32LE(at + 42)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    yield {
      name: zip.toString('utf8', at + 46, at + 46 + nameLen),
      read: () => (method === 0 ? zip.subarray(start, start + size) : inflateRawSync(zip.subarray(start, start + size)))
    }
    at += 46 + nameLen + extraLen + commentLen
  }
}

function* tarEntries(tar) {
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const text = (from, len) => tar.toString('utf8', at + from, at + from + len).replace(/\0.*$/s, '')
    const size = parseInt(text(124, 12), 8)
    if (text(156, 1) === '0') yield { name: text(0, 100), data: tar.subarray(at + 512, at + 512 + size) }
    at += 512 + Math.ceil(size / 512) * 512
  }
}

const put = (path, data) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

/** Skip what is already there in the wanted version. */
async function once(dir, version, fill) {
  const stamp = join(dir, '.version')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === version) return
  rmSync(dir, { recursive: true, force: true })
  await fill(dir)
  writeFileSync(stamp, version)
}

/** Unpack the wanted files of a zip whose content sits in one top folder. */
async function unzip(tool, dir, mustHave) {
  for (const e of zipEntries(await download(tool.url, 'sha256', 'hex', tool.sha256))) {
    const name = e.name.slice(e.name.indexOf('/') + 1)
    if (tool.keep(name)) put(join(dir, name.replace(/^bin\//, '')), e.read())
  }
  if (!existsSync(join(dir, mustHave))) throw new Error(`${mustHave} is missing from ${tool.url}`)
}

await once(join(out, 'ffmpeg'), FFMPEG.version, (dir) => unzip(FFMPEG, dir, 'ffmpeg.exe'))

await once(join(out, 'whisper'), WHISPER.version, async (dir) => {
  await unzip(WHISPER, dir, 'whisper-cli.exe')
  put(join(dir, 'LICENSE'), await download(WHISPER.license.url, 'sha256', 'hex', WHISPER.license.sha256))
})

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const koffi = lock.packages['node_modules/@koromix/koffi-win32-x64']
await once(join(out, 'koffi-win32-x64'), koffi.version, async (dir) => {
  const [algorithm, expected] = koffi.integrity.split(/-(.*)/s)
  const tar = gunzipSync(await download(koffi.resolved, algorithm, 'base64', expected))
  for (const f of tarEntries(tar)) put(join(dir, f.name.replace(/^package\//, '')), f.data)
})
mkdirSync(join(out, 'native'), { recursive: true })
console.log(`Windows tools ready in ${out}`)
