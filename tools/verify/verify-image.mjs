#!/usr/bin/env node
// Offline (default) image-verification gate for round 2.
// Zero dependencies: Node 24 built-ins only, independent strict PNG decoder in-file.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const MAX_PIXELS = 33554432;
const FAST_DECODE_LIMIT_MS = 5000;
const PAID_PRICE_LOW_USD = 0.008704;
const DEFAULT_EVIDENCE = '/fast/scratch/rosebuttonapk/evidence/image-verify.json';
const MOCK_SENTINEL = 'test-sentinel-token-verify-image';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ---------------------------------------------------------------------------
// CRC32 + independent strict PNG decoder
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const VALID_BIT_DEPTHS = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const COLOR_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const KNOWN_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Strict, independent PNG decoder. Returns { width, height, bitDepth, colorType,
 * interlace: 0, data: Buffer(width*height*4 RGBA8) }. Throws Error on any spec
 * violation or unsupported feature (including interlaced images).
 */
function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG bad signature');
  }

  let ihdr = null;
  let palette = null;
  let trns = null;
  let sawIdat = false;
  let idatEnded = false;
  let sawIend = false;
  const idatParts = [];
  let offset = 8;

  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      throw new Error(`PNG truncated: incomplete chunk header at offset ${offset}`);
    }
    const length = buf.readUInt32BE(offset);
    if (length > 0x7fffffff) {
      throw new Error(`PNG invalid chunk length ${length} at offset ${offset}`);
    }
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const crcStart = dataStart + length;
    const next = crcStart + 4;
    const type = buf.toString('latin1', typeStart, typeStart + 4);
    if (!/^[A-Za-z]{4}$/.test(type)) {
      throw new Error(`PNG invalid chunk type ${JSON.stringify(type)}`);
    }
    if (next > buf.length) {
      throw new Error(`PNG truncated: chunk ${type} declares ${length} data bytes but buffer ends early`);
    }
    const expectedCrc = buf.readUInt32BE(crcStart);
    const actualCrc = crc32(buf.subarray(typeStart, crcStart));
    if (actualCrc !== expectedCrc) {
      throw new Error(`PNG CRC mismatch in ${type} chunk: expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`);
    }
    const data = buf.subarray(dataStart, crcStart);
    offset = next;

    if (!ihdr && type !== 'IHDR') {
      throw new Error(`PNG first chunk must be IHDR, got ${type}`);
    }
    if (sawIdat && type !== 'IDAT') idatEnded = true;

    if (type === 'IHDR') {
      if (ihdr) throw new Error('PNG duplicate IHDR chunk');
      if (data.length !== 13) throw new Error(`PNG invalid IHDR length ${data.length}`);
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (width === 0 || height === 0) {
        throw new Error(`PNG invalid IHDR: zero width or height (${width}x${height})`);
      }
      if (!Object.prototype.hasOwnProperty.call(VALID_BIT_DEPTHS, colorType)) {
        throw new Error(`PNG unsupported color type ${colorType}`);
      }
      if (!VALID_BIT_DEPTHS[colorType].includes(bitDepth)) {
        throw new Error(`PNG invalid bit depth ${bitDepth} for color type ${colorType}`);
      }
      if (compression !== 0) throw new Error(`PNG unsupported compression method ${compression}`);
      if (filterMethod !== 0) throw new Error(`PNG unsupported filter method ${filterMethod}`);
      if (interlace !== 0) {
        throw new Error(`PNG interlaced images are not supported (interlace method ${interlace})`);
      }
      if (width > MAX_PIXELS / height) {
        throw new Error(`PNG image ${width}x${height} exceeds MAX_PIXELS (${MAX_PIXELS})`);
      }
      ihdr = { width, height, bitDepth, colorType, compression, filterMethod, interlace };
    } else if (type === 'PLTE') {
      if (sawIdat) throw new Error('PNG PLTE chunk must appear before IDAT');
      if (palette) throw new Error('PNG duplicate PLTE chunk');
      if (trns) throw new Error('PNG PLTE chunk must appear before tRNS');
      if (ihdr.colorType === 0 || ihdr.colorType === 4) {
        throw new Error(`PNG PLTE chunk is forbidden for color type ${ihdr.colorType}`);
      }
      if (data.length === 0 || data.length % 3 !== 0 || data.length > 768) {
        throw new Error(`PNG invalid PLTE length ${data.length}`);
      }
      const entries = data.length / 3;
      if (ihdr.colorType === 3 && entries > 1 << ihdr.bitDepth) {
        throw new Error(`PNG PLTE has ${entries} entries, exceeding bit depth ${ihdr.bitDepth} limit`);
      }
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      if (sawIdat) throw new Error('PNG tRNS chunk must appear before IDAT');
      if (trns) throw new Error('PNG duplicate tRNS chunk');
      if (ihdr.colorType === 4 || ihdr.colorType === 6) {
        throw new Error(`PNG tRNS chunk is forbidden for color type ${ihdr.colorType}`);
      }
      if (ihdr.colorType === 0) {
        if (data.length !== 2) throw new Error(`PNG invalid tRNS length ${data.length} for grayscale`);
      } else if (ihdr.colorType === 2) {
        if (data.length !== 6) throw new Error(`PNG invalid tRNS length ${data.length} for truecolor`);
      } else if (ihdr.colorType === 3) {
        if (!palette) throw new Error('PNG tRNS chunk for palette image must follow PLTE');
        if (data.length === 0 || data.length > palette.length / 3) {
          throw new Error(`PNG invalid tRNS length ${data.length} for palette of ${palette.length / 3} entries`);
        }
      }
      trns = Buffer.from(data);
    } else if (type === 'IDAT') {
      if (idatEnded) throw new Error('PNG IDAT chunks are not contiguous');
      sawIdat = true;
      idatParts.push(data);
    } else if (type === 'IEND') {
      if (data.length !== 0) throw new Error(`PNG invalid IEND length ${data.length}`);
      sawIend = true;
      if (offset !== buf.length) {
        throw new Error(`PNG trailing bytes after IEND (${buf.length - offset} extra bytes)`);
      }
      break;
    } else if (!KNOWN_CRITICAL.has(type) && type[0] >= 'A' && type[0] <= 'Z') {
      throw new Error(`PNG unknown critical chunk ${type}`);
    }
    // Unknown ancillary chunks (lowercase first letter, e.g. caBX) are ignored after CRC check.
  }

  if (!sawIend) throw new Error('PNG missing IEND chunk');
  if (!ihdr) throw new Error('PNG missing IHDR chunk');
  if (!sawIdat || idatParts.length === 0) throw new Error('PNG missing IDAT chunk');
  if (ihdr.colorType === 3 && !palette) throw new Error('PNG missing PLTE chunk for color type 3');

  const { width, height, bitDepth, colorType } = ihdr;
  const channels = COLOR_CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const expectedRaw = height * (rowBytes + 1);

  let inflated;
  try {
    inflated = inflateSync(Buffer.concat(idatParts));
  } catch (err) {
    throw new Error(`PNG IDAT zlib inflate failed: ${err.message}`);
  }
  if (inflated.length !== expectedRaw) {
    throw new Error(`PNG decompressed IDAT length ${inflated.length} does not match expected ${expectedRaw}`);
  }

  const raw = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const srcRow = y * (rowBytes + 1);
    const filter = inflated[srcRow];
    if (filter > 4) {
      throw new Error(`PNG invalid filter type ${filter} in row ${y}`);
    }
    const dstRow = y * rowBytes;
    const prevRow = dstRow - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const rawByte = inflated[srcRow + 1 + x];
      const left = x >= bpp ? raw[dstRow + x - bpp] : 0;
      const up = y > 0 ? raw[prevRow + x] : 0;
      const upLeft = y > 0 && x >= bpp ? raw[prevRow + x - bpp] : 0;
      let value;
      if (filter === 0) value = rawByte;
      else if (filter === 1) value = rawByte + left;
      else if (filter === 2) value = rawByte + up;
      else if (filter === 3) value = rawByte + ((left + up) >> 1);
      else value = rawByte + paeth(left, up, upLeft);
      raw[dstRow + x] = value & 0xff;
    }
  }

  const out = Buffer.alloc(width * height * 4);
  const sampleAt = (rowOff, index) => {
    if (bitDepth === 8) return raw[rowOff + index];
    if (bitDepth === 16) return raw.readUInt16BE(rowOff + index * 2);
    const bitOffset = index * bitDepth;
    const byte = raw[rowOff + (bitOffset >> 3)];
    const shift = 8 - bitDepth - (bitOffset & 7);
    return (byte >> shift) & ((1 << bitDepth) - 1);
  };
  const to8 = (sample) => {
    if (bitDepth === 16) return sample >> 8;
    if (bitDepth === 8) return sample;
    return Math.round((sample * 255) / ((1 << bitDepth) - 1));
  };

  const paletteEntries = palette ? palette.length / 3 : 0;
  const trnsGray = colorType === 0 && trns ? trns.readUInt16BE(0) : -1;
  const trnsRgb = colorType === 2 && trns
    ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)]
    : null;

  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const outOff = (y * width + x) * 4;
      if (colorType === 2 && bitDepth === 8) {
        const p = rowOff + x * 3;
        const r = raw[p];
        const g = raw[p + 1];
        const b = raw[p + 2];
        out[outOff] = r;
        out[outOff + 1] = g;
        out[outOff + 2] = b;
        out[outOff + 3] = trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
      } else if (colorType === 6 && bitDepth === 8) {
        const p = rowOff + x * 4;
        out[outOff] = raw[p];
        out[outOff + 1] = raw[p + 1];
        out[outOff + 2] = raw[p + 2];
        out[outOff + 3] = raw[p + 3];
      } else if (colorType === 3) {
        const idx = sampleAt(rowOff, x);
        if (idx >= paletteEntries) {
          throw new Error(`PNG palette index ${idx} out of range at (${x},${y})`);
        }
        out[outOff] = palette[idx * 3];
        out[outOff + 1] = palette[idx * 3 + 1];
        out[outOff + 2] = palette[idx * 3 + 2];
        out[outOff + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colorType === 0) {
        const s = sampleAt(rowOff, x);
        const v = to8(s);
        out[outOff] = v;
        out[outOff + 1] = v;
        out[outOff + 2] = v;
        out[outOff + 3] = trns && s === trnsGray ? 0 : 255;
      } else if (colorType === 2) {
        const rS = sampleAt(rowOff, x * 3);
        const gS = sampleAt(rowOff, x * 3 + 1);
        const bS = sampleAt(rowOff, x * 3 + 2);
        out[outOff] = to8(rS);
        out[outOff + 1] = to8(gS);
        out[outOff + 2] = to8(bS);
        out[outOff + 3] = trnsRgb && rS === trnsRgb[0] && gS === trnsRgb[1] && bS === trnsRgb[2] ? 0 : 255;
      } else if (colorType === 4) {
        const gS = sampleAt(rowOff, x * 2);
        const aS = sampleAt(rowOff, x * 2 + 1);
        const g8 = to8(gS);
        out[outOff] = g8;
        out[outOff + 1] = g8;
        out[outOff + 2] = g8;
        out[outOff + 3] = to8(aS);
      } else if (colorType === 6) {
        const rS = sampleAt(rowOff, x * 4);
        const gS = sampleAt(rowOff, x * 4 + 1);
        const bS = sampleAt(rowOff, x * 4 + 2);
        const aS = sampleAt(rowOff, x * 4 + 3);
        out[outOff] = to8(rS);
        out[outOff + 1] = to8(gS);
        out[outOff + 2] = to8(bS);
        out[outOff + 3] = to8(aS);
      }
    }
  }

  return { width, height, bitDepth, colorType, interlace: 0, data: out };
}

