#!/usr/bin/env node
// Turns assets/icon.svg into the PNG for dragging videos out and the ICO that
// the app, its installer, the taskbar and the Explorer use. Small sizes come from
// icon-small.svg: no margin, and a ball without its lines. Both are made by brand/make.mjs.
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'node:fs'

const at = (name) => new URL(`../assets/${name}`, import.meta.url)
const svg = await loadImage(readFileSync(at('icon.svg')))
const small = await loadImage(readFileSync(at('icon-small.svg')))
const draw = (size) => {
  const canvas = createCanvas(size, size)
  canvas.getContext('2d').drawImage(size <= 48 ? small : svg, 0, 0, size, size)
  return canvas
}

/** One picture of an ICO: a bitmap, bottom row first, as every Windows program can read. */
const bitmap = (size) => {
  const { data } = draw(size).getContext('2d').getImageData(0, 0, size, size)
  const maskRow = Math.ceil(size / 32) * 4
  const out = Buffer.alloc(40 + size * size * 4 + maskRow * size) // the mask stays empty: alpha decides
  out.writeUInt32LE(40, 0)
  out.writeInt32LE(size, 4)
  out.writeInt32LE(size * 2, 8)
  out.writeUInt16LE(1, 12)
  out.writeUInt16LE(32, 14)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4
      const to = 40 + ((size - 1 - y) * size + x) * 4
      out[to] = data[from + 2]
      out[to + 1] = data[from + 1]
      out[to + 2] = data[from]
      out[to + 3] = data[from + 3]
    }
  }
  return out
}

writeFileSync(at('icon.png'), draw(512).toBuffer('image/png'))

const pictures = [16, 20, 24, 32, 40, 48, 64, 128, 256].map((size) => ({ size, data: size < 256 ? bitmap(size) : draw(size).toBuffer('image/png') }))
const head = Buffer.alloc(6 + 16 * pictures.length)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(pictures.length, 4)
let offset = head.length
pictures.forEach(({ size, data }, i) => {
  const e = 6 + 16 * i
  head[e] = head[e + 1] = size % 256
  head.writeUInt16LE(1, e + 4)
  head.writeUInt16LE(32, e + 6)
  head.writeUInt32LE(data.length, e + 8)
  head.writeUInt32LE(offset, e + 12)
  offset += data.length
})
writeFileSync(at('icon.ico'), Buffer.concat([head, ...pictures.map((p) => p.data)]))
