// Draws the connector's icon and writes connector/icon.png, 512 by 512 with transparent corners.
//   node tools/make-icon.mjs [other file to write instead]
// Drawn on a grid of 160 by 160: a deep purple tile (corner radius 36), a white folder in outline (line 9, round
// corners), and gold two-way arrows over its lower right corner (line 12, round ends, 32 units apart), with a cut-out
// in the tile's colour round them. The arrows are thick and far apart so that at 16 pixels they stay two gold bars
// and do not run together into a gold patch like the padlock of the Tresorit Files icon.
// Original artwork. Made in the same way as the Tresorit Files icon: every point is tested against the shapes
// themselves, 64 times per pixel, with nothing but Node.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SIZE = 512; const GRID = 160; const SUB = 8;
const TILE = [0x3B, 0x2A, 0x6B]; const WHITE = [0xFF, 0xFF, 0xFF]; const GOLD = [0xFF, 0xD2, 0x7A];

function roundRect(px, py, x, y, w, h, r) {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r); const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function toSegment(px, py, [ax, ay, bx, by]) {
  const dx = bx - ax; const dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
// A line through points, with round ends and round corners (what stroke-linecap and stroke-linejoin "round" draw).
const polyline = (...pts) => pts.slice(1).map((p, i) => [...pts[i], ...p]);
const toLine = (px, py, segs) => Math.min(...segs.map((s) => toSegment(px, py, s)));

// The folder: M24 40 H58 L68 50 H120 V108 H24 Z
const folder = polyline([24, 40], [58, 40], [68, 50], [120, 50], [120, 108], [24, 108], [24, 40]);
// The cut-out: two thick lines in the tile's colour behind the arrows.
const cutOut = [[78, 104, 146, 104], [78, 138, 146, 138]]; const CUT = 36;
// The arrows: one to the right above, one to the left below.
const arrows = [[86, 104, 128, 104], ...polyline([127, 92], [140, 104], [127, 116]), [140, 138, 99, 138], ...polyline([99, 126], [86, 138], [99, 150])];
const FOLDER_LINE = 9; const ARROW_LINE = 12;

function colourAt(x, y) {
  if (roundRect(x, y, 0, 0, GRID, GRID, 36) > 0) return null;
  let c = TILE;
  if (toLine(x, y, folder) <= FOLDER_LINE / 2) c = WHITE;
  if (toLine(x, y, cutOut) <= CUT / 2) c = TILE;
  if (toLine(x, y, arrows) <= ARROW_LINE / 2) c = GOLD;
  return c;
}

const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let py = 0; py < SIZE; py++) {
  for (let px = 0; px < SIZE; px++) {
    let r = 0; let g = 0; let b = 0; let n = 0;
    for (let sy = 0; sy < SUB; sy++) {
      for (let sx = 0; sx < SUB; sx++) {
        const c = colourAt((px + (sx + 0.5) / SUB) * GRID / SIZE, (py + (sy + 0.5) / SUB) * GRID / SIZE);
        if (c) { r += c[0]; g += c[1]; b += c[2]; n++; }
      }
    }
    const o = (py * SIZE + px) * 4;
    if (n) { pixels[o] = Math.round(r / n); pixels[o + 1] = Math.round(g / n); pixels[o + 2] = Math.round(b / n); pixels[o + 3] = Math.round(255 * n / (SUB * SUB)); }
  }
}

// A PNG file: 8 bits per channel, with transparency, each row stored as it is.
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xFFFFFFFF; for (const byte of buf) c = crcTable[(c ^ byte) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(kind, data) {
  const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]); const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}
const header = Buffer.alloc(13); header.writeUInt32BE(SIZE, 0); header.writeUInt32BE(SIZE, 4); header[8] = 8; header[9] = 6;
const rows = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) pixels.copy(rows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
const out = process.argv[2] ? path.resolve(process.argv[2]) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'connector', 'icon.png');
fs.writeFileSync(out, png);
console.log(`written ${out} (${png.length} bytes)`);
