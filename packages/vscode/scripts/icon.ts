/** Draws media/icon.png (128×128): the activity-bar baton on a dark tile, antialiased by supersampling. */
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync } from "node:zlib"

const S = 128
const SS = 4
type V = [number, number]
const seg = (p: V, a: V, b: V) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}
const k = S / 24
const shapes: ((p: V) => boolean)[] = [
  (p) => seg(p, [5.2 * k, 18.8 * k], [19 * k, 5 * k]) < 1.1 * k,
  (p) => Math.hypot(p[0] - 4.6 * k, p[1] - 19.4 * k) < 2 * k,
  (p) => Math.hypot(p[0] - 16 * k, p[1] - 16 * k) < 1.4 * k,
  (p) => Math.hypot(p[0] - 20 * k, p[1] - 12 * k) < 1.4 * k,
  (p) => Math.hypot(p[0] - 12 * k, p[1] - 20 * k) < 1.4 * k,
]
const inTile = (p: V) => {
  const r = 22
  const qx = Math.max(r - p[0], 0, p[0] - (S - r))
  const qy = Math.max(r - p[1], 0, p[1] - (S - r))
  return Math.hypot(qx, qy) <= r
}
const bg = [24, 26, 38]
const fg = [242, 178, 76]
const raw = Buffer.alloc(S * (S * 4 + 1))
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0
  for (let x = 0; x < S; x++) {
    let tile = 0
    let ink = 0
    for (let sy = 0; sy < SS; sy++)
      for (let sx = 0; sx < SS; sx++) {
        const p: V = [x + (sx + 0.5) / SS, y + (sy + 0.5) / SS]
        if (inTile(p)) tile++
        if (shapes.some((f) => f(p))) ink++
      }
    const n = SS * SS
    const o = y * (S * 4 + 1) + 1 + x * 4
    const t = ink / n
    for (let c = 0; c < 3; c++) raw[o + c] = Math.round(bg[c]! * (1 - t) + fg[c]! * t)
    raw[o + 3] = Math.round((tile / n) * 255)
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (b: Buffer) => {
  let c = 0xffffffff
  for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, "ascii"), data])
  const c = Buffer.alloc(4)
  c.writeUInt32BE(crc(td))
  return Buffer.concat([len, td, c])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(S, 0)
ihdr.writeUInt32BE(S, 4)
ihdr[8] = 8
ihdr[9] = 6
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
])
writeFileSync(join(import.meta.dir, "..", "media", "icon.png"), png)
