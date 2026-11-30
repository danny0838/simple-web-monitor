import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {SRC_DIR, crc32} from './shared.js';

const ICON_DIR = path.join(SRC_DIR, 'icons');
const SIZES = [16, 32, 48, 128];

// Brand colors
const BG = [79, 70, 229]; // indigo-600
const FG = [255, 255, 255];

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  // compression/filter/interlace already 0
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, {level: 9});
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRounded(x, y, s, r) {
  if (x + 0.5 >= r && x + 0.5 <= s - r) {
    if (y + 0.5 >= 0 && y + 0.5 <= s) { return y >= 0 && y < s; }
  }
  if (y + 0.5 >= r && y + 0.5 <= s - r) {
    if (x + 0.5 >= 0 && x + 0.5 <= s) { return x >= 0 && x < s; }
  }
  const cx = x < r ? r : s - r;
  const cy = y < r ? r : s - r;
  const dx = x + 0.5 - cx;
  const dy = y + 0.5 - cy;
  return dx * dx + dy * dy <= r * r;
}

function renderIcon(size) {
  const radius = Math.round(size * 0.18);
  const barAreaTop = Math.round(size * 0.28);
  const barAreaBottom = Math.round(size * 0.78);
  const barW = Math.max(1, Math.round(size * 0.13));
  const gap = Math.max(1, Math.round(size * 0.09));
  const barsTotal = barW * 3 + gap * 2;
  const startX = Math.round((size - barsTotal) / 2);
  // bar heights as fraction of bar area
  const heights = [0.42, 0.68, 1.0];
  const areaH = barAreaBottom - barAreaTop;

  const px = (x, y) => {
    if (!insideRounded(x, y, size, radius)) {
      return [0, 0, 0, 0];
    }
    // bars
    for (let b = 0; b < 3; b++) {
      const bx = startX + b * (barW + gap);
      const bh = Math.round(areaH * heights[b]);
      const by = barAreaBottom - bh;
      if (x >= bx && x < bx + barW && y >= by && y < barAreaBottom) {
        return [...FG, 255];
      }
    }
    return [...BG, 255];
  };

  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = px(x, y);
      const i = (y * size + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = a;
    }
  }
  return encodePng(size, rgba);
}

fs.mkdirSync(ICON_DIR, {recursive: true});
for (const size of SIZES) {
  const file = path.join(ICON_DIR, `${size}.png`);
  fs.writeFileSync(file, renderIcon(size));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
