import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = path.resolve(import.meta.dirname, '..');
const distDir = path.join(rootDir, 'dist');
const ortDestDir = path.join(distDir, 'ort');
const iconsDestDir = path.join(distDir, 'icons');

fs.mkdirSync(ortDestDir, { recursive: true });
fs.mkdirSync(iconsDestDir, { recursive: true });

// 1. Copy ONNX Runtime Web WASM/MJS binaries locally for strict Chrome MV3 CSP
const ortCandidates = [
  path.join(rootDir, 'node_modules/@huggingface/transformers/dist'),
  path.join(rootDir, 'node_modules/onnxruntime-web/dist'),
];

const copiedOrt = new Set();
for (const dir of ortCandidates) {
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir)) {
    if (
      /^ort-wasm-simd-threaded(\.jsep)?\.(mjs|wasm)$/.test(file) &&
      !copiedOrt.has(file)
    ) {
      fs.copyFileSync(path.join(dir, file), path.join(ortDestDir, file));
      copiedOrt.add(file);
    }
  }
}

if (copiedOrt.size === 0) {
  throw new Error('Failed to locate ONNX Runtime WASM files in node_modules');
}

// 2. Generate clean PNG extension icons (16, 48, 128) without external dependencies
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.46;

  // Rounded gradient badge with stylized sound wave bars
  const bars = [
    { x: -0.24, h: 0.20 },
    { x: -0.08, h: 0.36 },
    { x: 0.08, h: 0.28 },
    { x: 0.24, h: 0.16 },
  ];
  const barHalfW = 0.055;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      if (dist > radius + 0.75) {
        pixels[idx + 3] = 0;
        continue;
      }

      // Anti-aliased outer circle edge
      const alpha = Math.max(0, Math.min(1, radius + 0.75 - dist));
      const t = (x + y) / (2 * size);
      // Deep indigo -> electric cyan gradient
      let r = Math.round(59 + t * (14 - 59));
      let g = Math.round(130 + t * (165 - 130));
      let b = Math.round(246 + t * (233 - 246));

      // Draw crisp white audio wave bars inside circle
      const nx = dx / size;
      const ny = dy / size;
      let isBar = false;
      for (const bar of bars) {
        if (Math.abs(nx - bar.x) <= barHalfW && Math.abs(ny) <= bar.h) {
          isBar = true;
          break;
        }
      }

      if (isBar) {
        r = 255;
        g = 255;
        b = 255;
      }

      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = Math.round(alpha * 255);
    }
  }

  // Raw PNG scanlines (filter type 0 per row)
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDestDir, `icon${size}.png`), createIconPng(size));
}

console.log(`Copied ${copiedOrt.size} ORT runtime files to dist/ort/ and generated 3 PNG icons.`);
