// Draws the barber-pole app icon as PNGs for phones. No dependencies.
// Usage: node scripts/make-icons.js   (writes into public/img and public/)
import fs from 'node:fs';
import zlib from 'node:zlib';

const BG = [22, 17, 94], CREAM = [255, 233, 189], RED = [255, 101, 63], WHITE = [255, 255, 255], BLUE = [55, 48, 170];

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Signed distance to a rounded box centred at (0,0).
const sdBox = (x, y, w, h, r) => { const qx = Math.abs(x) - w / 2 + r, qy = Math.abs(y) - h / 2 + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };

// One sample of the icon in unit coordinates (0..1). Returns [r,g,b,a].
function sample(u, v, { fullBleed, scale }) {
  const x = (u - 0.5) / scale, y = (v - 0.5) / scale;
  const pw = 0.3, ph = 0.72, border = 0.034;
  const d = sdBox(x, y, pw, ph, pw / 2);
  let col = null;
  if (d < -border) {
    const t = (((x * 1.25 - y) % 0.28) + 0.28) % 0.28 / 0.28;
    col = t < 0.25 ? RED : t < 0.5 ? WHITE : t < 0.75 ? BLUE : WHITE;
    const shade = 0.75 + 0.35 * Math.cos((x / (pw / 2)) * 1.3 - 0.4);
    col = col.map((c) => Math.min(255, c * shade));
  } else if (d < 0) col = CREAM;
  if (col) return [...col, 255];
  if (fullBleed) return [...BG, 255];
  return sdBox(u - 0.5, v - 0.5, 1, 1, 0.22) < 0 ? [...BG, 255] : [0, 0, 0, 0];
}

function draw(size, opts) {
  const px = Buffer.alloc(size * size * 4), N = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const s = sample((x + (sx + 0.5) / N) / size, (y + (sy + 0.5) / N) / size, opts);
      for (let i = 0; i < 3; i++) acc[i] += s[i] * s[3]; acc[3] += s[3];
    }
    const o = (y * size + x) * 4, a = acc[3] / (N * N);
    for (let i = 0; i < 3; i++) px[o + i] = acc[3] ? Math.round(acc[i] / acc[3]) : 0;
    px[o + 3] = Math.round(a);
  }
  return png(size, px);
}

const out = [
  ['public/img/icon-192.png', 192, { fullBleed: false, scale: 1 }],
  ['public/img/icon-512.png', 512, { fullBleed: false, scale: 1 }],
  // Android crops maskable icons to a circle: keep the pole inside the safe zone.
  ['public/img/icon-maskable-512.png', 512, { fullBleed: true, scale: 0.78 }],
  // iOS rounds the corners itself and shows transparency as black: fill the square.
  ['public/img/apple-touch-icon.png', 180, { fullBleed: true, scale: 0.92 }],
  ['public/apple-touch-icon.png', 180, { fullBleed: true, scale: 0.92 }],
];
for (const [file, size, opts] of out) { fs.writeFileSync(file, draw(size, opts)); console.log('wrote', file); }
