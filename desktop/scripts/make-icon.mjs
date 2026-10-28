/**
 * Render desktop/build/icon.svg into the files the desktop build needs:
 * icon.png (512px, window and Linux) and icon.ico (16-256px, Windows exe,
 * taskbar and shortcuts). The outputs are committed, so this only needs
 * running after the SVG changes: `node desktop/scripts/make-icon.mjs`.
 *
 * Uses sharp, which is already in node_modules (transformers.js depends on
 * it). The .ico is assembled by hand: an ICONDIR header and one PNG-encoded
 * entry per size, which Windows has read since Vista.
 */

import sharp from 'sharp'
import { readFileSync, writeFileSync } from 'node:fs'

const dir = new URL('../build/', import.meta.url)
const svg = readFileSync(new URL('icon.svg', dir))
const render = (size) => sharp(svg, { density: 384 }).resize(size, size).png().toBuffer()

writeFileSync(new URL('icon.png', dir), await render(512))

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngs = await Promise.all(sizes.map(render))
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type: icon
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
sizes.forEach((size, i) => {
  const at = 6 + 16 * i
  header.writeUInt8(size >= 256 ? 0 : size, at) // 0 means 256
  header.writeUInt8(size >= 256 ? 0 : size, at + 1)
  header.writeUInt8(0, at + 2) // palette
  header.writeUInt8(0, at + 3) // reserved
  header.writeUInt16LE(1, at + 4) // colour planes
  header.writeUInt16LE(32, at + 6) // bits per pixel
  header.writeUInt32LE(pngs[i].length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += pngs[i].length
})
writeFileSync(new URL('icon.ico', dir), Buffer.concat([header, ...pngs]))
console.log('wrote desktop/build/icon.png and icon.ico')