function getPixel(img, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= img.width || y >= img.height) {
    throw new Error(`pixel (${x},${y}) out of bounds for ${img.width}x${img.height}`);
  }
  const off = (y * img.width + x) * 4;
  return [img.data[off], img.data[off + 1], img.data[off + 2], img.data[off + 3]];
}

// ---------------------------------------------------------------------------
// Minimal local PNG encoder helpers (for negative cases + synthetic image)
// ---------------------------------------------------------------------------
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'latin1');
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function buildIhdr({ width, height, bitDepth = 8, colorType = 2, compression = 0, filterMethod = 0, interlace = 0 }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = compression;
  ihdr[11] = filterMethod;
  ihdr[12] = interlace;
  return ihdr;
}

function encodePng({
  width,
  height,
  bitDepth = 8,
  colorType = 2,
  palette = null,
  trns = null,
  raw = null,
  compressed = null,
  interlace = 0,
  compression = 0,
  filterMethod = 0,
  includePalette = true,
  extraChunks = [],
}) {
  const parts = [PNG_SIGNATURE, pngChunk('IHDR', buildIhdr({ width, height, bitDepth, colorType, compression, filterMethod, interlace }))];
  if (palette && includePalette) parts.push(pngChunk('PLTE', palette));
  if (trns) parts.push(pngChunk('tRNS', trns));
  for (const extra of extraChunks) parts.push(extra);
  const idatData = compressed ?? deflateSync(raw);
  parts.push(pngChunk('IDAT', idatData));
  parts.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function makeRgb8Raw(width, height, pixel) {
  const rowBytes = width * 3;
  const raw = Buffer.alloc(height * (rowBytes + 1));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (rowBytes + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowOff + 1 + x * 3;
      raw[p] = pixel[0];
      raw[p + 1] = pixel[1];
      raw[p + 2] = pixel[2];
    }
  }
  return raw;
}

function flipChunkCrc(png, targetType) {
  const out = Buffer.from(png);
  let off = 8;
  while (off + 12 <= out.length) {
    const len = out.readUInt32BE(off);
    const type = out.toString('latin1', off + 4, off + 8);
    if (type === targetType) {
      out[off + 8 + len] ^= 0xff;
      return out;
    }
    off += 12 + len;
  }
  throw new Error(`chunk ${targetType} not found`);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function maxChannelDelta(a, b) {
  let delta = 0;
  for (let i = 0; i < 4; i++) delta = Math.max(delta, Math.abs(a[i] - b[i]));
  return delta;
}

function arraysEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function stripUrlQuery(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '[unparseable-url]';
  }
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h === '0:0:0:0:0:0:0:1';
}

function validateApiBase(rawBase, label) {
  let url;
  try {
    url = new URL(rawBase);
  } catch {
    throw new Error(`${label}: invalid RBAPK_IMAGE_API_BASE URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label}: unsupported API base protocol ${url.protocol}`);
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error(`${label}: refusing non-loopback http:// API base ${url.hostname}`);
  }
  return url;
}

