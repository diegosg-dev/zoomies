#!/usr/bin/env node
// Turns assets/icon.svg into the PNG that Windows, the taskbar and dragging use.
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'node:fs'

const at = (name) => new URL(`../assets/${name}`, import.meta.url)
const canvas = createCanvas(512, 512)
canvas.getContext('2d').drawImage(await loadImage(readFileSync(at('icon.svg'))), 0, 0, 512, 512)
writeFileSync(at('icon.png'), canvas.toBuffer('image/png'))
