// Perceptual difference hash (dHash) for PNGs, with no dependencies.
// Used to check a contributor node's work: the same job (model, prompt, seed,
// steps, size) re-run on a second node should give a near-identical image.
import { inflateSync } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Decodes 8-bit, non-interlaced grey/RGB/RGBA PNGs into a grey Float32Array. */
export function decodePngGrey(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (bitDepth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${bitDepth}, colour ${colorType}, interlace ${interlace})`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Float32Array(width * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let p;
      switch (filter) {
        case 0: p = 0; break;
        case 1: p = a; break;
        case 2: p = b; break;
        case 3: p = (a + b) >> 1; break;
        case 4: { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; break; }
        default: throw new Error(`bad PNG filter ${filter}`);
      }
      line[x] = (line[x] + p) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const i = x * channels;
      out[y * width + x] = channels >= 3 ? 0.299 * line[i] + 0.587 * line[i + 1] + 0.114 * line[i + 2] : line[i];
    }
    prev = line;
  }
  return { width, height, grey: out };
}

/** 64-bit dHash as a 16-char hex string. */
export function dhash(pngBuf) {
  const { width, height, grey } = decodePngGrey(pngBuf);
  const W = 9, H = 8, cells = new Float64Array(W * H);
  for (let cy = 0; cy < H; cy++) {
    const y0 = Math.floor((cy * height) / H), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / H));
    for (let cx = 0; cx < W; cx++) {
      const x0 = Math.floor((cx * width) / W), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / W));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += grey[y * width + x];
      cells[cy * W + cx] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  let bits = 0n;
  for (let y = 0; y < H; y++) for (let x = 0; x < W - 1; x++) {
    bits = (bits << 1n) | (cells[y * W + x] > cells[y * W + x + 1] ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

export function hamming(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}