function sanitizeSecretText(value) {
  let s = String(value ?? '');
  s = s.split(MOCK_SENTINEL).join('[redacted]');
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'AuthHeader=[redacted]');
  s = s.replace(/sk-[A-Za-z0-9_-]{16,}/g, '[redacted-key]');
  s = s.replace(/(https?:\/\/[^\s"'<>]+)\?[^\s"'<>]*/g, '$1?[redacted]');
  return s;
}

function usageText() {
  return [
    'Usage: node tools/verify/verify-image.mjs [options]',
    '',
    'Options:',
    '  --root <dir>         Repository root (default: scriptDir/../..)',
    '  --evidence <path>    Evidence JSON output path',
    '                       (default: /fast/scratch/rosebuttonapk/evidence/image-verify.json)',
    '  --fixtures <dir>     Image fixtures directory (default: <root>/fixtures/image)',
    '  --live-free          Also run the opt-in live free catalog GET (requires',
    '                       RBAPK_IMAGE_API_BASE + RBAPK_IMAGE_API_KEY; otherwise SKIP)',
    '  --paid               Enable the guarded paid generation path (requires --confirm-spend)',
    '  --confirm-spend      Explicit acknowledgement required together with --paid',
    '  --out-dir <dir>      Output directory for paid image + sidecar (must not be non-empty)',
    '  --help               Show this help',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    root: null,
    evidence: DEFAULT_EVIDENCE,
    fixtures: null,
    liveFree: false,
    paid: false,
    confirmSpend: false,
    outDir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--live-free') opts.liveFree = true;
    else if (arg === '--paid') opts.paid = true;
    else if (arg === '--confirm-spend') opts.confirmSpend = true;
    else if (arg === '--root' || arg === '--evidence' || arg === '--fixtures' || arg === '--out-dir') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
      i++;
      if (arg === '--root') opts.root = value;
      else if (arg === '--evidence') opts.evidence = value;
      else if (arg === '--fixtures') opts.fixtures = value;
      else opts.outDir = value;
    } else if (arg.startsWith('--root=')) opts.root = arg.slice(7);
    else if (arg.startsWith('--evidence=')) opts.evidence = arg.slice(11);
    else if (arg.startsWith('--fixtures=')) opts.fixtures = arg.slice(11);
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Evidence / check accumulator
// ---------------------------------------------------------------------------
function createEvidence({ root, mode }) {
  return {
    schema: 'rosebutton.verify.image.v1',
    generated_at: new Date().toISOString(),
    root,
    mode,
    ok: false,
    counts: { pass: 0, fail: 0, skip: 0 },
    checks: [],
    fixtures: [],
    pixel_parity: {},
    color_parity: {},
    mock_amr: { requests: 0, gets: 0, posts: 0 },
    secret_scan: { ok: false },
    paid: { enabled: false, submit_count: 0, post_count: 0, pricing_usd_low: PAID_PRICE_LOW_USD },
    limits: {
      max_pixels: MAX_PIXELS,
      fast_decode_limit_ms: FAST_DECODE_LIMIT_MS,
      center_tolerance: 32,
      independent_png_decoder: true,
    },
  };
}

const checks = [];

function addCheck(id, status, detail) {
  const cleanDetail = sanitizeSecretText(detail ?? '');
  checks.push({ id, status, detail: cleanDetail });
}

async function runCheck(id, fn) {
  try {
    const result = await fn();
    if (result && result.skip) {
      addCheck(id, 'SKIP', result.detail ?? 'skipped');
      return;
    }
    addCheck(id, 'PASS', result?.detail ?? 'ok');
  } catch (err) {
    addCheck(id, 'FAIL', err?.message ? err.message : String(err));
  }
}

// ---------------------------------------------------------------------------
// Offline checks
// ---------------------------------------------------------------------------
async function checkFixturesPresent({ fixturesDir, golden, evidence }) {
  const entries = [];
  const problems = [];

  for (const [name, expected] of Object.entries(golden.fixtures || {})) {
    const path = join(fixturesDir, name);
    const entry = { name, path, exists: false, bytes: null, sha256: null, ok: false };
    if (existsSync(path)) {
      const buf = readFileSync(path);
      entry.exists = true;
      entry.bytes = buf.length;
      entry.sha256 = sha256Hex(buf);
      entry.ok = entry.bytes === expected.bytes && entry.sha256 === expected.sha256;
      if (!entry.ok) {
        problems.push(`${name}: expected bytes=${expected.bytes} sha256=${expected.sha256}, got bytes=${entry.bytes} sha256=${entry.sha256}`);
      }
    } else {
      problems.push(`${name}: missing at ${path}`);
    }
    entries.push(entry);
  }

  const catalogPath = join(fixturesDir, 'catalog-flare.json');
  const catalogEntry = { name: 'catalog-flare.json', path: catalogPath, exists: false, bytes: null, sha256: null, ok: false };
  const CATALOG_EXPECTED = { bytes: 31514, sha256: 'fd88bb704a23616557f63478edc146b8e4fac2370df4c17418840f23d41d5b3f' };
  if (existsSync(catalogPath)) {
    const buf = readFileSync(catalogPath);
    catalogEntry.exists = true;
    catalogEntry.bytes = buf.length;
    catalogEntry.sha256 = sha256Hex(buf);
    catalogEntry.ok = buf.length === CATALOG_EXPECTED.bytes && catalogEntry.sha256 === CATALOG_EXPECTED.sha256;
    if (!catalogEntry.ok) {
      problems.push(`catalog-flare.json: expected bytes=${CATALOG_EXPECTED.bytes} sha256=${CATALOG_EXPECTED.sha256}, got bytes=${catalogEntry.bytes} sha256=${catalogEntry.sha256}`);
    }
  } else {
    problems.push(`catalog-flare.json: missing at ${catalogPath}`);
  }
  entries.push(catalogEntry);

  evidence.fixtures = entries;
  if (problems.length > 0) throw new Error(problems.join('; '));
  const goldenCount = Object.keys(golden.fixtures || {}).length;
  return { detail: `${goldenCount} golden fixtures + catalog-flare.json present with matching sha256/bytes (catalog bytes=${catalogEntry.bytes} sha256=${catalogEntry.sha256})` };
}

async function checkPngDecodeGolden({ fixturesDir, golden, evidence }) {
  const fixturesOut = [];
  const pointsOut = [];
  const problems = [];

  for (const [name, meta] of Object.entries(golden.fixtures || {})) {
    const path = join(fixturesDir, name);
    const buf = readFileSync(path);
    const result = {
      name,
      rejected: null,
      error: null,
      width: null,
      height: null,
      bit_depth: null,
      color_type: null,
      points_checked: 0,
      ok: false,
    };
    if (meta.reject) {
      try {
        decodePng(buf);
        problems.push(`${name}: expected rejection containing "${meta.reject}" but decode succeeded`);
      } catch (err) {
        result.error = err.message;
        if (String(err.message).toLowerCase().includes(String(meta.reject).toLowerCase())) {
          result.rejected = true;
          result.ok = true;
        } else {
          problems.push(`${name}: rejected with unexpected error "${err.message}" (wanted "${meta.reject}")`);
        }
      }
    } else {
      try {
        const img = decodePng(buf);
        result.width = img.width;
        result.height = img.height;
        result.bit_depth = img.bitDepth;
        result.color_type = img.colorType;
        let allOk = true;
        if (img.width !== meta.width || img.height !== meta.height || img.bitDepth !== meta.bit_depth || img.colorType !== meta.color_type) {
          allOk = false;
          problems.push(`${name}: header mismatch expected ${meta.width}x${meta.height} depth=${meta.bit_depth} color=${meta.color_type}, got ${img.width}x${img.height} depth=${img.bitDepth} color=${img.colorType}`);
        }
        for (const pt of meta.points || []) {
          const actual = getPixel(img, pt.x, pt.y);
          const pass = arraysEqual(actual, pt.rgba);
          pointsOut.push({ fixture: name, x: pt.x, y: pt.y, expected: pt.rgba, actual, ok: pass });
          result.points_checked++;
          if (!pass) {
            allOk = false;
            problems.push(`${name} (${pt.x},${pt.y}): expected rgba [${pt.rgba.join(',')}], got [${actual.join(',')}]`);
          }
        }
        result.ok = allOk;
      } catch (err) {
        result.error = err.message;
        problems.push(`${name}: decode failed: ${err.message}`);
      }
    }
    fixturesOut.push(result);
  }

  evidence.pixel_parity = { ...evidence.pixel_parity, golden_fixtures: fixturesOut, golden_points: pointsOut };
  if (problems.length > 0) throw new Error(problems.join('; '));
  const pointCount = pointsOut.length;
  const rejected = fixturesOut.filter((f) => f.rejected).map((f) => f.name);
  return { detail: `${fixturesOut.length} golden fixtures decoded exactly (${pointCount} points); rejected interlaced fixture(s): ${rejected.join(', ')}` };
}

async function checkPngNegativeCases({ evidence }) {
  const raw2x2 = makeRgb8Raw(2, 2, [10, 20, 30]);
  const valid2x2 = encodePng({ width: 2, height: 2, raw: raw2x2 });
  const compressed2x2 = deflateSync(raw2x2);
  const paletteRaw = Buffer.from([0, 0, 1, 0, 1, 1]);
  const badFilterRaw = Buffer.from(raw2x2);
  badFilterRaw[0] = 5;

  const oversizedIhdrPng = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', buildIhdr({ width: 8192, height: 4097, bitDepth: 8, colorType: 2 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  const cases = [
    {
      name: 'bad_crc',
      buffer: flipChunkCrc(valid2x2, 'IDAT'),
      pattern: /CRC/i,
    },
    {
      name: 'truncated_idat',
      buffer: encodePng({
        width: 2,
        height: 2,
        compressed: compressed2x2.subarray(0, Math.max(1, compressed2x2.length - 4)),
      }),
      pattern: /IDAT|zlib|inflate/i,
    },
    {
      name: 'trailing_byte_after_iend',
      buffer: Buffer.concat([valid2x2, Buffer.from([0x00])]),
      pattern: /trailing/i,
    },
    {
      name: 'missing_plte_for_color_type_3',
      buffer: encodePng({ width: 2, height: 2, bitDepth: 8, colorType: 3, raw: paletteRaw }),
      pattern: /PLTE/,
    },
    {
      name: 'bad_filter_byte_5',
      buffer: encodePng({ width: 2, height: 2, raw: badFilterRaw }),
      pattern: /filter/i,
    },
    {
      name: 'zero_width',
      buffer: encodePng({ width: 0, height: 1, raw: Buffer.from([0]) }),
      pattern: /width|zero/i,
    },
    {
      name: 'interlace_1',
      buffer: encodePng({ width: 1, height: 1, raw: Buffer.from([0, 1, 2, 3]), interlace: 1 }),
      pattern: /interlaced/i,
    },
    {
      name: 'oversized_over_max_pixels',
      buffer: oversizedIhdrPng,
      pattern: /MAX_PIXELS|pixel/i,
    },
  ];

  const results = [];
  const problems = [];
  for (const testCase of cases) {
    let rejected = false;
    let error = null;
    let patternOk = false;
    try {
      decodePng(testCase.buffer);
      problems.push(`${testCase.name}: malformed PNG was accepted`);
    } catch (err) {
      rejected = true;
      error = err.message;
      patternOk = testCase.pattern.test(error);
      if (!patternOk) problems.push(`${testCase.name}: error "${error}" did not match ${testCase.pattern}`);
    }
    results.push({ name: testCase.name, rejected, error, pattern: String(testCase.pattern), ok: rejected && patternOk });
  }

  evidence.pixel_parity = { ...evidence.pixel_parity, negative_cases: results };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `${results.length} malformed PNG cases rejected with meaningful errors (${results.map((r) => r.name).join(', ')})` };
}

async function checkSampleDecodeGolden({ root, golden, evidence }) {
  const sample = golden.sample;
  const path = join(root, sample.path);
  if (!existsSync(path)) {
    throw new Error(`sample asset missing at ${path}`);
  }
  const buf = readFileSync(path);
  const sha256 = sha256Hex(buf);
  if (buf.length !== sample.bytes || sha256 !== sample.sha256) {
    throw new Error(`sample.png sha256/bytes mismatch: expected bytes=${sample.bytes} sha256=${sample.sha256}, got bytes=${buf.length} sha256=${sha256}`);
  }
  const img = decodePng(buf);
  if (img.width !== sample.width || img.height !== sample.height || img.bitDepth !== sample.bit_depth || img.colorType !== sample.color_type) {
    throw new Error(`sample.png header mismatch: expected ${sample.width}x${sample.height} depth=${sample.bit_depth} color=${sample.color_type}, got ${img.width}x${img.height} depth=${img.bitDepth} color=${img.colorType}`);
  }
  const pointsOut = [];
  const problems = [];
  for (const pt of sample.points || []) {
    const actual = getPixel(img, pt.x, pt.y);
    const ok = arraysEqual(actual, pt.rgba);
    pointsOut.push({ fixture: 'sample.png', x: pt.x, y: pt.y, expected: pt.rgba, actual, ok });
    if (!ok) problems.push(`sample.png (${pt.x},${pt.y}): expected [${pt.rgba.join(',')}], got [${actual.join(',')}]`);
  }
  evidence.pixel_parity = {
    ...evidence.pixel_parity,
    sample: {
      path,
      bytes: buf.length,
      sha256,
      width: img.width,
      height: img.height,
      bit_depth: img.bitDepth,
      color_type: img.colorType,
      points: pointsOut,
      ok: problems.length === 0,
    },
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `sample.png ${img.width}x${img.height} RGB8 sha256 verified; ${pointsOut.length} golden points exact` };
}

async function checkColorParity({ root, golden, evidence }) {
  const colorIndexPath = join(root, 'app/src/main/assets/rosebuttonxxt/src/color/index.js');
  if (!existsSync(colorIndexPath)) {
    throw new Error(`color core missing at ${colorIndexPath}`);
  }
  const mod = await import(pathToFileURL(colorIndexPath).href);
  const problems = [];
  const expectedIds = golden.registry_ids;

  if (!Array.isArray(mod.registry) || mod.registry.length !== 43) {
    problems.push(`registry length expected 43, got ${Array.isArray(mod.registry) ? mod.registry.length : typeof mod.registry}`);
  }
  const registryIds = Array.isArray(mod.registry) ? mod.registry.map((r) => r.id) : [];
  if (!arraysEqual(registryIds, expectedIds)) {
    problems.push(`registry_ids order mismatch: got [${registryIds.join(',')}]`);
  }

  const colorResults = [];
  let rowAssertions = 0;
  for (const [key, entry] of Object.entries(golden.color_rows || {})) {
    const rows = mod.formatAll(mod.fromRgba8(...entry.rgba));
    const rowIds = rows.map((r) => r.id);
    const result = { key, rgba: entry.rgba, rows_checked: 0, rows: {}, ok: true };
    if (!arraysEqual(rowIds, expectedIds)) {
      result.ok = false;
      problems.push(`${key}: formatAll row id order does not match 43 registry_ids`);
    }
    for (const row of rows) {
      if (typeof row.id !== 'string' || typeof row.text !== 'string' || typeof row.inGamut !== 'boolean' || typeof row.mapped !== 'boolean') {
        result.ok = false;
        problems.push(`${key}: row ${row.id} missing id/text/inGamut/mapped fields`);
      }
      if (/NaN|Infinity/.test(row.text)) {
        result.ok = false;
        problems.push(`${key}: row ${row.id} text contains NaN/Infinity: ${row.text}`);
      }
    }
    for (const [rowId, expectedText] of Object.entries(entry.rows || {})) {
      const row = rows.find((r) => r.id === rowId);
      const actual = row ? row.text : null;
      const ok = actual === expectedText;
      result.rows[rowId] = { expected: expectedText, actual, ok };
      result.rows_checked++;
      rowAssertions++;
      if (!ok) {
        result.ok = false;
        problems.push(`${key}/${rowId}: expected "${expectedText}", got ${JSON.stringify(actual)}`);
      }
    }
    colorResults.push(result);
  }

  const parseResults = [];
  for (const c of golden.parse_cases || []) {
    const res = mod.parseColor(c.input);
    let ok = false;
    let actual = null;
    if (c.ok) {
      actual = { ok: res.ok, notation: res.notation };
      ok = res.ok === true && res.notation === c.notation;
    } else {
      actual = { ok: res.ok, error_kind: res.ok ? null : res.error?.kind };
      ok = res.ok === false && res.error?.kind === c.error_kind;
    }
    parseResults.push({ input: c.input, expected: c, actual, ok });
    if (!ok) problems.push(`parseColor(${JSON.stringify(c.input)}): expected ${JSON.stringify(c)}, got ${JSON.stringify(actual)}`);
  }

  let hex8Ok = false;
  let hex8Text = null;
  const parsedHex8 = mod.parseColor('#40924d80');
  if (parsedHex8.ok && parsedHex8.color) {
    const rows = mod.formatAll(parsedHex8.color);
    hex8Text = rows.find((r) => r.id === 'hex8')?.text ?? null;
    hex8Ok = hex8Text === '#40924d80';
  }
  if (!hex8Ok) problems.push(`#40924d80 hex8 expected "#40924d80", got ${JSON.stringify(hex8Text)}`);

  let alphaOk = false;
  const alphaRows = mod.formatAll(mod.fromRgba8(68, 85, 102, 128));
  const alphaRgb = (alphaRows.find((r) => r.id === 'rgb')?.text) ?? null;
  alphaOk = alphaRgb === 'rgb(68 85 102 / 0.502)' && alphaRgb.includes('0.502');
  if (!alphaOk) problems.push(`fromRgba8(68,85,102,128) rgb alpha expected 0.502, got ${JSON.stringify(alphaRgb)}`);

  evidence.color_parity = {
    color_core: colorIndexPath,
    registry_length: Array.isArray(mod.registry) ? mod.registry.length : null,
    registry_ids_match: arraysEqual(registryIds, expectedIds),
    rows_enumerated: colorResults.reduce((sum, r) => sum + (r.rows_checked > 0 ? 43 : 0), 0),
    row_assertions: rowAssertions,
    color_rows: colorResults,
    parse_cases: parseResults,
    hex8_roundtrip: { input: '#40924d80', text: hex8Text, ok: hex8Ok },
    alpha_128_text: alphaRgb,
    alpha_128_ok: alphaOk,
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `registry=43 exact order; ${colorResults.length} RGBA rows x 43 rows checked (${rowAssertions} golden text assertions); ${parseResults.length} parse cases; #40924d80 -> ${hex8Text}; alpha 128/255 -> ${alphaRgb}` };
}

async function checkXxtPngStraightAlpha({ root, golden, evidence }) {
  const decoderPath = join(root, 'app/src/main/assets/rosebuttonxxt/xxt-png.mjs');
  if (!existsSync(decoderPath)) throw new Error(`xxt PNG decoder missing at ${decoderPath}`);
  const mod = await import(pathToFileURL(decoderPath).href);
  if (typeof mod.decodePngStraight !== 'function') {
    throw new Error('xxt-png.mjs does not export decodePngStraight');
  }
  const fixturesDir = join(root, 'fixtures/image');
  const problems = [];
  const fixtures = [];
  let transparentChecked = 0;
  for (const [name, spec] of Object.entries(golden.fixtures || {})) {
    const file = join(fixturesDir, name);
    if (!existsSync(file)) {
      problems.push(`fixture missing: ${name}`);
      continue;
    }
    const bytes = new Uint8Array(readFileSync(file));
    if (spec.reject === 'interlaced') {
      const decoded = await mod.decodePngStraight(bytes);
      if (decoded !== null) problems.push(`${name}: interlaced PNG must return null for canvas fallback`);
      fixtures.push({ name, fallback: decoded === null, ok: decoded === null });
      continue;
    }
    const decoded = await mod.decodePngStraight(bytes, { maxPixels: 4 * 1024 * 1024 });
    if (!decoded) {
      problems.push(`${name}: decodePngStraight returned null`);
      fixtures.push({ name, ok: false });
      continue;
    }
    if (decoded.width !== spec.width || decoded.height !== spec.height) {
      problems.push(`${name}: decoded ${decoded.width}x${decoded.height}, expected ${spec.width}x${spec.height}`);
    }
    let checked = 0;
    let ok = true;
    for (const point of spec.points || []) {
      const off = (point.y * decoded.width + point.x) * 4;
      const got = [decoded.rgba[off], decoded.rgba[off + 1], decoded.rgba[off + 2], decoded.rgba[off + 3]];
      checked += 1;
      if (!arraysEqual(got, point.rgba)) {
        ok = false;
        problems.push(`${name} (${point.x},${point.y}): expected rgba[${point.rgba.join(',')}] got rgba[${got.join(',')}]`);
      }
      if (point.rgba[3] === 0) transparentChecked += 1;
    }
    fixtures.push({ name, width: decoded.width, height: decoded.height, points_checked: checked, ok });
  }
  if (golden.sample?.path && existsSync(join(root, golden.sample.path))) {
    const decoded = await mod.decodePngStraight(new Uint8Array(readFileSync(join(root, golden.sample.path))), { maxPixels: 4 * 1024 * 1024 });
    if (!decoded) {
      problems.push('sample.png: decodePngStraight returned null');
    } else {
      let checked = 0;
      let ok = true;
      for (const point of golden.sample.points || []) {
        const off = (point.y * decoded.width + point.x) * 4;
        const got = [decoded.rgba[off], decoded.rgba[off + 1], decoded.rgba[off + 2], decoded.rgba[off + 3]];
        checked += 1;
        if (!arraysEqual(got, point.rgba)) {
          ok = false;
          problems.push(`sample.png (${point.x},${point.y}): expected rgba[${point.rgba.join(',')}] got rgba[${got.join(',')}]`);
        }
      }
      fixtures.push({ name: 'sample.png', width: decoded.width, height: decoded.height, points_checked: checked, ok });
    }
  } else {
    problems.push('sample.png missing');
  }
  const negative = [];
  const rejects = async (label, fn) => {
    let error = null;
    try {
      await fn();
    } catch (err) {
      error = err;
    }
    if (!error) {
      problems.push(`${label}: expected rejection but decode succeeded`);
      negative.push({ label, rejected: false });
      return null;
    }
    negative.push({
      label,
      rejected: true,
      message: String(error.message || error).slice(0, 140),
      code: typeof error.code === 'string' ? error.code : null,
    });
    return error;
  };
  const smallRgba = readFileSync(join(fixturesDir, 'small-rgba.png'));
  await rejects('bad-crc', () => mod.decodePngStraight(new Uint8Array(flipChunkCrc(smallRgba, 'IDAT'))));
  await rejects('truncated', () => mod.decodePngStraight(new Uint8Array(smallRgba.subarray(0, smallRgba.length - 8))));
  const tooLarge = await rejects('maxPixels', () => mod.decodePngStraight(new Uint8Array(smallRgba), { maxPixels: 1 }));
  if (!tooLarge || tooLarge.code !== 'PNG_TOO_LARGE') problems.push('maxPixels rejection must carry code PNG_TOO_LARGE');
  const twoByTwoRaw = deflateSync(makeRgb8Raw(2, 2, [1, 2, 3]));
  const interlacedPng = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', buildIhdr({ width: 2, height: 2, bitDepth: 8, colorType: 2, interlace: 1 })),
    pngChunk('IDAT', twoByTwoRaw),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  const interlacedResult = await mod.decodePngStraight(new Uint8Array(interlacedPng));
  if (interlacedResult !== null) problems.push('interlaced PNG must return null for canvas fallback');
  const oversizedInterlaced = await rejects('oversized-interlaced', () => mod.decodePngStraight(new Uint8Array(interlacedPng), { maxPixels: 1 }));
  if (!oversizedInterlaced || oversizedInterlaced.code !== 'PNG_TOO_LARGE') {
    problems.push('oversized interlaced PNG must reject with PNG_TOO_LARGE before fallback');
  }
  const badInterlacePng = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', buildIhdr({ width: 2, height: 2, bitDepth: 8, colorType: 2, interlace: 2 })),
    pngChunk('IDAT', twoByTwoRaw),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await rejects('invalid-interlace', () => mod.decodePngStraight(new Uint8Array(badInterlacePng)));
  const trnsBeforePlte = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', buildIhdr({ width: 1, height: 1, bitDepth: 8, colorType: 2 })),
    pngChunk('tRNS', Buffer.from([0, 0, 0, 1, 0, 2])),
    pngChunk('PLTE', Buffer.from([1, 2, 3])),
    pngChunk('IDAT', deflateSync(makeRgb8Raw(1, 1, [1, 2, 3]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await rejects('trns-before-plte', () => mod.decodePngStraight(new Uint8Array(trnsBeforePlte)));
  const inflatedOverflow = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', buildIhdr({ width: 1, height: 1, bitDepth: 8, colorType: 2 })),
    pngChunk('IDAT', deflateSync(Buffer.alloc(64))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await rejects('inflated-overflow', () => mod.decodePngStraight(new Uint8Array(inflatedOverflow)));

  evidence.xxt_png_straight_alpha = {
    decoder: decoderPath,
    fixtures,
    transparent_points_checked: transparentChecked,
    negative_checks: negative,
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `straight-alpha PNG decode verified across ${fixtures.length} fixtures (${transparentChecked} transparent point(s), no canvas premultiply; interlaced falls back; ${negative.length} negative checks rejected)` };
}

async function checkSyntheticGeneratedContract({ golden, evidence }) {
  const spec = golden.synthetic_red;
  const size = spec.size;
  const rowBytes = size * 3;
  const raw = Buffer.alloc(size * (rowBytes + 1));
  // Fill every row with the synthesized "generated red" center color (filter 0).
  const baseRow = Buffer.alloc(rowBytes);
  for (let x = 0; x < size; x++) {
    baseRow[x * 3] = spec.center_rgba[0];
    baseRow[x * 3 + 1] = spec.center_rgba[1];
    baseRow[x * 3 + 2] = spec.center_rgba[2];
  }
  for (let y = 0; y < size; y++) {
    const off = y * (rowBytes + 1);
    raw[off] = 0;
    baseRow.copy(raw, off + 1);
  }
  const setPixel = (x, y, rgb) => {
    const p = y * (rowBytes + 1) + 1 + x * 3;
    raw[p] = rgb[0];
    raw[p + 1] = rgb[1];
    raw[p + 2] = rgb[2];
  };
  const varied = [
    { x: 0, y: 0, rgba: [10, 20, 30, 255] },
    { x: 100, y: 200, rgba: [120, 130, 140, 255] },
    { x: size - 1, y: size - 1, rgba: [200, 100, 50, 255] },
  ];
  for (const v of varied) setPixel(v.x, v.y, v.rgba);
  setPixel(spec.center[0], spec.center[1], spec.center_rgba);

  const png = encodePng({ width: size, height: size, bitDepth: 8, colorType: 2, raw });

  const decodeStart = performance.now();
  const img = decodePng(png);
  const decodeMs = performance.now() - decodeStart;

  const problems = [];
  if (img.width !== size || img.height !== size || img.bitDepth !== 8 || img.colorType !== 2) {
    problems.push(`synthetic header mismatch: got ${img.width}x${img.height} depth=${img.bitDepth} color=${img.colorType}`);
  }
  const centerActual = getPixel(img, spec.center[0], spec.center[1]);
  if (!arraysEqual(centerActual, spec.center_rgba)) {
    problems.push(`synthetic center mismatch: expected [${spec.center_rgba.join(',')}], got [${centerActual.join(',')}]`);
  }
  for (const v of varied) {
    const actual = getPixel(img, v.x, v.y);
    if (!arraysEqual(actual, v.rgba)) {
      problems.push(`synthetic varied pixel (${v.x},${v.y}) expected [${v.rgba.join(',')}], got [${actual.join(',')}]`);
    }
  }
  const target = [...spec.target_rgb, spec.target_alpha];
  const centerDelta = maxChannelDelta(centerActual, target);
  const tolerance = spec.tolerance;
  if (centerDelta !== spec.max_channel_delta || centerDelta > tolerance) {
    problems.push(`center maxChannelDelta expected ${spec.max_channel_delta} <= ${tolerance}, got ${centerDelta}`);
  }
  const rejectDelta = maxChannelDelta(spec.reject_rgba, target);
  if (rejectDelta !== 255 || !(rejectDelta > tolerance)) {
    problems.push(`reject maxChannelDelta expected 255 > ${tolerance}, got ${rejectDelta}`);
  }
  if (!(decodeMs < FAST_DECODE_LIMIT_MS)) {
    problems.push(`1024x1024 decode took ${decodeMs.toFixed(1)}ms, exceeding ${FAST_DECODE_LIMIT_MS}ms`);
  }

  evidence.pixel_parity = {
    ...evidence.pixel_parity,
    synthetic: {
      size,
      png_bytes: png.length,
      width: img.width,
      height: img.height,
      center: spec.center,
      center_expected_rgba: spec.center_rgba,
      center_actual_rgba: centerActual,
      target_rgba: target,
      center_max_channel_delta: centerDelta,
      tolerance,
      reject_rgba: spec.reject_rgba,
      reject_max_channel_delta: rejectDelta,
      decode_ms: Number(decodeMs.toFixed(2)),
      fast_limit_ms: FAST_DECODE_LIMIT_MS,
      varied_pixels: varied,
      ok: problems.length === 0,
    },
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `1024x1024 RGB8 PNG encoded+decoded in ${decodeMs.toFixed(1)}ms (<${FAST_DECODE_LIMIT_MS}ms); center=[${centerActual.join(',')}] delta=${centerDelta}<=${tolerance}; reject delta=${rejectDelta}>${tolerance}` };
}

async function checkMockAmr({ fixturesDir, evidence }) {
  const catalogPath = join(fixturesDir, 'catalog-flare.json');
  if (!existsSync(catalogPath)) throw new Error(`catalog-flare.json missing at ${catalogPath}`);
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const props = catalog?.input_schema?.properties || {};
  const problems = [];

  if (catalog.model !== 'gpt-image-2.6-flare') problems.push(`model expected gpt-image-2.6-flare, got ${catalog.model}`);
  if (catalog.kind !== 'image') problems.push(`kind expected image, got ${catalog.kind}`);

  const outputBranches = props.output?.oneOf;
  const pairs = Array.isArray(outputBranches)
    ? outputBranches.map((b) => `${b?.properties?.aspect_ratio?.const}+${b?.properties?.resolution?.const}`)
    : [];
  if (!Array.isArray(outputBranches) || outputBranches.length !== 15) {
    problems.push(`output.oneOf expected 15 pairs, got ${Array.isArray(outputBranches) ? outputBranches.length : typeof outputBranches}`);
  }
  if (new Set(pairs).size !== 15) problems.push(`output.oneOf has duplicate aspect/resolution pairs (${new Set(pairs).size} unique)`);
  if (!pairs.includes('1:1+1K')) problems.push('output.oneOf missing legal pair 1:1+1K');

  if (!Array.isArray(props.quality?.enum) || !props.quality.enum.includes('low')) problems.push('quality enum missing low');
  if (props.quality?.default !== 'low') problems.push(`quality default expected low, got ${props.quality?.default}`);
  if (!Array.isArray(props.output_format?.enum) || !props.output_format.enum.includes('png')) problems.push('output_format enum missing png');
  if (props.output_format?.default !== 'png') problems.push(`output_format default expected png, got ${props.output_format?.default}`);
  if (!Array.isArray(props.size?.enum) || props.size.enum.length === 0) problems.push('size enum missing');
  if (!props.size?.enum?.includes('1K')) problems.push('size enum missing 1K');

  const lowTier = Array.isArray(catalog?.pricing?.tiers)
    ? catalog.pricing.tiers.find((t) => t?.label === 'low')
    : null;
  if (!lowTier || lowTier.rate_usd !== PAID_PRICE_LOW_USD) {
    problems.push(`pricing low tier expected ${PAID_PRICE_LOW_USD}, got ${lowTier ? lowTier.rate_usd : 'missing'}`);
  }

  const route = 'POST /api/v1/media/images/generations';
  const routeExists = Array.isArray(catalog.endpoints)
    && catalog.endpoints.some((e) => e?.method === 'POST' && e?.path === '/api/v1/media/images/generations');
  if (!routeExists) problems.push(`catalog endpoints missing ${route}`);

  const baseBody = {
    model: 'gpt-image-2.6-flare',
    prompt: 'A solid pure red image (#FF0000), flat uniform, no gradients, no texture, no text.',
    output: { aspect_ratio: '1:1', resolution: '1K' },
    quality: 'low',
    output_format: 'png',
  };
  const dryRun = (body) => ({ route, body, dry_run: true });
  const dryRunResults = [];
  const recordDryRun = (name, body, checkFn) => {
    const decision = validateImageRequest(catalog, body);
    const ok = checkFn(decision);
    dryRunResults.push({ name, ok, decision });
    if (!ok) problems.push(`dry-run ${name}: unexpected validation result ${JSON.stringify(decision)}`);
  };
  recordDryRun('legal_1:1_1K', dryRun(baseBody).body, (d) => d.ok === true);
  recordDryRun('illegal_pair_5:7_1K', { ...baseBody, output: { aspect_ratio: '5:7', resolution: '1K' } }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments' && d.error.message.includes('unsupported image aspect ratio and resolution pair'));
  recordDryRun('size_and_output_together', { ...baseBody, size: '1K' }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments' && /size/.test(d.error.message) && /output/.test(d.error.message));
  recordDryRun('unpublished_seed', { ...baseBody, seed: 42 }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments' && /seed/.test(d.error.message));
  recordDryRun('quality_not_in_enum', { ...baseBody, quality: 'ultra' }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments' && /quality/.test(d.error.message));
  recordDryRun('n_2_allowed', { ...baseBody, n: 2 }, (d) => d.ok === true);
  recordDryRun('n_10_allowed', { ...baseBody, n: 10 }, (d) => d.ok === true);
  recordDryRun('n_0_rejected', { ...baseBody, n: 0 }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments');
  recordDryRun('n_11_rejected', { ...baseBody, n: 11 }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments');
  recordDryRun('n_non_integer_rejected', { ...baseBody, n: 1.5 }, (d) => d.ok === false && d.error?.kind === 'invalid_arguments');

  const state = { requests: 0, gets: 0, posts: 0, other: 0, postViolations: [] };
  const server = createServer((req, res) => {
    state.requests++;
    req.resume();
    if (req.method === 'POST') {
      state.posts++;
      state.postViolations.push(req.url || '');
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { kind: 'method_not_allowed', message: 'POST is forbidden on the mock catalog' } }));
      return;
    }
    const pathname = (req.url || '').split('?')[0];
    if (req.method === 'GET' && pathname === '/api/v1/media/models') {
      state.gets++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [catalog] }));
      return;
    }
    state.other++;
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { kind: 'not_found' } }));
  });

  let tokenEchoed = false;
  let status = null;
  let bodyHasModel = false;
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : null;
    if (!port) throw new Error('mock AMR server failed to bind an ephemeral port');
    const mockUrl = `http://127.0.0.1:${port}/api/v1/media/models?expand=schema&include_audio=false`;
    const response = await fetch(mockUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${MOCK_SENTINEL}` },
    });
    status = response.status;
    const text = await response.text();
    tokenEchoed = text.includes(MOCK_SENTINEL) || /Bearer/i.test(text);
    try {
      const parsed = JSON.parse(text);
      bodyHasModel = Array.isArray(parsed?.models) && parsed.models.some((m) => m?.model === 'gpt-image-2.6-flare');
    } catch {
      bodyHasModel = false;
    }
  } finally {
    await new Promise((resolveClose) => {
      server.close(() => resolveClose());
      server.closeAllConnections?.();
    });
  }

  if (status !== 200) problems.push(`mock catalog GET expected HTTP 200, got ${status}`);
  if (!bodyHasModel) problems.push('mock catalog response missing gpt-image-2.6-flare');
  if (tokenEchoed) problems.push('mock catalog response echoed the dummy token or authorization header');
  if (state.gets < 1) problems.push(`mock GET count expected >=1, got ${state.gets}`);
  if (state.posts !== 0) problems.push(`mock POST count expected 0, got ${state.posts}`);
  if (state.postViolations.length > 0) problems.push(`mock recorded POST violations: ${state.postViolations.length}`);

  evidence.mock_amr = { requests: state.requests, gets: state.gets, posts: state.posts };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `catalog gpt-image-2.6-flare validated (15 aspect/resolution pairs, quality low default, png default, pricing low $0.008704, size enum, route ${route}); ${dryRunResults.length} dry-run validator cases passed; loopback GET status=200 GETs=${state.gets} POSTs=${state.posts} token_echoed=false` };
}

function validateImageRequest(catalog, body) {
  const schema = catalog?.input_schema || {};
  const props = schema.properties || {};
  const invalid = (message) => ({ ok: false, error: { kind: 'invalid_arguments', message } });

  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('request body must be an object');
  for (const key of Object.keys(body)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) {
      return invalid(`unpublished option key ${JSON.stringify(key)} is not supported by ${catalog.model}`);
    }
  }
  for (const required of schema.required || []) {
    if (!Object.prototype.hasOwnProperty.call(body, required)) return invalid(`missing required field ${required}`);
  }
  if (body.model !== props.model?.const) return invalid(`model must be ${props.model?.const}`);
  if (typeof body.prompt !== 'string' || body.prompt.length < (props.prompt?.minLength ?? 1)) {
    return invalid('prompt must be a non-empty string');
  }
  if ('size' in body && 'output' in body) {
    return invalid('size and output cannot be used together');
  }
  if ('size' in body && !(props.size?.enum || []).includes(body.size)) {
    return invalid(`unsupported size ${JSON.stringify(body.size)}`);
  }
  if ('quality' in body && !(props.quality?.enum || []).includes(body.quality)) {
    return invalid(`quality ${JSON.stringify(body.quality)} is not in the published enum`);
  }
  if ('output_format' in body && !(props.output_format?.enum || []).includes(body.output_format)) {
    return invalid(`output_format ${JSON.stringify(body.output_format)} is not in the published enum`);
  }
  if ('n' in body) {
    const n = body.n;
    if (!Number.isInteger(n) || n < props.n.minimum || n > props.n.maximum) {
      return invalid(`n must be an integer between ${props.n.minimum} and ${props.n.maximum}`);
    }
  }
  if ('output' in body) {
    const out = body.output;
    if (!out || typeof out !== 'object' || Array.isArray(out)) return invalid('output must be an object');
    for (const key of Object.keys(out)) {
      if (key !== 'aspect_ratio' && key !== 'resolution') {
        return invalid(`unpublished option key output.${key} is not supported`);
      }
    }
    if (typeof out.aspect_ratio !== 'string' || typeof out.resolution !== 'string') {
      return invalid('output requires aspect_ratio and resolution');
    }
    const allowed = new Set(
      (props.output?.oneOf || []).map((branch) => `${branch?.properties?.aspect_ratio?.const}/${branch?.properties?.resolution?.const}`),
    );
    if (!allowed.has(`${out.aspect_ratio}/${out.resolution}`)) {
      return invalid(`unsupported image aspect ratio and resolution pair ${out.aspect_ratio} @ ${out.resolution}`);
    }
  }
  for (const key of ['background', 'complexity', 'moderation']) {
    if (key in body && !(props[key]?.enum || []).includes(body[key])) {
      return invalid(`${key} ${JSON.stringify(body[key])} is not in the published enum`);
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Optional modes: live-free catalog GET + guarded paid generation
// ---------------------------------------------------------------------------
function findModelInCatalogResponse(json, modelId) {
  const checkList = (list) => Array.isArray(list) && list.some((item) => item && (item.model === modelId || item.id === modelId));
  if (checkList(json?.models)) return true;
  if (checkList(json?.data)) return true;
  try {
    return JSON.stringify(json).includes(modelId);
  } catch {
    return false;
  }
}

async function checkLiveFree() {
  const base = process.env.RBAPK_IMAGE_API_BASE;
  const key = process.env.RBAPK_IMAGE_API_KEY;
  if (!base || !key) {
    return { skip: true, detail: 'live-free skipped: RBAPK_IMAGE_API_BASE and RBAPK_IMAGE_API_KEY must both be set' };
  }
  validateApiBase(base, 'live-free');
  const url = `${base.replace(/\/+$/, '')}/models?expand=schema&include_audio=false`;
  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new Error(`live-free GET /models request failed: ${err?.message || 'network error'}`);
  }
  if (res.status !== 200) throw new Error(`live-free GET /models returned HTTP ${res.status}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('live-free GET /models returned invalid JSON');
  }
  if (!findModelInCatalogResponse(json, 'gpt-image-2.6-flare')) {
    throw new Error('live-free GET /models did not contain model gpt-image-2.6-flare');
  }
  return { detail: 'GET /models?expand=schema&include_audio=false returned HTTP 200 JSON containing model gpt-image-2.6-flare; no POST performed' };
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function extractTaskId(payload) {
  const candidates = [
    payload?.task_id,
    payload?.taskId,
    payload?.id,
    payload?.data?.task_id,
    payload?.data?.taskId,
    payload?.data?.id,
    payload?.result?.task_id,
    payload?.result?.taskId,
    payload?.result?.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate);
  }
  return null;
}

function extractFirstAssetUrl(payload) {
  const candidates = [];
  const pushMaybe = (value) => {
    if (typeof value === 'string') candidates.push(value);
    else if (value && typeof value === 'object') {
      for (const key of ['url', 'image_url', 'asset_url', 'uri', 'download_url']) {
        if (typeof value[key] === 'string') candidates.push(value[key]);
      }
    }
  };
  const containers = [
    payload?.assets,
    payload?.urls,
    payload?.images,
    payload?.output,
    payload?.data,
    payload?.result,
    payload?.result?.assets,
    payload?.result?.urls,
    payload?.result?.images,
    payload?.result?.output,
    payload?.result?.data,
    payload?.data?.assets,
    payload?.data?.urls,
  ];
  for (const container of containers) {
    if (Array.isArray(container)) for (const item of container) pushMaybe(item);
    else pushMaybe(container);
  }
  for (const key of ['url', 'image_url', 'asset_url']) {
    if (typeof payload?.[key] === 'string') candidates.push(payload[key]);
  }
  for (const candidate of candidates) {
    if (/^https?:\/\//i.test(candidate)) return candidate;
  }
  const seen = new Set();
  const walk = (value) => {
    if (typeof value === 'string') return /^https?:\/\//i.test(value) ? value : null;
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = walk(item);
        if (found) return found;
      }
      return null;
    }
    for (const nested of Object.values(value)) {
      const found = walk(nested);
      if (found) return found;
    }
    return null;
  };
  return walk(payload);
}

async function executePaidGeneration({ opts, evidence, base, key }) {
  validateApiBase(base, 'paid');
  const baseUrl = base.replace(/\/+$/, '');
  const outDir = opts.outDir
    ? resolve(opts.outDir)
    : `/fast/scratch/rosebuttonapk/tmp/verify-image/paid-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  if (existsSync(outDir)) {
    const st = statSync(outDir);
    if (!st.isDirectory()) throw new Error('paid out-dir exists and is not a directory');
    if (readdirSync(outDir).length > 0) throw new Error('paid out-dir exists and is not empty');
  } else {
    mkdirSync(outDir, { recursive: true });
  }

  evidence.paid = {
    enabled: true,
    submit_count: 0,
    post_count: 0,
    pricing_usd_low: PAID_PRICE_LOW_USD,
    out_dir: outDir,
  };

  const payload = {
    model: 'gpt-image-2.6-flare',
    prompt: 'A solid pure red image (#FF0000), flat uniform, no gradients, no texture, no text.',
    output: { aspect_ratio: '1:1', resolution: '1K' },
    quality: 'low',
    output_format: 'png',
  };

  // Exactly one submit POST; never retried.
  evidence.paid.post_count = 1;
  evidence.paid.submit_count = 1;
  let submitRes;
  try {
    submitRes = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000),
    });
  } catch (err) {
    throw new Error(`paid submit request failed: ${err?.message || 'network error'}`);
  }
  if (!submitRes.ok) throw new Error(`paid submit failed with HTTP ${submitRes.status}`);
  let submitJson;
  try {
    submitJson = await submitRes.json();
  } catch {
    throw new Error('paid submit returned invalid JSON');
  }
  const taskId = extractTaskId(submitJson);
  if (!taskId) throw new Error('paid submit response missing task id');
  evidence.paid.task_id = taskId;

  // Poll task every 3s up to 240s; never retry the submit.
  const deadline = Date.now() + 240000;
  let taskJson = null;
  let taskStatus = '';
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('paid generation timed out after 240s');
    let pollRes;
    try {
      pollRes = await fetch(`${baseUrl}/images/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(Math.min(30000, Math.max(1000, remaining))),
      });
    } catch (err) {
      throw new Error(`paid task poll request failed: ${err?.message || 'network error'}`);
    }
    if (!pollRes.ok) throw new Error(`paid task poll failed with HTTP ${pollRes.status}`);
    try {
      taskJson = await pollRes.json();
    } catch {
      throw new Error('paid task poll returned invalid JSON');
    }
    taskStatus = String(taskJson?.status ?? taskJson?.state ?? taskJson?.data?.status ?? taskJson?.result?.status ?? '').toLowerCase();
    if (['succeeded', 'success', 'completed', 'complete', 'done'].includes(taskStatus)) break;
    if (['failed', 'error', 'canceled', 'cancelled', 'rejected'].includes(taskStatus)) {
      throw new Error(`paid task failed with status ${taskStatus}`);
    }
    if (deadline - Date.now() <= 3000) throw new Error('paid generation timed out after 240s');
    await sleep(3000);
  }

  const assetUrl = extractFirstAssetUrl(taskJson);
  if (!assetUrl) throw new Error('paid task succeeded without an asset URL');
  validateApiBase(assetUrl, 'paid asset');
  const strippedAssetUrl = stripUrlQuery(assetUrl);

  // Download the first asset URL WITHOUT any Authorization header.
  let downloadRes;
  try {
    downloadRes = await fetch(assetUrl, { method: 'GET' });
  } catch (err) {
    const msg = sanitizeSecretText(err?.message || 'network error').replace(/https?:\/\/[^\s]+/g, '[asset-url]');
    throw new Error(`paid asset download request failed: ${msg}`);
  }
  if (!downloadRes.ok) throw new Error(`paid asset download failed with HTTP ${downloadRes.status}`);
  const imageBuf = Buffer.from(await downloadRes.arrayBuffer());

  const img = decodePng(imageBuf);
  if (img.width <= 512 || img.height <= 512) {
    throw new Error(`paid image dimensions ${img.width}x${img.height} do not contain center (512,512)`);
  }
  const center = getPixel(img, 512, 512);
  const target = [255, 0, 0, 255];
  const delta = maxChannelDelta(center, target);
  const tolerance = 32;
  const centerOk = delta <= tolerance;

  const imagePath = join(outDir, 'image.png');
  const sidecarPath = join(outDir, 'sidecar.json');
  writeFileSync(imagePath, imageBuf);
  const sidecar = {
    schema: 'rosebutton.verify.image.paid.v1',
    created_at: new Date().toISOString(),
    model: payload.model,
    request_body: payload,
    task_id: taskId,
    task_status: taskStatus,
    asset_url: strippedAssetUrl,
    image_path: imagePath,
    sha256: sha256Hex(imageBuf),
    bytes: imageBuf.length,
    width: img.width,
    height: img.height,
    bit_depth: img.bitDepth,
    color_type: img.colorType,
    center: {
      x: 512,
      y: 512,
      target_rgba: target,
      measured_rgba: center,
      max_channel_delta: delta,
      tolerance,
      ok: centerOk,
    },
    pricing_usd_low: PAID_PRICE_LOW_USD,
    submit_count: 1,
    post_count: 1,
  };
  writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2) + '\n', 'utf8');

  evidence.paid = {
    ...evidence.paid,
    image_path: imagePath,
    sidecar_path: sidecarPath,
    asset_url: strippedAssetUrl,
    sha256: sidecar.sha256,
    bytes: sidecar.bytes,
    width: img.width,
    height: img.height,
    center: sidecar.center,
  };

  if (!centerOk) {
    throw new Error(`paid center (512,512) max channel delta ${delta} exceeds tolerance ${tolerance} (measured rgba [${center.join(',')}])`);
  }
  return `generated PNG ${img.width}x${img.height} decoded independently; center (512,512) rgba=[${center.join(',')}] delta=${delta}<=${tolerance}; submit_count=1 post_count=1 post_attempts=1 pricing_low=$0.008704; image+sidecar saved under out-dir (signed URL query stripped)`;
}

