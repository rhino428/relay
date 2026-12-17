// Generates the home screen icons used by the web app manifest and iOS.
// Runs before the Vite build so the PNG files exist in web/public/icons.

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";

type RGB = [number, number, number];

const BLUE: RGB = [31, 122, 255];
const INK: RGB = [255, 255, 255];

type Rect = { x0: number; y0: number; x1: number; y1: number; r: number };

function insideRoundedRect(rect: Rect, x: number, y: number): boolean {
  if (x < rect.x0 || x > rect.x1 || y < rect.y0 || y > rect.y1) return false;
  const cx = Math.min(Math.max(x, rect.x0 + rect.r), rect.x1 - rect.r);
  const cy = Math.min(Math.max(y, rect.y0 + rect.r), rect.y1 - rect.r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= rect.r * rect.r;
}

// Shapes are in a 512x512 design space and scale to any icon size.
const CARD: Rect = { x0: 0, y0: 0, x1: 512, y1: 512, r: 112 };
const SCREEN_FRAME: Rect = { x0: 104, y0: 132, x1: 408, y1: 340, r: 36 };
const SCREEN_GLASS: Rect = { x0: 136, y0: 164, x1: 376, y1: 308, r: 18 };
const STAND_NECK: Rect = { x0: 230, y0: 340, x1: 282, y1: 386, r: 0 };
const STAND_BASE: Rect = { x0: 180, y0: 386, x1: 332, y1: 414, r: 14 };
const CURSOR: Rect = { x0: 268, y0: 200, x1: 340, y1: 272, r: 8 };

function sampleColor(x: number, y: number, rounded: boolean): [number, number, number, number] {
  const inCard = rounded ? insideRoundedRect(CARD, x, y) : true;
  if (!inCard) return [0, 0, 0, 0];
  if (
    insideRoundedRect(SCREEN_FRAME, x, y) ||
    insideRoundedRect(STAND_NECK, x, y) ||
    insideRoundedRect(STAND_BASE, x, y)
  ) {
    if (insideRoundedRect(SCREEN_FRAME, x, y) && insideRoundedRect(SCREEN_GLASS, x, y)) {
      return insideRoundedRect(CURSOR, x, y) ? [...INK, 255] : [...BLUE, 255];
    }
    return [...INK, 255];
  }
  return [...BLUE, 255];
}

function render(size: number, rounded: boolean): Buffer {
  const scale = 512 / size;
  const samples = 3;
  const total = samples * samples;
  const pixels = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = (px + (sx + 0.5) / samples) * scale;
          const y = (py + (sy + 0.5) / samples) * scale;
          const [cr, cg, cb, ca] = sampleColor(x, y, rounded);
          const weight = ca / 255;
          r += cr * weight;
          g += cg * weight;
          b += cb * weight;
          a += ca;
        }
      }
      const index = (py * size + px) * 4;
      const alphaSum = a / total;
      const visible = a > 0 ? a / 255 : 1;
      pixels[index] = Math.round(r / visible);
      pixels[index + 1] = Math.round(g / visible);
      pixels[index + 2] = Math.round(b / visible);
      pixels[index + 3] = Math.round(alphaSum);
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function encodePng(size: number, rgba: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const outDir = resolve(import.meta.dir, "../web/public/icons");
mkdirSync(outDir, { recursive: true });

const icons = [
  { name: "apple-touch-icon.png", size: 180, rounded: false },
  { name: "icon-192.png", size: 192, rounded: true },
  { name: "icon-512.png", size: 512, rounded: true },
  { name: "icon-maskable-512.png", size: 512, rounded: false },
];

for (const icon of icons) {
  const png = encodePng(icon.size, render(icon.size, icon.rounded));
  writeFileSync(resolve(outDir, icon.name), png);
}
