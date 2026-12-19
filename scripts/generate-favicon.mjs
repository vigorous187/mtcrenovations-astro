#!/usr/bin/env node
/**
 * Build the MTC favicon set from the primary logo, public/assets/img/logo/logo.png.
 *
 * - favicon-16/32/48/192/512.png and favicon.ico: the logo's roofs + "MTC" wordmark
 *   (the "RENOVATIONS" and "DESIGN • BUILD" lines are dropped; they are unreadable
 *   below ~64px and Google shows the favicon at about 16-24px).
 * - apple-touch-icon.png (180px, home screen): the full stacked logo.
 *
 * Every icon is the logo in its own colours on an opaque white square. The artwork sits
 * inside a circle of radius 0.47 so Google's circular crop keeps all of it.
 * No dependencies: PNG decode/encode with node:zlib.
 *
 * Usage: node scripts/generate-favicon.mjs
 */

import { deflateSync, inflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Source pixel boxes in logo.png (6124x5780), measured from its alpha channel.
const FULL = { x: 364, y: 364, w: 5396, h: 5052 }; // whole stacked logo
const MARK = { x: 364, y: 364, w: 5396, h: 3598 }; // roofs + "MTC", stops above the maple leaf
const MAX_RADIUS = 0.47;

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

export function encodePng(size, rgb) {
  if (rgb.length !== size * size * 3) throw new Error("RGB buffer size mismatch");
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0;
    rgb.copy(raw, row + 1, y * size * 3, (y + 1) * size * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Decode an 8-bit RGBA, non-interlaced PNG. Returns { width, height, data } (RGBA). */
export function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) {
        throw new Error("logo.png must be 8-bit RGBA, non-interlaced");
      }
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[dst - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[dst + x] = v & 0xff;
    }
  }
  return { width, height, data: out };
}

/** Logo box -> size x size RGB on white, area-averaged, fitted inside the crop circle. */
export function renderIcon(logo, box, size) {
  const aspect = box.h / box.w;
  const drawW = (2 * MAX_RADIUS * size) / Math.sqrt(1 + aspect * aspect);
  const drawH = drawW * aspect;
  const left = (size - drawW) / 2;
  const top = (size - drawH) / 2;
  const scale = box.w / drawW; // source px per icon px
  const rgb = Buffer.alloc(size * size * 3, 255);
  for (let y = 0; y < size; y++) {
    const sy0 = Math.floor(box.y + (y - top) * scale);
    const sy1 = Math.ceil(box.y + (y + 1 - top) * scale);
    for (let x = 0; x < size; x++) {
      const sx0 = Math.floor(box.x + (x - left) * scale);
      const sx1 = Math.ceil(box.x + (x + 1 - left) * scale);
      // Source pixels outside the logo box count as white.
      let r = 0;
      let g = 0;
      let b = 0;
      let total = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const inY = sy >= box.y && sy < box.y + box.h;
        for (let sx = sx0; sx < sx1; sx++) {
          total++;
          if (!inY || sx < box.x || sx >= box.x + box.w) {
            r += 255;
            g += 255;
            b += 255;
            continue;
          }
          const i = (sy * logo.width + sx) * 4;
          const al = logo.data[i + 3] / 255;
          r += logo.data[i] * al + 255 * (1 - al);
          g += logo.data[i + 1] * al + 255 * (1 - al);
          b += logo.data[i + 2] * al + 255 * (1 - al);
        }
      }
      const i = (y * size + x) * 3;
      rgb[i] = Math.round(r / total);
      rgb[i + 1] = Math.round(g / total);
      rgb[i + 2] = Math.round(b / total);
    }
  }
  return rgb;
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size, 0);
    entry.writeUInt8(size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

function assertIcon(size, rgb) {
  let ink = 0;
  let maxDistance = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      if (rgb[i] < 250 || rgb[i + 1] < 250 || rgb[i + 2] < 250) {
        ink++;
        const d = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5);
        if (d > maxDistance) maxDistance = d;
      }
    }
  }
  if (ink < size) throw new Error(`${size}px icon is nearly blank`);
  if (maxDistance > 0.5) {
    throw new Error(`${size}px logo reaches ${maxDistance.toFixed(3)}, outside the circular crop`);
  }
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
  const logo = decodePng(readFileSync(join(publicDir, "assets/img/logo/logo.png")));
  const outputs = [
    { size: 16, box: MARK, name: "favicon-16.png" },
    { size: 32, box: MARK, name: "favicon-32.png" },
    { size: 48, box: MARK, name: "favicon-48.png" },
    { size: 192, box: MARK, name: "favicon-192.png" },
    { size: 512, box: MARK, name: "favicon-512.png" },
    { size: 180, box: FULL, name: "apple-touch-icon.png" },
  ];
  const pngs = new Map();
  for (const { size, box, name } of outputs) {
    const rgb = renderIcon(logo, box, size);
    assertIcon(size, rgb);
    const png = encodePng(size, rgb);
    pngs.set(name, png);
    writeFileSync(join(publicDir, name), png);
    console.log(`${name} ${png.length} bytes`);
  }
  const ico = encodeIco([16, 32, 48].map((size) => ({ size, png: pngs.get(`favicon-${size}.png`) })));
  writeFileSync(join(publicDir, "favicon.ico"), ico);
  console.log(`favicon.ico ${ico.length} bytes`);
}