async function checkPaidMode({ opts, evidence }) {
  if (process.env.RBAPK_PAID_IMAGE !== '1') {
    evidence.paid = {
      enabled: false,
      submit_count: 0,
      post_count: 0,
      pricing_usd_low: PAID_PRICE_LOW_USD,
      reason: 'RBAPK_PAID_IMAGE=1 not set',
    };
    return { skip: true, detail: 'paid generation disabled: requires RBAPK_PAID_IMAGE=1' };
  }
  const base = process.env.RBAPK_IMAGE_API_BASE;
  const key = process.env.RBAPK_IMAGE_API_KEY;
  if (!base || !key) {
    evidence.paid = {
      enabled: true,
      submit_count: 0,
      post_count: 0,
      pricing_usd_low: PAID_PRICE_LOW_USD,
      reason: 'RBAPK_IMAGE_API_BASE or RBAPK_IMAGE_API_KEY missing',
    };
    return { skip: true, detail: 'paid generation skipped: RBAPK_IMAGE_API_BASE and RBAPK_IMAGE_API_KEY required' };
  }
  const detail = await executePaidGeneration({ opts, evidence, base, key });
  return { detail };
}

// ---------------------------------------------------------------------------
// Secret scan + main
// ---------------------------------------------------------------------------
function scanEvidenceSecrets(evidence) {
  const json = JSON.stringify(evidence);
  const findings = [];
  if (json.includes(MOCK_SENTINEL)) findings.push('sentinel_token');
  if (json.includes('Bearer ')) findings.push('authorization_marker');
  if (/sk-[A-Za-z0-9_-]{16,}/.test(json)) findings.push('api_key_pattern');
  const sourceMarkers = [
    'Public surface of the color core',
    'import { isInGamut',
    'isInGamut(color, gamut)',
    'export function parseColor',
    'recommended_capabilities',
    'llm_description',
  ];
  if (sourceMarkers.some((marker) => json.includes(marker))) findings.push('source_file_content');
  return { ok: findings.length === 0, findings };
}

