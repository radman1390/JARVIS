'use strict';

// Generates assets/icon.png (256), assets/icon.ico and assets/tray.png (32)
// without external image libraries.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function inRoundRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function sampleIcon(size, x, y) {
  const center = size / 2;
  const pad = size * 0.045;
  const corner = size * 0.235;
  const dx = x - center;
  const dy = y - center;
  const dist = Math.hypot(dx, dy);

  const ringOuter = size * 0.318;
  const ringInner = size * 0.228;
  const core = size * 0.158;

  const onTile = inRoundRect(x, y, pad, pad, size - pad, size - pad, corner);
  if (!onTile) return [0, 0, 0, 0];

  // Tile background: deep blue-black with a soft top glow.
  const glow = Math.max(0, 1 - Math.hypot(dx, dy + size * 0.12) / (size * 0.72));
  let r = Math.round(8 + 10 * glow);
  let g = Math.round(15 + 34 * glow);
  let b = Math.round(21 + 44 * glow);
  let a = 255;

  // Thin rim so the tile reads on light and dark trays.
  const rim = Math.min(1, Math.max(0, (size * 0.02 - (dist - (size / 2 - pad))) / (size * 0.02)));
  if (rim > 0) {
    r = Math.round(r + (120 - r) * rim * 0.45);
    g = Math.round(g + (225 - g) * rim * 0.45);
    b = Math.round(b + (245 - b) * rim * 0.45);
  }

  if (dist >= ringInner && dist <= ringOuter) {
    const edge = Math.min(dist - ringInner, ringOuter - dist);
    const cover = Math.min(1, edge / Math.max(1, size * 0.012));
    r = Math.round(r + (126 - r) * cover);
    g = Math.round(g + (233 - g) * cover);
    b = Math.round(b + (255 - b) * cover);
  }

  if (dist <= core) {
    const t = Math.min(1, dist / core);
    r = Math.round(235 - 80 * t);
    g = Math.round(253 - 20 * t);
    b = 255;
  }

  return [r, g, b, a];
}

function renderIcon(size) {
  const out = Buffer.alloc(size * size * 4);
  const samples = 4;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          const [sr, sg, sb, sa] = sampleIcon(size, px, py);
          const alpha = sa / 255;
          r += sr * alpha;
          g += sg * alpha;
          b += sb * alpha;
          a += sa;
        }
      }
      const total = samples * samples;
      const alphaSum = a / 255;
      const index = (y * size + x) * 4;
      if (alphaSum > 0) {
        out[index] = Math.round(r / alphaSum);
        out[index + 1] = Math.round(g / alphaSum);
        out[index + 2] = Math.round(b / alphaSum);
      }
      out[index + 3] = Math.round(a / total);
    }
  }
  return encodePng(size, out);
}

function buildIco(png, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, png]);
}

const assetsDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

const icon256 = renderIcon(256);
const tray32 = renderIcon(32);

fs.writeFileSync(path.join(assetsDir, 'icon.png'), icon256);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), buildIco(icon256, 256));
fs.writeFileSync(path.join(assetsDir, 'tray.png'), tray32);

console.log('icons: assets/icon.png, assets/icon.ico, assets/tray.png');