function syncEvidenceCounts(evidence) {
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const check of checks) {
    if (check.status === 'PASS') counts.pass++;
    else if (check.status === 'FAIL') counts.fail++;
    else counts.skip++;
  }
  evidence.checks = checks.map((check) => ({ id: check.id, status: check.status, detail: check.detail }));
  evidence.counts = counts;
  evidence.ok = counts.fail === 0;
  return counts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(usageText());
    return 2;
  }
  if (opts.help) {
    console.log(usageText());
    return 0;
  }
  if (opts.paid && !opts.confirmSpend) {
    console.error('Refusing paid mode without --confirm-spend.');
    console.error(usageText());
    return 2;
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(opts.root ?? resolve(scriptDir, '../..'));
  const fixturesDir = opts.fixtures ? resolve(opts.fixtures) : join(root, 'fixtures/image');
  const evidencePath = resolve(opts.evidence);
  const mode = opts.paid ? 'paid' : opts.liveFree ? 'live-free' : 'offline';
  const evidence = createEvidence({ root, mode });
  checks.length = 0;

  let golden = null;
  const goldenPath = join(fixturesDir, 'golden.json');
  try {
    if (!existsSync(goldenPath)) throw new Error(`golden.json missing at ${goldenPath}`);
    golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
    evidence.limits.center_tolerance = golden?.synthetic_red?.tolerance ?? 32;
  } catch (err) {
    addCheck('fixturesPresent', 'FAIL', `cannot load golden.json: ${err.message}`);
  }

  if (golden) {
    await runCheck('fixturesPresent', () => checkFixturesPresent({ fixturesDir, golden, evidence }));
    await runCheck('pngDecodeGolden', () => checkPngDecodeGolden({ fixturesDir, golden, evidence }));
  } else {
    addCheck('pngDecodeGolden', 'FAIL', 'golden.json unavailable');
  }
  await runCheck('pngNegativeCases', () => checkPngNegativeCases({ evidence }));
  if (golden) {
    await runCheck('sampleDecodeGolden', () => checkSampleDecodeGolden({ root, golden, evidence }));
    await runCheck('colorParity', () => checkColorParity({ root, golden, evidence }));
    await runCheck('xxtPngStraightAlpha', () => checkXxtPngStraightAlpha({ root, golden, evidence }));
    await runCheck('syntheticGeneratedContract', () => checkSyntheticGeneratedContract({ golden, evidence }));
  } else {
    addCheck('sampleDecodeGolden', 'FAIL', 'golden.json unavailable');
    addCheck('colorParity', 'FAIL', 'golden.json unavailable');
    addCheck('xxtPngStraightAlpha', 'FAIL', 'golden.json unavailable');
    addCheck('syntheticGeneratedContract', 'FAIL', 'golden.json unavailable');
  }
  await runCheck('mockAmr', () => checkMockAmr({ fixturesDir, evidence }));

  if (opts.liveFree) await runCheck('liveFree', () => checkLiveFree());
  if (opts.paid) await runCheck('paid', () => checkPaidMode({ opts, evidence }));

  // Secret scan runs over the evidence payload assembled so far, then the
  // secretScan check itself is appended; re-scan the final payload as a guard.
  evidence.secret_scan = { ok: false };
  syncEvidenceCounts(evidence);
  let scan = scanEvidenceSecrets(evidence);
  addCheck(
    'secretScan',
    scan.ok ? 'PASS' : 'FAIL',
    scan.ok
      ? 'evidence JSON free of dummy token, authorization header marker, and API key patterns; source files not logged'
      : `forbidden evidence content detected: ${scan.findings.join(', ')}`,
  );
  evidence.secret_scan = { ok: scan.ok, source_contents_logged: false, patterns_checked: 4 };
  syncEvidenceCounts(evidence);
  const finalScan = scanEvidenceSecrets(evidence);
  if (!finalScan.ok) {
    evidence.secret_scan.ok = false;
    const secretCheck = checks.find((c) => c.id === 'secretScan');
    if (secretCheck) {
      secretCheck.status = 'FAIL';
      secretCheck.detail = `forbidden evidence content detected: ${finalScan.findings.join(', ')}`;
    }
    syncEvidenceCounts(evidence);
  }

  mkdirSync(dirname(evidencePath), { recursive: true });
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n', 'utf8');

  for (const check of evidence.checks) {
    console.log(`${check.status} ${check.id}: ${check.detail}`);
  }
  console.log(`evidence: ${evidencePath}`);
  console.log(`RESULT: ${evidence.ok ? 'PASS' : 'FAIL'} (${evidence.counts.pass} pass, ${evidence.counts.fail} fail, ${evidence.counts.skip} skip)`);
  return evidence.ok ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(`verify-image fatal: ${sanitizeSecretText(err?.message || err)}`);
    process.exitCode = 1;
  });
