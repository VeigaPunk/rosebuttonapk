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
const DEFAULT_EVIDENCE = '/fast/scratch/rbx-r4/evidence/image-verify.json';
const MOCK_SENTINEL = 'test-sentinel-token-verify-image';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const RIFF_MAGIC = Buffer.from('RIFF', 'latin1');
const WEBP_MAGIC = Buffer.from('WEBP', 'latin1');
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const SIDECAR_MAX_BYTES = 256 * 1024;
const SIDECAR_SECRET_KEY = /^(?:authorization|proxy-authorization|api[_-]?key|access[_-]?token|token|bearer|secret|key|password|credential|signed[_-]?url|signature)$/i;
const SIDECAR_SECRET_VALUE_PATTERNS = [
  { label: 'bearer_token', regex: /\bbearer\s+\S+/i },
  { label: 'op_uri', regex: /\bop:\/\//i },
  { label: 'api_key_pattern', regex: /\bsk-[A-Za-z0-9_-]{16,}/i },
  { label: 'signed_url_query', regex: /https?:\/\/[^\s]+\?[^\s]+/i },
];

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

// ---------------------------------------------------------------------------
// Magic sniffing + strict JPEG/WebP header parsers (zero deps)
// ---------------------------------------------------------------------------
function sniffImageFormat(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf.length >= 12
    && buf.subarray(0, 4).equals(RIFF_MAGIC)
    && buf.subarray(8, 12).equals(WEBP_MAGIC)
  ) return 'webp';
  return null;
}

function mimeForImageFormat(format) {
  if (format === 'png') return 'image/png';
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return null;
}

function assertPixelLimit(kind, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`${kind} invalid dimensions: zero width or height (${width}x${height})`);
  }
  if (width > MAX_PIXELS / height) {
    throw new Error(`${kind} image ${width}x${height} exceeds MAX_PIXELS (${MAX_PIXELS})`);
  }
}

function parseJpegHeader(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('JPEG bad SOI/magic');
  }
  let offset = 2;
  let sof = null;
  let sawSos = false;
  let sawEoi = false;
  let inScan = false;

  const readSegmentLength = (label) => {
    if (offset + 2 > buf.length) {
      throw new Error(`JPEG truncated ${label} length at offset ${offset}`);
    }
    const len = buf.readUInt16BE(offset);
    if (len < 2) {
      throw new Error(`JPEG malformed ${label} segment length ${len} at offset ${offset}`);
    }
    if (offset + len > buf.length) {
      throw new Error(`JPEG truncated ${label} segment: declares ${len} bytes at offset ${offset}, buffer has ${buf.length - offset}`);
    }
    return len;
  };

  while (offset < buf.length) {
    if (inScan) {
      let next = offset;
      while (next < buf.length) {
        if (buf[next] !== 0xff) {
          next++;
          continue;
        }
        let k = next + 1;
        while (k < buf.length && buf[k] === 0xff) k++;
        if (k >= buf.length) {
          throw new Error('JPEG truncated entropy scan: dangling 0xFF marker prefix');
        }
        const m = buf[k];
        if (m === 0x00) {
          next = k + 1;
          continue;
        }
        if (m >= 0xd0 && m <= 0xd7) {
          next = k + 1;
          continue;
        }
        if (m === 0xd9) {
          sawEoi = true;
          offset = k + 1;
          inScan = false;
          break;
        }
        offset = next;
        inScan = false;
        break;
      }
      if (sawEoi) break;
      if (inScan) throw new Error('JPEG truncated entropy scan: missing EOI');
      continue;
    }

    if (buf[offset] !== 0xff) {
      throw new Error(`JPEG malformed: expected marker prefix 0xFF at offset ${offset}`);
    }
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) throw new Error('JPEG truncated: dangling 0xFF marker prefix');
    const marker = buf[offset++];
    if (marker === 0x00) throw new Error('JPEG malformed: stuffed 0x00 outside scan data');
    if (marker === 0xd8) throw new Error('JPEG duplicate SOI marker');
    if (marker === 0xd9) {
      if (!sof) throw new Error('JPEG missing SOF marker before EOI');
      sawEoi = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (marker === 0xda) {
      if (!sof) throw new Error('JPEG SOS marker appears before SOF (missing SOF)');
      const len = readSegmentLength('SOS');
      if (len < 6) throw new Error(`JPEG malformed SOS segment length ${len}`);
      const ns = buf[offset + 2];
      if (ns < 1 || ns > 4) throw new Error(`JPEG malformed SOS component count ${ns}`);
      if (len !== 6 + 2 * ns) {
        throw new Error(`JPEG malformed SOS segment length ${len} for ${ns} component(s)`);
      }
      offset += len;
      sawSos = true;
      inScan = true;
      continue;
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (sawSos) throw new Error('JPEG SOF marker appears after SOS');
      if (sof) throw new Error('JPEG duplicate SOF marker');
      const len = readSegmentLength('SOF');
      if (len < 8) throw new Error(`JPEG malformed SOF segment length ${len}`);
      const precision = buf[offset + 2];
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      const components = buf[offset + 7];
      if (precision < 2 || precision > 16) {
        throw new Error(`JPEG unsupported SOF sample precision ${precision}`);
      }
      if (components < 1 || components > 4) {
        throw new Error(`JPEG malformed SOF component count ${components}`);
      }
      if (len !== 8 + 3 * components) {
        throw new Error(`JPEG malformed SOF segment length ${len} for ${components} component(s)`);
      }
      if (width <= 0 || height <= 0) {
        throw new Error(`JPEG invalid dimensions: zero width or height (${width}x${height})`);
      }
      assertPixelLimit('JPEG', width, height);
      sof = { marker, precision, width, height, components };
      offset += len;
      continue;
    }

    const len = readSegmentLength(`marker 0x${marker.toString(16).padStart(2, '0')}`);
    offset += len;
  }

  if (!sawEoi) throw new Error('JPEG truncated: missing EOI marker');
  if (!sof) throw new Error('JPEG missing SOF marker');
  if (!sawSos) throw new Error('JPEG missing SOS marker');
  return {
    format: 'jpeg',
    mime: 'image/jpeg',
    width: sof.width,
    height: sof.height,
    precision: sof.precision,
    sof_marker: sof.marker,
  };
}

function parseWebpHeader(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (
    buf.length < 12
    || !buf.subarray(0, 4).equals(RIFF_MAGIC)
    || !buf.subarray(8, 12).equals(WEBP_MAGIC)
  ) {
    throw new Error('WebP bad RIFF/WEBP magic');
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 4) {
    throw new Error(`WebP invalid RIFF size ${riffSize}: smaller than WEBP fourcc`);
  }
  if (riffSize + 8 !== buf.length) {
    throw new Error(`WebP inconsistent RIFF size: declares ${riffSize} bytes (${riffSize + 8} total) but buffer has ${buf.length}`);
  }
  let offset = 12;
  const end = buf.length;
  let canvas = null;
  let firstImageDims = null;
  let sawImageChunk = false;
  let sawAnmf = false;
  const chunkNames = [];
  let index = 0;

  const setImageDims = (label, width, height) => {
    if (width <= 0 || height <= 0) {
      throw new Error(`WebP ${label} invalid dimensions: zero width or height (${width}x${height})`);
    }
    assertPixelLimit('WebP', width, height);
    sawImageChunk = true;
    if (!firstImageDims) firstImageDims = { width, height, chunk: label };
  };

  while (offset < end) {
    if (offset + 8 > end) throw new Error(`WebP truncated chunk header at offset ${offset}`);
    const fourcc = buf.toString('latin1', offset, offset + 4);
    if (!/^[\x20-\x7e]{4}$/.test(fourcc)) {
      throw new Error(`WebP invalid chunk fourcc at offset ${offset}`);
    }
    const size = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > end) {
      throw new Error(`WebP truncated chunk ${fourcc.trim()}: declares ${size} bytes at offset ${offset}, buffer ends early`);
    }
    const paddedEnd = payloadEnd + (size & 1);
    if (paddedEnd > end) {
      throw new Error(`WebP misplaced padding: chunk ${fourcc.trim()} has odd size ${size} but is missing its pad byte`);
    }
    if ((size & 1) === 1 && buf[payloadEnd] !== 0x00) {
      throw new Error(`WebP invalid padding byte 0x${buf[payloadEnd].toString(16).padStart(2, '0')} after chunk ${fourcc.trim()}`);
    }
    chunkNames.push(fourcc.trim());
    index++;

    if (fourcc === 'VP8X') {
      if (index !== 1) throw new Error('WebP VP8X chunk must be the first chunk');
      if (canvas) throw new Error('WebP duplicate VP8X chunk');
      if (size < 10) throw new Error(`WebP truncated VP8X chunk: payload ${size} < 10`);
      const width = 1 + (buf[payloadStart + 4] | (buf[payloadStart + 5] << 8) | (buf[payloadStart + 6] << 16));
      const height = 1 + (buf[payloadStart + 7] | (buf[payloadStart + 8] << 8) | (buf[payloadStart + 9] << 16));
      assertPixelLimit('WebP', width, height);
      canvas = { width, height };
    } else if (fourcc === 'VP8 ') {
      if (size < 10) throw new Error(`WebP truncated VP8 chunk: payload ${size} < 10`);
      if (buf[payloadStart + 3] !== 0x9d || buf[payloadStart + 4] !== 0x01 || buf[payloadStart + 5] !== 0x2a) {
        throw new Error('WebP invalid VP8 start code signature');
      }
      if ((buf[payloadStart] & 0x01) !== 0) {
        throw new Error('WebP invalid VP8 frame: keyframe bit not set');
      }
      const width = buf.readUInt16LE(payloadStart + 6) & 0x3fff;
      const height = buf.readUInt16LE(payloadStart + 8) & 0x3fff;
      setImageDims('VP8', width, height);
    } else if (fourcc === 'VP8L') {
      if (size < 5) throw new Error(`WebP truncated VP8L chunk: payload ${size} < 5`);
      if (buf[payloadStart] !== 0x2f) throw new Error('WebP invalid VP8L signature byte');
      const bits = buf.readUInt32LE(payloadStart + 1);
      if ((bits >>> 29) !== 0) throw new Error('WebP unsupported VP8L version');
      const width = 1 + (bits & 0x3fff);
      const height = 1 + ((bits >>> 14) & 0x3fff);
      setImageDims('VP8L', width, height);
    } else if (fourcc === 'ANMF') {
      if (size < 16) throw new Error(`WebP truncated ANMF chunk: payload ${size} < 16`);
      const width = 1 + (buf[payloadStart + 6] | (buf[payloadStart + 7] << 8) | (buf[payloadStart + 8] << 16));
      const height = 1 + (buf[payloadStart + 9] | (buf[payloadStart + 10] << 8) | (buf[payloadStart + 11] << 16));
      if (width <= 0 || height <= 0) {
        throw new Error(`WebP ANMF invalid dimensions: zero width or height (${width}x${height})`);
      }
      assertPixelLimit('WebP', width, height);
      sawImageChunk = true;
      sawAnmf = true;
    }
    offset = paddedEnd;
  }

  if (offset !== end) throw new Error(`WebP inconsistent chunk layout: ended at ${offset}, expected ${end}`);
  if (sawAnmf && !canvas) throw new Error('WebP ANMF chunk requires VP8X canvas');
  if (!sawImageChunk) throw new Error('WebP missing image-bearing chunk (VP8/VP8L/ANMF)');
  const dims = canvas || firstImageDims;
  if (!dims) throw new Error('WebP missing dimensions');
  return {
    format: 'webp',
    mime: 'image/webp',
    width: dims.width,
    height: dims.height,
    has_canvas: Boolean(canvas),
    chunks: chunkNames,
  };
}

function parseImageHeader(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const format = sniffImageFormat(buf);
  if (format === 'png') {
    const img = decodePng(buf);
    return { format, mime: 'image/png', width: img.width, height: img.height };
  }
  if (format === 'jpeg') return parseJpegHeader(buf);
  if (format === 'webp') return parseWebpHeader(buf);
  throw new Error('image magic not recognized (expected PNG, JPEG, or WebP)');
}

// ---------------------------------------------------------------------------
// Minimal in-script JPEG/WebP byte-vector builders (no fixtures, no binaries)
// ---------------------------------------------------------------------------
function jpegSegment(marker, payload) {
  const out = Buffer.alloc(payload.length + 4);
  out[0] = 0xff;
  out[1] = marker;
  out.writeUInt16BE(payload.length + 2, 2);
  payload.copy(out, 4);
  return out;
}

function jpegSofPayload({ width, height, precision = 8, components = 1 }) {
  const payload = Buffer.alloc(6 + 3 * components);
  payload[0] = precision;
  payload.writeUInt16BE(height, 1);
  payload.writeUInt16BE(width, 3);
  payload[5] = components;
  for (let i = 0; i < components; i++) {
    payload[6 + i * 3] = i + 1;
    payload[6 + i * 3 + 1] = 0x11;
    payload[6 + i * 3 + 2] = 0;
  }
  return payload;
}

function encodeMinimalJpeg({ width, height, precision = 8, sofMarker = 0xc0, components = 1, fillBytes = false }) {
  const parts = [JPEG_SOI];
  parts.push(jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'latin1')));
  const dqtPayload = Buffer.alloc(65);
  for (let i = 1; i < 65; i++) dqtPayload[i] = i;
  parts.push(jpegSegment(0xdb, dqtPayload));
  const sofSegment = jpegSegment(sofMarker, jpegSofPayload({ width, height, precision, components }));
  if (fillBytes) parts.push(Buffer.from([0xff]), sofSegment);
  else parts.push(sofSegment);
  const sosPayload = Buffer.alloc(1 + 2 * components + 3);
  sosPayload[0] = components;
  for (let i = 0; i < components; i++) {
    sosPayload[1 + i * 2] = i + 1;
    sosPayload[2 + i * 2] = 0;
  }
  sosPayload[1 + 2 * components] = 0;
  sosPayload[2 + 2 * components] = 63;
  sosPayload[3 + 2 * components] = 0;
  parts.push(jpegSegment(0xda, sosPayload));
  parts.push(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0x78]));
  parts.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function riffChunkHeader(fourcc, size) {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, 4, 'ascii');
  header.writeUInt32LE(size, 4);
  return header;
}

function riffChunk(fourcc, payload) {
  const parts = [riffChunkHeader(fourcc, payload.length), payload];
  if (payload.length % 2 === 1) parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

function encodeWebp(chunks) {
  const body = Buffer.concat(chunks);
  return encodeWebpBody(body);
}

function encodeWebpBody(body) {
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([header, body]);
}

function encodeVp8Payload({ width, height, keyframe = true }) {
  const payload = Buffer.alloc(10);
  payload[0] = keyframe ? 0x10 : 0x11;
  payload[3] = 0x9d;
  payload[4] = 0x01;
  payload[5] = 0x2a;
  payload.writeUInt16LE(width & 0x3fff, 6);
  payload.writeUInt16LE(height & 0x3fff, 8);
  return payload;
}

function encodeVp8lPayload({ width, height }) {
  const payload = Buffer.alloc(5);
  payload[0] = 0x2f;
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0;
  payload.writeUInt32LE(bits, 1);
  return payload;
}

function encodeVp8xPayload({ width, height }) {
  const payload = Buffer.alloc(10);
  const w = (width - 1) & 0xffffff;
  const h = (height - 1) & 0xffffff;
  payload[4] = w & 0xff;
  payload[5] = (w >> 8) & 0xff;
  payload[6] = (w >> 16) & 0xff;
  payload[7] = h & 0xff;
  payload[8] = (h >> 8) & 0xff;
  payload[9] = (h >> 16) & 0xff;
  return payload;
}

// ---------------------------------------------------------------------------
// Generated-asset sidecar contract validator (mirrors GeneratedImageStore.kt)
// ---------------------------------------------------------------------------
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeSidecarProvenance(value, path = '$') {
  if (typeof value === 'string') {
    for (const pattern of SIDECAR_SECRET_VALUE_PATTERNS) {
      if (pattern.regex.test(value)) {
        throw new Error(`sidecar unsafe provenance value (pattern=${pattern.label}) at ${path}`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertSafeSidecarProvenance(value[i], `${path}[${i}]`);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (SIDECAR_SECRET_KEY.test(key)) {
        throw new Error(`sidecar unsafe provenance key (pattern=secret_key) at ${path}.${key}`);
      }
      assertSafeSidecarProvenance(nested, `${path}.${key}`);
    }
  }
}

function validateGeneratedAssetSidecar(sidecar, assetBytes, options = {}) {
  if (!isPlainObject(sidecar)) throw new Error('sidecar required field: root must be a JSON object');
  const serialized = `${JSON.stringify(sidecar, null, 2)}\n`;
  const sidecarBytes = Buffer.byteLength(serialized, 'utf8');
  if (sidecarBytes > SIDECAR_MAX_BYTES) {
    throw new Error(`sidecar size cap exceeded: ${sidecarBytes} bytes > ${SIDECAR_MAX_BYTES} bytes (256 KiB)`);
  }
  if (!Number.isInteger(sidecar.schema_version) || sidecar.schema_version !== 1) {
    throw new Error('sidecar required field schema_version must be integer 1');
  }
  if (sidecar.kind !== 'image') throw new Error('sidecar required field kind must be "image"');
  if (sidecar.synthetic !== true) throw new Error('sidecar required field synthetic must be true');
  if (sidecar.provider !== 'amr') throw new Error('sidecar required field provider must be "amr"');
  if (typeof sidecar.model !== 'string' || sidecar.model.trim().length === 0) {
    throw new Error('sidecar required field model must be a non-empty string');
  }
  if (!isPlainObject(sidecar.request)) throw new Error('sidecar required field request must be an object');
  if (typeof sidecar.request.prompt !== 'string' || sidecar.request.prompt.trim().length === 0) {
    throw new Error('sidecar required field request.prompt must be a non-empty string');
  }
  if (
    typeof sidecar.provider_task_id !== 'string'
    || !/^[A-Za-z0-9._-]{1,128}$/.test(sidecar.provider_task_id)
    || sidecar.provider_task_id === '.'
    || sidecar.provider_task_id === '..'
  ) {
    throw new Error('sidecar required field provider_task_id is missing or invalid');
  }
  if (typeof sidecar.evidence !== 'string' || sidecar.evidence.trim().length === 0) {
    throw new Error('sidecar required field evidence must be a non-empty string');
  }
  if (!isPlainObject(sidecar.opdomp)) throw new Error('sidecar required field opdomp must be an object');

  const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
  const timestampKeys = ['started_at', 'finished_at', 'created_at', 'updated_at'];
  if (!timestampKeys.some((key) => key in sidecar)) {
    throw new Error('sidecar required timestamps (started_at/finished_at or created_at/updated_at)');
  }
  for (const key of timestampKeys) {
    if (!(key in sidecar)) continue;
    if (typeof sidecar[key] !== 'string' || !isoInstant.test(sidecar[key])) {
      throw new Error(`sidecar invalid ISO timestamp in ${key}`);
    }
  }

  const output = sidecar.output;
  if (!isPlainObject(output)) throw new Error('sidecar required field output must be an object');
  const name = output.name;
  if (
    typeof name !== 'string'
    || !/^[A-Za-z0-9._-]{1,80}$/.test(name)
    || name === '.'
    || name === '..'
    || name.includes('..')
    || name.includes('/')
    || name.includes('\\')
  ) {
    throw new Error('sidecar output.name must be a safe basename without traversal');
  }
  if (options.expectedName !== undefined && name !== options.expectedName) {
    throw new Error(`sidecar output.name ${JSON.stringify(name)} does not match expected asset name ${JSON.stringify(options.expectedName)}`);
  }
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) throw new Error('sidecar output.name missing file extension');
  const ext = name.slice(dot + 1).toLowerCase();
  const extMime = ext === 'png' ? 'image/png'
    : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg'
      : ext === 'webp' ? 'image/webp'
        : null;
  if (!extMime) throw new Error(`sidecar output.name unsupported extension "${ext}"`);

  if (typeof output.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(output.sha256)) {
    throw new Error('sidecar output.sha256 must be a lowercase 64-hex digest');
  }
  if (!Number.isInteger(output.bytes) || output.bytes <= 0) {
    throw new Error('sidecar output.bytes must be a positive integer');
  }
  const buf = Buffer.isBuffer(assetBytes) ? assetBytes : Buffer.from(assetBytes);
  const header = parseImageHeader(buf);
  if (output.bytes !== buf.length) {
    throw new Error(`sidecar output.bytes ${output.bytes} does not match asset byte length ${buf.length}`);
  }
  const actualSha = sha256Hex(buf);
  if (output.sha256 !== actualSha) {
    throw new Error('sidecar output.sha256 does not match asset bytes');
  }
  if (header.mime !== extMime) {
    throw new Error(`sidecar extension/magic mismatch: name implies ${extMime}, asset magic is ${header.mime}`);
  }
  for (const dimKey of ['width', 'height']) {
    const val = output[dimKey];
    if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
      throw new Error(`sidecar output.${dimKey} must be a positive integer (got ${JSON.stringify(val)})`);
    }
  }
  if (output.width !== header.width || output.height !== header.height) {
    throw new Error(`sidecar output dimensions ${output.width}x${output.height} do not match header ${header.width}x${header.height}`);
  }
  assertSafeSidecarProvenance(sidecar);
  return {
    name,
    format: header.format,
    mime: header.mime,
    width: header.width,
    height: header.height,
    bytes: buf.length,
    sha256: actualSha,
    sidecar_bytes: sidecarBytes,
  };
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
    '                       (default: /fast/scratch/rbx-r4/evidence/image-verify.json)',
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
    jpeg_webp: {},
    generated_asset_contract: {},
    studio_inspector: {},
    image_edits: {},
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

const IMAGE_ASSET_ID_RE = /^ma_[A-Za-z0-9_-]+$/;
const IMAGE_STRUCTURAL_PROPS = new Set(['model', 'prompt', 'output', 'size', 'images', 'mask_asset_id', 'markup_asset_id']);
const IMAGE_CANONICAL_FIELDS = new Set([
  'model', 'prompt', 'references', 'imageReferences', 'mask', 'markup', 'output', 'size',
  'aspectRatio', 'aspect_ratio', 'resolution', 'quality', 'output_format', 'outputFormat',
  'background', 'n', 'extra', 'confirm', 'kind',
]);

function imageEndpointSchemas(catalog) {
  const endpoints = Array.isArray(catalog?.endpoints) ? catalog.endpoints : [];
  const find = (suffix) => endpoints.find((entry) => entry?.method === 'POST'
    && typeof entry?.path === 'string' && entry.path.endsWith(suffix));
  return {
    generations: find('/images/generations'),
    edits: find('/images/edits'),
  };
}

function bundledOptionSchema(spec) {
  if (!isPlainObject(spec)) return { type: 'string' };
  const out = { ...spec };
  if (!out.type) {
    if (Array.isArray(out.enum)) out.type = 'string';
    else if (typeof out.default === 'boolean') out.type = 'boolean';
    else if (typeof out.default === 'number') out.type = 'number';
    else out.type = 'string';
  }
  return out;
}

// Synthesize the endpoint schemas the Kotlin compact-catalog parser derives from a bundled
// image row (options + editExtraOptions + editPairsOmitted).
function schemaFromBundledImageRow(row) {
  const omitted = new Set(Array.isArray(row.editPairsOmitted) ? row.editPairsOmitted : []);
  const pairs = [];
  const editPairs = [];
  const pairsMap = isPlainObject(row.pairs) ? row.pairs : {};
  for (const [resolution, aspects] of Object.entries(pairsMap)) {
    if (!Array.isArray(aspects)) continue;
    for (const aspectRatio of aspects) {
      if (typeof aspectRatio !== 'string') continue;
      const branch = {
        type: 'object',
        properties: { aspect_ratio: { const: aspectRatio }, resolution: { const: resolution } },
        required: ['aspect_ratio', 'resolution'],
        additionalProperties: false,
      };
      pairs.push(branch);
      if (!omitted.has(`${resolution}/${aspectRatio}`)) editPairs.push(branch);
    }
  }
  const sizes = Array.isArray(row.sizes) && row.sizes.length ? row.sizes : [...new Set(Object.keys(pairsMap))];
  const editSizes = sizes.filter((res) => editPairs.some((branch) => branch.properties.resolution.const === res));
  const baseOptions = isPlainObject(row.options) ? row.options : {};
  const editExtra = isPlainObject(row.editExtraOptions) ? row.editExtraOptions : {};
  const maxInputImages = Number.isInteger(row.maxInputImages) ? row.maxInputImages : null;
  const makeSchema = (edits) => {
    const properties = {
      model: { type: 'string', minLength: 1, const: row.id },
      prompt: { type: 'string', minLength: 1 },
      output: { type: 'object', oneOf: (edits ? editPairs : pairs).map((branch) => ({ ...branch })) },
      size: { type: 'string', minLength: 1, enum: edits ? editSizes : sizes },
    };
    for (const [key, spec] of Object.entries(baseOptions)) properties[key] = bundledOptionSchema(spec);
    if (edits) {
      properties.images = {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        ...(maxInputImages === null ? {} : { maxItems: maxInputImages }),
      };
      for (const [key, spec] of Object.entries(editExtra)) properties[key] = bundledOptionSchema(spec);
    }
    return {
      type: 'object',
      properties,
      required: edits ? ['model', 'prompt', 'images'] : ['model', 'prompt'],
    };
  };
  return {
    model: row.id,
    kind: row.kind,
    endpoints: [
      { method: 'POST', path: '/api/v1/media/images/generations', input_schema: makeSchema(false) },
      { method: 'POST', path: '/api/v1/media/images/edits', input_schema: makeSchema(true) },
    ],
  };
}

function imageOptionSpecProblem(spec, value, key) {
  if (!isPlainObject(spec)) return null;
  if (spec.type === 'integer' || spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${key} must be a number`;
    if (spec.type === 'integer' && !Number.isInteger(value)) return `${key} must be an integer`;
    if (typeof spec.minimum === 'number' && value < spec.minimum) return `${key} must be >= ${spec.minimum}`;
    if (typeof spec.maximum === 'number' && value > spec.maximum) return `${key} must be <= ${spec.maximum}`;
    return null;
  }
  if (spec.type === 'boolean') {
    return typeof value === 'boolean' ? null : `${key} must be a boolean`;
  }
  if (spec.type === 'string' || spec.type === undefined || Array.isArray(spec.enum)) {
    if (typeof value !== 'string') return `${key} must be a string`;
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
      return `${key} ${JSON.stringify(value)} is not in the published enum`;
    }
    if (typeof spec.minLength === 'number' && value.length < spec.minLength) return `${key} is too short`;
    if (typeof spec.maxLength === 'number' && value.length > spec.maxLength) return `${key} is too long`;
    return null;
  }
  return null;
}

// Local dry-run builder mirroring OpenDesignWire.buildImage for image requests: chooses
// generations vs edits from references/mask/markup, keeps asset ids inline, records local
// paths in uploads + upload slots, and validates options against the selected endpoint.
function buildImageDryRun(catalog, request) {
  const invalid = (message) => ({ ok: false, error: { kind: 'invalid_arguments', message } });
  if (!isPlainObject(request)) return invalid('request body must be an object');
  if (typeof request.model !== 'string' || request.model.length === 0) return invalid('model is required');
  if (request.model !== catalog.model) return invalid(`model must be ${catalog.model}`);
  if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
    return invalid('prompt must be a non-empty string');
  }
  const schemas = imageEndpointSchemas(catalog);
  if (!schemas.generations) return invalid('model does not publish /images/generations');

  const readRefs = (value, field) => {
    if (value === undefined || value === null) return { ok: true, refs: [] };
    if (!Array.isArray(value)) return invalid(`${field} must be a list`);
    const refs = [];
    for (const item of value) {
      if (typeof item !== 'string' || item.trim().length === 0) return invalid(`${field} must contain non-empty strings`);
      refs.push(item);
    }
    return { ok: true, refs };
  };
  const mainRefs = readRefs(request.references, 'references');
  if (!mainRefs.ok) return mainRefs;
  const extraRefs = readRefs(request.imageReferences, 'imageReferences');
  if (!extraRefs.ok) return extraRefs;
  const refs = extraRefs.refs.length === 0
    ? mainRefs.refs
    : [...new Set([...mainRefs.refs, ...extraRefs.refs])];

  const readAssetIdLike = (value, field) => {
    if (value === undefined || value === null) return { ok: true, value: null };
    if (typeof value !== 'string' || value.length === 0) return invalid(`${field} must be a non-empty string`);
    if (value.length > 180 || /[\u0000-\u001f\u007f\s]/.test(value)) return invalid(`${field} contains invalid characters`);
    return { ok: true, value };
  };
  const mask = readAssetIdLike(request.mask, 'mask');
  if (!mask.ok) return mask;
  const markup = readAssetIdLike(request.markup, 'markup');
  if (!markup.ok) return markup;

  const edits = refs.length > 0 || mask.value !== null || markup.value !== null;
  if (edits && refs.length === 0 && (mask.value !== null || markup.value !== null)) {
    return invalid('mask and markup require at least one reference image');
  }
  const endpoint = edits ? schemas.edits : schemas.generations;
  if (!endpoint) return invalid(edits ? 'model does not publish /images/edits' : 'model does not publish /images/generations');
  const props = endpoint.input_schema?.properties || {};
  const body = { model: request.model, prompt: request.prompt };
  const uploads = [];
  const slots = [];

  if (edits) {
    if (!props.images) return invalid('model does not publish images');
    const maxItems = props.images?.maxItems;
    if (typeof maxItems === 'number' && refs.length > maxItems) return invalid('too many image references');
    if (refs.length < (props.images?.minItems ?? 1)) return invalid('at least one reference image is required');
    body.images = [...refs];
    refs.forEach((ref, index) => {
      if (!IMAGE_ASSET_ID_RE.test(ref)) {
        uploads.push(ref);
        slots.push({ source: ref, modality: 'image', path: ['images', index] });
      }
    });
    for (const [value, propName] of [[mask.value, 'mask_asset_id'], [markup.value, 'markup_asset_id']]) {
      if (value === null) continue;
      if (!props[propName]) return invalid(`model does not publish ${propName}`);
      body[propName] = value;
      if (!IMAGE_ASSET_ID_RE.test(value)) {
        uploads.push(value);
        slots.push({ source: value, modality: 'image', path: [propName] });
      }
    }
  }

  const validateOutputPair = (aspectRatio, resolution) => {
    if (typeof aspectRatio !== 'string' || typeof resolution !== 'string') {
      return invalid('aspect_ratio and resolution must be provided together');
    }
    const allowed = new Set((props.output?.oneOf || [])
      .map((branch) => `${branch?.properties?.aspect_ratio?.const}/${branch?.properties?.resolution?.const}`));
    if (!allowed.has(`${aspectRatio}/${resolution}`)) {
      return invalid(`unsupported image aspect ratio and resolution pair ${aspectRatio} @ ${resolution}`);
    }
    return { ok: true, pair: { aspect_ratio: aspectRatio, resolution } };
  };
  if (request.output !== undefined && request.output !== null) {
    const out = request.output;
    if (!isPlainObject(out)) return invalid('output must be an object');
    for (const key of Object.keys(out)) {
      if (key !== 'aspect_ratio' && key !== 'resolution') return invalid(`unknown output field ${key}`);
    }
    const pair = validateOutputPair(out.aspect_ratio, out.resolution);
    if (!pair.ok) return pair;
    body.output = pair.pair;
  } else if (request.aspectRatio !== undefined || request.aspect_ratio !== undefined || request.resolution !== undefined) {
    const pair = validateOutputPair(request.aspectRatio ?? request.aspect_ratio, request.resolution);
    if (!pair.ok) return pair;
    body.output = pair.pair;
  }
  if (request.size !== undefined && request.size !== null) {
    if (body.output) return invalid('size and output cannot be used together');
    if (!Array.isArray(props.size?.enum) || !props.size.enum.includes(request.size)) {
      return invalid(`unsupported size ${JSON.stringify(request.size)}`);
    }
    body.size = request.size;
  }

  const options = new Map();
  const addOption = (key, value) => {
    if (value === undefined || value === null) return null;
    if (options.has(key)) return invalid(`duplicate option ${key}`);
    options.set(key, value);
    return null;
  };
  for (const [key, value] of [
    ['quality', request.quality],
    ['output_format', request.output_format ?? request.outputFormat],
    ['background', request.background],
    ['n', request.n],
  ]) {
    const error = addOption(key, value);
    if (error) return error;
  }
  if (request.extra !== undefined && request.extra !== null) {
    if (!isPlainObject(request.extra)) return invalid('extra must be an object');
    for (const [key, value] of Object.entries(request.extra)) {
      if (value === null) return invalid(`option ${key} must not be null`);
      const error = addOption(key, value);
      if (error) return error;
    }
  }
  for (const [key, value] of Object.entries(request)) {
    if (IMAGE_CANONICAL_FIELDS.has(key) || value === undefined) continue;
    const error = addOption(key, value);
    if (error) return error;
  }
  for (const [key, value] of options) {
    if (IMAGE_STRUCTURAL_PROPS.has(key) || !Object.prototype.hasOwnProperty.call(props, key)) {
      return invalid(`model does not publish ${key}`);
    }
    const problem = imageOptionSpecProblem(props[key], value, key);
    if (problem) return invalid(problem);
    body[key] = value;
  }

  return {
    ok: true,
    edits,
    route: `POST ${endpoint.path}`,
    body,
    uploads,
    slots,
  };
}

async function checkImageEditsDryRun({ root, fixturesDir, evidence }) {
  const problems = [];
  const dryRuns = [];
  const catalogPath = join(fixturesDir, 'catalog-flare.json');
  if (!existsSync(catalogPath)) throw new Error(`catalog-flare.json missing at ${catalogPath}`);
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const endpoints = imageEndpointSchemas(catalog);
  if (!endpoints.edits) throw new Error('catalog-flare.json missing POST /api/v1/media/images/edits endpoint');
  const genSchema = endpoints.generations?.input_schema || {};
  const editsSchema = endpoints.edits.input_schema || {};
  const genProps = genSchema.properties || {};
  const editsProps = editsSchema.properties || {};
  const genPairs = (genProps.output?.oneOf || [])
    .map((branch) => `${branch?.properties?.aspect_ratio?.const}@${branch?.properties?.resolution?.const}`);
  const editPairs = (editsProps.output?.oneOf || [])
    .map((branch) => `${branch?.properties?.aspect_ratio?.const}@${branch?.properties?.resolution?.const}`);

  if (!Array.isArray(editsSchema.required) || !['model', 'prompt', 'images'].every((key) => editsSchema.required.includes(key))) {
    problems.push(`edits required fields unexpected: ${JSON.stringify(editsSchema.required)}`);
  }
  if (editsProps.images?.maxItems !== 16) problems.push(`edits images maxItems expected 16, got ${editsProps.images?.maxItems}`);
  if (!editsProps.mask_asset_id || !editsProps.markup_asset_id) problems.push('edits schema missing mask_asset_id/markup_asset_id');
  if (genProps.mask_asset_id || genProps.markup_asset_id) problems.push('generations schema must not publish mask/markup');
  if (!editPairs.includes('16:9@2K')) problems.push('edits output pairs missing 16:9@2K');
  if (genPairs.includes('4:5@1K') && editPairs.includes('4:5@1K')) problems.push('edits output pairs must omit 4:5@1K when generations publishes it');

  const record = (name, request, checkFn) => {
    const result = buildImageDryRun(catalog, request);
    const ok = checkFn(result);
    dryRuns.push({ name, passed: ok, decision: result });
    if (!ok) problems.push(`dry-run ${name}: ${JSON.stringify(result)}`);
  };
  const model = catalog.model;
  record('edits_ref_asset_id_and_local_path', {
    model, prompt: 'Refine the image', references: ['ma_ref1', 'folder/local.png'],
  }, (r) => r.ok === true
    && r.edits === true
    && r.route === 'POST /api/v1/media/images/edits'
    && arraysEqual(r.body.images, ['ma_ref1', 'folder/local.png'])
    && arraysEqual(r.uploads, ['folder/local.png'])
    && JSON.stringify(r.slots) === JSON.stringify([{ source: 'folder/local.png', modality: 'image', path: ['images', 1] }])
    && !('mask_asset_id' in r.body) && !('markup_asset_id' in r.body));
  record('edits_mask_markup_asset_ids', {
    model, prompt: 'Edit', references: ['ma_ref1'], mask: 'ma_mask', markup: 'ma_markup',
  }, (r) => r.ok === true
    && r.route === 'POST /api/v1/media/images/edits'
    && arraysEqual(r.body.images, ['ma_ref1'])
    && r.body.mask_asset_id === 'ma_mask'
    && r.body.markup_asset_id === 'ma_markup'
    && r.uploads.length === 0 && r.slots.length === 0);
  record('edits_local_mask_markup_upload_slots', {
    model, prompt: 'Edit', references: ['ma_ref1', 'folder/local.png'], mask: 'folder/mask.png', markup: 'folder/markup.png',
  }, (r) => r.ok === true
    && arraysEqual(r.uploads, ['folder/local.png', 'folder/mask.png', 'folder/markup.png'])
    && JSON.stringify(r.slots) === JSON.stringify([
      { source: 'folder/local.png', modality: 'image', path: ['images', 1] },
      { source: 'folder/mask.png', modality: 'image', path: ['mask_asset_id'] },
      { source: 'folder/markup.png', modality: 'image', path: ['markup_asset_id'] },
    ])
    && r.body.mask_asset_id === 'folder/mask.png'
    && r.body.markup_asset_id === 'folder/markup.png');
  record('mask_without_reference_rejected', {
    model, prompt: 'Edit', mask: 'ma_mask',
  }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && /reference/.test(r.error.message));
  record('markup_with_empty_references_rejected', {
    model, prompt: 'Edit', references: [], markup: 'ma_markup',
  }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && /reference/.test(r.error.message));
  record('edits_route_omitted_pair_rejected', {
    model, prompt: 'Edit', references: ['ma_ref1'], output: { aspect_ratio: '4:5', resolution: '1K' },
  }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && /aspect ratio and resolution pair/.test(r.error.message));
  record('edits_route_pair_allowed', {
    model, prompt: 'Edit', references: ['ma_ref1'], output: { aspect_ratio: '16:9', resolution: '2K' },
  }, (r) => r.ok === true && r.route === 'POST /api/v1/media/images/edits'
    && r.body.output?.aspect_ratio === '16:9' && r.body.output?.resolution === '2K');
  record('generation_without_references_stays_generations', {
    model, prompt: 'Generate',
  }, (r) => r.ok === true && r.route === 'POST /api/v1/media/images/generations' && !('images' in r.body));
  record('unpublished_task_on_flare_rejected', {
    model, prompt: 'Edit', references: ['ma_ref1'], task: 'upscale',
  }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && /task/.test(r.error.message));
  record('too_many_edits_references_rejected', {
    model, prompt: 'Edit', references: Array.from({ length: 17 }, (_, i) => `ma_ref${i + 1}`),
  }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments');

  const bundledUpscale = { model: null, option: null, value: null, dry_runs: [] };
  const bundledPath = join(root, 'web', 'studio', 'models.json');
  let bundledModel = null;
  if (existsSync(bundledPath)) {
    try {
      const bundled = JSON.parse(readFileSync(bundledPath, 'utf8'));
      const models = Array.isArray(bundled?.models) ? bundled.models : [];
      bundledModel = models.find((row) => row && row.kind === 'image' && (
        (Array.isArray(row.editExtraOptions?.task?.enum) && row.editExtraOptions.task.enum.includes('upscale'))
        || (Array.isArray(row.options?.task?.enum) && row.options.task.enum.includes('upscale'))
        || isPlainObject(row.editExtraOptions?.upscale)
        || isPlainObject(row.options?.upscale)
      )) || null;
    } catch (err) {
      problems.push(`bundled web/studio/models.json unreadable: ${err.message}`);
    }
  }
  if (bundledModel) {
    const derived = schemaFromBundledImageRow(bundledModel);
    const derivedEndpoints = imageEndpointSchemas(derived);
    const derivedGenProps = derivedEndpoints.generations?.input_schema?.properties || {};
    const derivedEditsProps = derivedEndpoints.edits?.input_schema?.properties || {};
    const taskKey = derivedEditsProps.task ? 'task' : derivedEditsProps.upscale ? 'upscale' : null;
    if (!taskKey || derivedGenProps[taskKey]) {
      problems.push(`${bundledModel.id}: task/upscale option must be edits-only in the derived schema`);
    } else {
      const taskSpec = derivedEditsProps[taskKey];
      const editTaskValue = Array.isArray(taskSpec.enum) && taskSpec.enum.length
        ? taskSpec.enum[0]
        : taskSpec.type === 'boolean' ? true : 'upscale';
      const recordBundled = (name, request, checkFn) => {
        const result = buildImageDryRun(derived, request);
        const ok = checkFn(result);
        bundledUpscale.dry_runs.push({ name, passed: ok, decision: result });
        if (!ok) problems.push(`bundled dry-run ${name}: ${JSON.stringify(result)}`);
      };
      recordBundled('bundled_upscale_task_edits_asset_ref', {
        model: bundledModel.id, prompt: 'Upscale the image', references: ['ma_ref1'], [taskKey]: editTaskValue,
      }, (r) => r.ok === true
        && r.route === 'POST /api/v1/media/images/edits'
        && r.body[taskKey] === editTaskValue
        && arraysEqual(r.body.images, ['ma_ref1'])
        && r.uploads.length === 0 && r.slots.length === 0);
      recordBundled('bundled_upscale_task_edits_local_ref', {
        model: bundledModel.id, prompt: 'Upscale the image', references: ['folder/local.png'], [taskKey]: editTaskValue,
      }, (r) => r.ok === true
        && r.route === 'POST /api/v1/media/images/edits'
        && arraysEqual(r.uploads, ['folder/local.png'])
        && JSON.stringify(r.slots) === JSON.stringify([{ source: 'folder/local.png', modality: 'image', path: ['images', 0] }]));
      recordBundled('bundled_upscale_task_requires_edits_route', {
        model: bundledModel.id, prompt: 'Upscale the image', [taskKey]: editTaskValue,
      }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && new RegExp(taskKey).test(r.error.message));
      const badTaskValue = editTaskValue === 'upscale' ? 'downscale' : taskSpec.type === 'boolean' ? 1 : 'not-upscale';
      recordBundled('bundled_upscale_task_invalid_value_rejected', {
        model: bundledModel.id, prompt: 'Upscale the image', references: ['ma_ref1'], [taskKey]: badTaskValue,
      }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments');
      if (derivedEditsProps.mask_asset_id) {
        recordBundled('bundled_mask_supported', {
          model: bundledModel.id, prompt: 'Edit', references: ['ma_ref1'], mask: 'ma_mask',
        }, (r) => r.ok === true && r.body.mask_asset_id === 'ma_mask');
      } else {
        recordBundled('bundled_mask_unsupported_rejected', {
          model: bundledModel.id, prompt: 'Edit', references: ['ma_ref1'], mask: 'ma_mask',
        }, (r) => r.ok === false && r.error?.kind === 'invalid_arguments' && /mask_asset_id/.test(r.error.message));
      }
      bundledUpscale.model = bundledModel.id;
      bundledUpscale.option = taskKey;
      bundledUpscale.value = editTaskValue;
    }
  } else {
    bundledUpscale.note = 'no bundled image model publishes task/upscale; fixture model rejects unpublished task';
    problems.push('bundled web/studio/models.json missing or publishes no image task/upscale option; upscale dry-run not verified');
  }

  evidence.image_edits = {
    catalog: catalogPath,
    fixture_model: model,
    generation_pairs: genPairs.length,
    edits_pairs: editPairs.length,
    mask_markup_supported: Boolean(editsProps.mask_asset_id || editsProps.markup_asset_id),
    dry_runs: dryRuns,
    bundled_upscale: bundledUpscale,
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  const bundledOk = bundledUpscale.dry_runs.filter((entry) => entry.passed).length;
  const bundledDetail = bundledUpscale.model
    ? `; bundled ${bundledUpscale.model} edits-only ${bundledUpscale.option}=${JSON.stringify(bundledUpscale.value)} dry-runs ${bundledOk}/${bundledUpscale.dry_runs.length}`
    : '; no bundled model publishes task/upscale';
  return { detail: `POST /api/v1/media/images/edits (${editPairs.length} output pairs vs ${genPairs.length} generations, images maxItems 16, mask_asset_id/markup_asset_id) validated with ${dryRuns.length} fixture dry-runs (references asset-id vs local upload slots, mask/markup upload slots, mask/markup without reference rejected)${bundledDetail}` };
}

async function checkJpegWebpHeaderContracts({ root, evidence }) {
  const problems = [];
  const vectors = [];
  const recordVector = (name, buf, expected) => {
    const format = sniffImageFormat(buf);
    const mime = mimeForImageFormat(format);
    let header = null;
    let error = null;
    try {
      header = parseImageHeader(buf);
    } catch (err) {
      error = sanitizeSecretText(err?.message || String(err));
      problems.push(`${name}: valid vector failed header parse: ${error}`);
    }
    const ok = Boolean(header)
      && format === expected.format
      && mime === expected.mime
      && header.mime === expected.mime
      && header.width === expected.width
      && header.height === expected.height;
    if (header && !ok) {
      problems.push(`${name}: expected ${expected.format}/${expected.mime} ${expected.width}x${expected.height}, got ${format}/${mime} ${header.width}x${header.height}`);
    }
    vectors.push({
      name,
      format,
      mime,
      width: header?.width ?? null,
      height: header?.height ?? null,
      bytes: buf.length,
      expected,
      ok,
      error,
      buf,
    });
  };

  const pngBytes = encodePng({ width: 17, height: 9, bitDepth: 8, colorType: 2, raw: makeRgb8Raw(17, 9, [200, 30, 40]) });
  const jpeg17 = encodeMinimalJpeg({ width: 17, height: 9, sofMarker: 0xc0, fillBytes: true });
  const jpeg1024 = encodeMinimalJpeg({ width: 1024, height: 768, sofMarker: 0xc2 });
  const webpVp8 = encodeWebp([riffChunk('VP8 ', encodeVp8Payload({ width: 17, height: 9 }))]);
  const webpVp8l = encodeWebp([riffChunk('VP8L', encodeVp8lPayload({ width: 1024, height: 768 }))]);
  const webpVp8x = encodeWebp([
    riffChunk('VP8X', encodeVp8xPayload({ width: 1024, height: 768 })),
    riffChunk('VP8L', encodeVp8lPayload({ width: 1024, height: 768 })),
  ]);

  recordVector('png_17x9', pngBytes, { format: 'png', mime: 'image/png', width: 17, height: 9 });
  recordVector('jpeg_17x9_sof0_fill', jpeg17, { format: 'jpeg', mime: 'image/jpeg', width: 17, height: 9 });
  recordVector('jpeg_1024x768_sof2', jpeg1024, { format: 'jpeg', mime: 'image/jpeg', width: 1024, height: 768 });
  recordVector('webp_vp8_17x9', webpVp8, { format: 'webp', mime: 'image/webp', width: 17, height: 9 });
  recordVector('webp_vp8l_1024x768', webpVp8l, { format: 'webp', mime: 'image/webp', width: 1024, height: 768 });
  recordVector('webp_vp8x_1024x768', webpVp8x, { format: 'webp', mime: 'image/webp', width: 1024, height: 768 });

  const inspectorPath = join(root, 'app/src/main/assets/studio/inspector.js');
  if (!existsSync(inspectorPath)) {
    throw new Error(`studio inspector asset missing at ${inspectorPath}`);
  }
  const inspector = await import(pathToFileURL(inspectorPath).href);
  if (typeof inspector.sniffImageType !== 'function' || typeof inspector.mimeForFormat !== 'function') {
    throw new Error('studio inspector.js does not export sniffImageType/mimeForFormat');
  }
  const inspectorCases = [];
  for (const vec of vectors) {
    if (!vec.buf) continue;
    const sniffed = inspector.sniffImageType(new Uint8Array(vec.buf));
    const inspectedMime = inspector.mimeForFormat(sniffed);
    const ok = sniffed === vec.format && inspectedMime === vec.mime;
    if (!ok) {
      problems.push(`${vec.name}: inspector sniff/mime got ${JSON.stringify(sniffed)}/${JSON.stringify(inspectedMime)}, expected ${vec.format}/${vec.mime}`);
    }
    inspectorCases.push({ name: vec.name, sniffed, mime: inspectedMime, ok });
  }
  const unknownSniff = inspector.sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]));
  const unknownOk = unknownSniff === null && inspector.mimeForFormat(unknownSniff) === '';
  if (!unknownOk) problems.push('inspector sniffImageType(rejected GIF magic) must return null and mimeForFormat(null) must return empty string');
  inspectorCases.push({ name: 'unsupported_gif_magic', sniffed: unknownSniff, mime: inspector.mimeForFormat(unknownSniff), ok: unknownOk });

  const zeroWidthJpeg = encodeMinimalJpeg({ width: 0, height: 9 });
  const oversizedJpeg = encodeMinimalJpeg({ width: 8192, height: 4097 });
  const jpegSofAfterSos = Buffer.concat([
    JPEG_SOI,
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    jpegSegment(0xc0, jpegSofPayload({ width: 17, height: 9, components: 1 })),
    Buffer.from([0xff, 0xd9]),
  ]);
  const jpegMissingSof = Buffer.concat([
    JPEG_SOI,
    jpegSegment(0xe0, Buffer.from('JFIF\0', 'latin1')),
    Buffer.from([0xff, 0xd9]),
  ]);
  const jpegTruncatedSof = Buffer.concat([
    JPEG_SOI,
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x09]),
  ]);
  const jpegMalformedLength = Buffer.concat([
    JPEG_SOI,
    Buffer.from([0xff, 0xc0, 0x00, 0x01, 0x00]),
  ]);
  const jpegTruncatedSegment = Buffer.concat([
    JPEG_SOI,
    Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  ]);

  const zeroDimsWebp = encodeWebp([riffChunk('VP8 ', encodeVp8Payload({ width: 0, height: 9 }))]);
  const oversizedWebp = encodeWebp([
    riffChunk('VP8X', encodeVp8xPayload({ width: 8192, height: 4097 })),
    riffChunk('VP8 ', encodeVp8Payload({ width: 17, height: 9 })),
  ]);
  const badVp8SigPayload = encodeVp8Payload({ width: 17, height: 9 });
  badVp8SigPayload[5] = 0x2b;
  const invalidVp8SigWebp = encodeWebp([riffChunk('VP8 ', badVp8SigPayload)]);
  const badVp8lSigPayload = encodeVp8lPayload({ width: 17, height: 9 });
  badVp8lSigPayload[0] = 0x2e;
  const invalidVp8lSigWebp = encodeWebp([riffChunk('VP8L', badVp8lSigPayload)]);
  const missingImageChunkWebp = encodeWebp([riffChunk('VP8X', encodeVp8xPayload({ width: 17, height: 9 }))]);
  const oddVp8Payload = Buffer.concat([encodeVp8Payload({ width: 17, height: 9 }), Buffer.from([0x00])]);
  const missingPadWebp = encodeWebpBody(Buffer.concat([riffChunkHeader('VP8 ', oddVp8Payload.length), oddVp8Payload]));
  const badPadWebp = encodeWebpBody(Buffer.concat([
    riffChunkHeader('VP8 ', oddVp8Payload.length),
    oddVp8Payload,
    Buffer.from([0x7f]),
  ]));
  const vp8Payload = encodeVp8Payload({ width: 17, height: 9 });
  const truncatedChunkWebp = encodeWebpBody(Buffer.concat([
    riffChunkHeader('VP8 ', vp8Payload.length),
    vp8Payload.subarray(0, 6),
  ]));
  const badRiffSizeWebp = Buffer.from(webpVp8);
  badRiffSizeWebp.writeUInt32LE(badRiffSizeWebp.readUInt32LE(4) + 10, 4);
  const badWebpMagic = Buffer.from(webpVp8);
  badWebpMagic.write('WEBQ', 8, 4, 'ascii');
  const badJpegMagic = Buffer.from([0x00, 0xd8, 0xff, 0xe0]);
  const badPngMagic = Buffer.from(pngBytes);
  badPngMagic[0] = 0x00;
  const truncatedPng = pngBytes.subarray(0, 20);
  const zeroDimsPng = encodePng({ width: 0, height: 4, raw: Buffer.alloc(0) });
  const oversizedPng = encodePng({ width: 8192, height: 4097, raw: Buffer.alloc(0) });

  const negativeCases = [
    { name: 'png_bad_magic', format: 'png', buffer: badPngMagic, pattern: /magic/i },
    { name: 'png_truncated_ihdr', format: 'png', buffer: truncatedPng, pattern: /truncated/i },
    { name: 'png_zero_dims', format: 'png', buffer: zeroDimsPng, pattern: /zero/i },
    { name: 'png_oversized_over_max_pixels', format: 'png', buffer: oversizedPng, pattern: /MAX_PIXELS|pixel/i },
    { name: 'jpeg_bad_magic', format: 'jpeg', buffer: badJpegMagic, pattern: /magic/i },
    { name: 'jpeg_truncated_sof', format: 'jpeg', buffer: jpegTruncatedSof, pattern: /JPEG truncated SOF/i },
    { name: 'jpeg_zero_dims', format: 'jpeg', buffer: zeroWidthJpeg, pattern: /zero/i },
    { name: 'jpeg_oversized_over_max_pixels', format: 'jpeg', buffer: oversizedJpeg, pattern: /MAX_PIXELS|pixel/i },
    { name: 'jpeg_sof_after_sos', format: 'jpeg', buffer: jpegSofAfterSos, pattern: /SOS|SOF/i },
    { name: 'jpeg_missing_sof', format: 'jpeg', buffer: jpegMissingSof, pattern: /missing SOF/i },
    { name: 'jpeg_malformed_length', format: 'jpeg', buffer: jpegMalformedLength, pattern: /malformed.*length|length/i },
    { name: 'jpeg_truncated_segment', format: 'jpeg', buffer: jpegTruncatedSegment, pattern: /truncated/i },
    { name: 'jpeg_missing_eoi', format: 'jpeg', buffer: jpeg17.subarray(0, jpeg17.length - 2), pattern: /truncated|EOI|missing/i },
    { name: 'webp_bad_magic', format: 'webp', buffer: badWebpMagic, pattern: /magic/i },
    { name: 'webp_bad_riff_size', format: 'webp', buffer: badRiffSizeWebp, pattern: /RIFF size/i },
    { name: 'webp_truncated_chunk', format: 'webp', buffer: truncatedChunkWebp, pattern: /truncated chunk/i },
    { name: 'webp_zero_dims', format: 'webp', buffer: zeroDimsWebp, pattern: /zero/i },
    { name: 'webp_oversized_over_max_pixels', format: 'webp', buffer: oversizedWebp, pattern: /MAX_PIXELS|pixel/i },
    { name: 'webp_invalid_vp8_signature', format: 'webp', buffer: invalidVp8SigWebp, pattern: /VP8.*signature/i },
    { name: 'webp_invalid_vp8l_signature', format: 'webp', buffer: invalidVp8lSigWebp, pattern: /VP8L.*signature/i },
    { name: 'webp_missing_image_chunk', format: 'webp', buffer: missingImageChunkWebp, pattern: /image-bearing chunk/i },
    { name: 'webp_misplaced_padding', format: 'webp', buffer: missingPadWebp, pattern: /padding/i },
    { name: 'webp_invalid_padding_byte', format: 'webp', buffer: badPadWebp, pattern: /padding/i },
  ];

  const negativeResults = [];
  for (const testCase of negativeCases) {
    let rejected = false;
    let error = null;
    let patternOk = false;
    try {
      parseImageHeader(testCase.buffer);
      problems.push(`${testCase.name}: malformed ${testCase.format} was accepted`);
    } catch (err) {
      rejected = true;
      error = sanitizeSecretText(err?.message || String(err)).slice(0, 160);
      patternOk = testCase.pattern.test(err?.message || '');
      if (!rejected || !patternOk) {
        problems.push(`${testCase.name}: error "${error}" did not match ${testCase.pattern}`);
      }
    }
    negativeResults.push({
      name: testCase.name,
      format: testCase.format,
      rejected,
      error,
      pattern: String(testCase.pattern),
      ok: rejected && patternOk,
    });
  }

  const validSummary = vectors.map(({ buf, ...rest }) => rest);
  const inspectorOk = inspectorCases.every((c) => c.ok);
  evidence.jpeg_webp = {
    max_pixels: MAX_PIXELS,
    magic: { png: '89504e470d0a1a0a', jpeg: 'ffd8ff', webp: 'RIFF....WEBP' },
    valid_vectors: validSummary,
    inspector: {
      path: inspectorPath,
      checked: inspectorCases.length - 1,
      agreed: inspectorCases.filter((c) => c.ok && c.name !== 'unsupported_gif_magic').length,
      unsupported_gif_rejected: unknownOk,
      cases: inspectorCases,
      ok: inspectorOk,
    },
    negative_cases: negativeResults,
    limits: {
      pixel_decode: false,
      note: 'JPEG/WebP headers and container chunks validated structurally; no JPEG/WebP pixel decode in Node',
    },
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `${vectors.length} valid PNG/JPEG/WebP vectors verified (17x9 and 1024x768); inspector sniffImageType/mimeForFormat agreed ${inspectorCases.length - 1}/${inspectorCases.length - 1}; ${negativeResults.length} malformed cases rejected` };
}

async function checkStudioInspectorParity({ root, golden, evidence }) {
  const inspectorPath = join(root, 'app/src/main/assets/studio/inspector.js');
  if (!existsSync(inspectorPath)) throw new Error(`studio inspector missing at ${inspectorPath}`);
  const mod = await import(pathToFileURL(inspectorPath).href);
  const problems = [];
  const same = (label, actual, expected) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      return false;
    }
    return true;
  };
  const width = 4;
  const height = 2;
  const data = new Uint8ClampedArray([
    68, 85, 102, 128, 0, 0, 255, 0, 68, 85, 102, 128, 255, 255, 255, 255,
    0, 0, 255, 0, 10, 20, 30, 255, 68, 85, 102, 128, 0, 0, 0, 0,
  ]);
  const expectedPalette = [
    { rgba: [68, 85, 102, 128], count: 3, share: 3 / 8 },
    { rgba: [0, 0, 255, 0], count: 2, share: 2 / 8 },
    { rgba: [0, 0, 0, 0], count: 1, share: 1 / 8 },
    { rgba: [10, 20, 30, 255], count: 1, share: 1 / 8 },
    { rgba: [255, 255, 255, 255], count: 1, share: 1 / 8 },
  ];
  const palette = mod.paletteFromRgba(data, width, height, { topK: 8 });
  same('paletteFromRgba(topK=8)', palette, expectedPalette);
  same('paletteFromRgba(topK=2)', mod.paletteFromRgba(data, width, height, { topK: 2 }), expectedPalette.slice(0, 2));
  same('alphaStats', mod.alphaStats(data), {
    min: 0,
    max: 255,
    transparentShare: 3 / 8,
    opaqueShare: 2 / 8,
    translucentShare: 3 / 8,
  });
  const regions = mod.regionMeans(data, width, height, 2, 2).map((cell) => [cell.row, cell.col, cell.count, cell.rgba]);
  same('regionMeans(2x2)', regions, [
    [0, 0, 2, [34, 43, 179, 64]],
    [0, 1, 2, [162, 170, 179, 192]],
    [1, 0, 2, [5, 10, 143, 128]],
    [1, 1, 2, [34, 43, 51, 64]],
  ]);
  const small = new Uint8ClampedArray([10, 20, 30, 40]);
  const emptyCells = mod.regionMeans(small, 1, 1, 3, 3);
  const nonEmpty = emptyCells.filter((cell) => cell.count > 0);
  if (emptyCells.length !== 9 || nonEmpty.length !== 1 || nonEmpty[0].row !== 2 || nonEmpty[0].col !== 2 ||
      JSON.stringify(nonEmpty[0].rgba) !== JSON.stringify([10, 20, 30, 40])) {
    problems.push(`regionMeans empty-cell contract failed: ${JSON.stringify(emptyCells)}`);
  }
  same('sampleRgba(1,0)', mod.sampleRgba(data, width, height, 1, 0), { ok: true, rgba: [0, 0, 255, 0] });
  const outside = mod.sampleRgba(data, width, height, width, 0);
  if (outside.ok !== false || !/outside|Cannot determine/i.test(outside.message || '')) {
    problems.push(`sampleRgba out-of-range contract failed: ${JSON.stringify(outside)}`);
  }
  const fractional = mod.sampleRgba(data, width, height, 0.5, 0);
  if (fractional.ok !== false || !/whole numbers|Cannot determine/i.test(fractional.message || '')) {
    problems.push(`sampleRgba fractional-coordinate contract failed: ${JSON.stringify(fractional)}`);
  }
  const analysis = mod.analyzeRgba(data, width, height, { topK: 8 });
  same('analyzeRgba summary', {
    width: analysis.width,
    height: analysis.height,
    pixelCount: analysis.pixelCount,
    alpha: analysis.alpha,
    palette: analysis.palette,
    regions: analysis.regions,
  }, {
    width,
    height,
    pixelCount: width * height,
    alpha: mod.alphaStats(data),
    palette: expectedPalette,
    regions: mod.regionMeans(data, width, height, 3, 3),
  });
  const rows = mod.formatRgbaRows(68, 85, 102, 128);
  const rowIds = Array.isArray(rows) ? rows.map((row) => row.id) : [];
  if (!Array.isArray(rows) || rows.length !== 43 || !arraysEqual(rowIds, golden.registry_ids)) {
    problems.push(`formatRgbaRows must return 43 rows in registry order, got ${rows.length}`);
  } else {
    const byId = new Map(rows.map((row) => [row.id, row]));
    if (byId.get('hex8')?.text !== '#44556680') problems.push(`formatRgbaRows hex8 expected #44556680, got ${JSON.stringify(byId.get('hex8')?.text)}`);
    if (byId.get('rgb')?.text !== 'rgb(68 85 102 / 0.502)') problems.push(`formatRgbaRows rgb expected rgb(68 85 102 / 0.502), got ${JSON.stringify(byId.get('rgb')?.text)}`);
    if (typeof byId.get('nearest-name')?.text !== 'string' || byId.get('nearest-name').text.length === 0) {
      problems.push('formatRgbaRows nearest-name missing');
    }
  }
  const sniff = mod.sniffImageType;
  const mime = mod.mimeForFormat;
  if (typeof sniff !== 'function' || typeof mime !== 'function') {
    problems.push('studio inspector must export sniffImageType and mimeForFormat');
  } else {
    const png = Buffer.from(PNG_SIGNATURE);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x04, 0x00, 0x00, 0x00]), Buffer.from('WEBP')]);
    same('sniffImageType formats', [sniff(png), sniff(jpeg), sniff(webp), sniff(Buffer.from('GIF89a'))], ['png', 'jpeg', 'webp', null]);
    same('mimeForFormat', [mime('png'), mime('jpeg'), mime('webp'), mime('gif')], ['image/png', 'image/jpeg', 'image/webp', '']);
  }
  let dimensionHeaders = null;
  if (typeof mod.sniffImageDimensions === 'function') {
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x09, 0x00, 0x11, ...Array(10).fill(0)]);
    const webpHeader = Buffer.alloc(30);
    webpHeader.write('RIFF', 0, 'latin1');
    webpHeader.writeUInt32LE(22, 4);
    webpHeader.write('WEBP', 8, 'latin1');
    webpHeader.write('VP8 ', 12, 'latin1');
    webpHeader.writeUInt32LE(10, 16);
    webpHeader[23] = 0x9d;
    webpHeader[24] = 0x01;
    webpHeader[25] = 0x2a;
    webpHeader[26] = 17;
    webpHeader[27] = 0;
    webpHeader[28] = 9;
    webpHeader[29] = 0;
    dimensionHeaders = {
      jpeg: mod.sniffImageDimensions(jpegHeader),
      webp: mod.sniffImageDimensions(webpHeader),
    };
    same('sniffImageDimensions jpeg 17x9', dimensionHeaders.jpeg, { width: 17, height: 9 });
    same('sniffImageDimensions webp 17x9', dimensionHeaders.webp, { width: 17, height: 9 });
  }
  evidence.studio_inspector = {
    inspector: inspectorPath,
    palette_entries: Array.isArray(palette) ? palette.length : null,
    alpha: mod.alphaStats(data),
    regions: regions.length,
    rows: rowIds.length,
    sniff_dimensions: dimensionHeaders,
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return {
    detail: `studio inspector pure contracts exact (palette topK, alphaStats, regionMeans incl. empty cells, sampleRgba, analyzeRgba, 43-notation formatRgbaRows, sniff/mime${dimensionHeaders ? ', header dimensions' : ''})`,
  };
}

async function checkGeneratedAssetSidecarContract({ evidence }) {
  const problems = [];
  const pngBytes = encodePng({ width: 17, height: 9, bitDepth: 8, colorType: 2, raw: makeRgb8Raw(17, 9, [200, 30, 40]) });
  const jpegBytes = encodeMinimalJpeg({ width: 1024, height: 768, sofMarker: 0xc0 });
  const webpBytes = encodeWebp([
    riffChunk('VP8X', encodeVp8xPayload({ width: 1024, height: 768 })),
    riffChunk('VP8L', encodeVp8lPayload({ width: 1024, height: 768 })),
  ]);

  const buildSidecar = (assetName, bytes, header) => ({
    schema_version: 1,
    kind: 'image',
    role: 'cover',
    platform: null,
    provider: 'amr',
    model: 'gpt-image-2.6-flare',
    request: {
      prompt: 'A solid pure red image (#FF0000), flat uniform, no gradients, no texture, no text.',
      negative_prompt: null,
      width: null,
      height: null,
      duration_seconds: null,
      seed: null,
      references: [],
      aspect_ratio: '1:1',
      resolution: '1K',
      quality: 'low',
      output_format: assetName.endsWith('.png') ? 'png' : assetName.endsWith('.webp') ? 'webp' : 'jpeg',
    },
    provider_task_id: 'task-verify-image-0001',
    output: {
      name: assetName,
      sha256: sha256Hex(bytes),
      bytes: bytes.length,
      width: header.width,
      height: header.height,
      duration_seconds: null,
      postprocess: [],
    },
    synthetic: true,
    started_at: '2026-12-17T00:00:00Z',
    finished_at: '2026-12-17T00:00:01Z',
    evidence: 'empirically_tested',
    opdomp: { tool: 'rosebuttonapk', transport: 'native' },
  });

  const assetSpecs = [
    { name: 'image.png', bytes: pngBytes },
    { name: 'image.jpg', bytes: jpegBytes },
    { name: 'image.webp', bytes: webpBytes },
  ];
  const validCases = [];
  const bases = new Map();
  for (const spec of assetSpecs) {
    const header = parseImageHeader(spec.bytes);
    const sidecar = buildSidecar(spec.name, spec.bytes, header);
    bases.set(spec.name, { sidecar, bytes: spec.bytes, header });
    const summary = validateGeneratedAssetSidecar(sidecar, spec.bytes, { expectedName: spec.name });
    const ok = summary.mime === header.mime
      && summary.format === header.format
      && summary.width === header.width
      && summary.height === header.height
      && summary.bytes === spec.bytes.length
      && summary.name === spec.name;
    if (!ok) problems.push(`${spec.name}: validator summary mismatch for ${header.format} ${header.width}x${header.height}`);
    validCases.push({
      name: spec.name,
      format: header.format,
      mime: header.mime,
      width: header.width,
      height: header.height,
      asset_bytes: spec.bytes.length,
      sidecar_bytes: summary.sidecar_bytes,
      ok,
    });
  }

  const pngBase = bases.get('image.png');
  const clone = (value) => structuredClone(value);
  const negativeCases = [
    {
      name: 'oversize_sidecar',
      expected: 'sidecar_size_cap',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /sidecar size cap/i,
      mutate: (s) => { s.request.prompt = 'a'.repeat(270 * 1024); },
    },
    {
      name: 'wrong_name',
      expected: 'expected_asset_name',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /expected asset name/i,
      mutate: (s) => { s.output.name = 'other.png'; },
    },
    {
      name: 'traversal_name',
      expected: 'safe_basename',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /safe basename|traversal/i,
      mutate: (s) => { s.output.name = '../x.png'; },
    },
    {
      name: 'sha256_mismatch',
      expected: 'sha256_match',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /sha256/i,
      mutate: (s) => { s.output.sha256 = '0'.repeat(64); },
    },
    {
      name: 'bytes_mismatch',
      expected: 'bytes_match',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /output\.bytes/i,
      mutate: (s) => { s.output.bytes = s.output.bytes + 1; },
    },
    {
      name: 'extension_magic_mismatch',
      expected: 'extension_magic_mime',
      asset: pngBase,
      expectedName: 'image.jpg',
      pattern: /extension\/magic mismatch/i,
      mutate: (s) => { s.output.name = 'image.jpg'; },
    },
    {
      name: 'width_zero',
      expected: 'positive_dimensions',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /output\.width.*positive integer/i,
      mutate: (s) => { s.output.width = 0; },
    },
    {
      name: 'height_negative',
      expected: 'positive_dimensions',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /output\.height.*positive integer/i,
      mutate: (s) => { s.output.height = -3; },
    },
    {
      name: 'width_non_integer',
      expected: 'positive_dimensions',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /output\.width.*positive integer/i,
      mutate: (s) => { s.output.width = 17.5; },
    },
    {
      name: 'dimension_mismatch',
      expected: 'header_dimensions',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /do not match header/i,
      mutate: (s) => { s.output.width = s.output.width + 1; },
    },
    {
      name: 'missing_required_provider',
      expected: 'required_field',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /required field provider/i,
      mutate: (s) => { delete s.provider; },
    },
    {
      name: 'missing_required_output',
      expected: 'required_field',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /required field output/i,
      mutate: (s) => { delete s.output; },
    },
    {
      name: 'secret_marker_extra_field',
      expected: 'unsafe_provenance_bearer_token',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /unsafe provenance.*bearer_token/i,
      mutate: (s) => { s.note = `Bearer ${'dummy-token-value'} `; },
    },
    {
      name: 'secret_key_field',
      expected: 'unsafe_provenance_secret_key',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /unsafe provenance key.*secret_key/i,
      mutate: (s) => { s.Authorization = 'dummy'; },
    },
    {
      name: 'api_key_marker',
      expected: 'unsafe_provenance_api_key_pattern',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /unsafe provenance.*api_key_pattern/i,
      mutate: (s) => { s.request.parameters = { provider_note: `sk-${'A1b2C3d4E5f6G7h8I9j0K1'}` }; },
    },
    {
      name: 'op_uri_marker',
      expected: 'unsafe_provenance_op_uri',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /unsafe provenance.*op_uri/i,
      mutate: (s) => { s.opdomp = { tool: 'rosebuttonapk', transport: 'native', source: `op://${'vault/item/credential'}` }; },
    },
    {
      name: 'signed_url_query',
      expected: 'unsafe_provenance_signed_url_query',
      asset: pngBase,
      expectedName: 'image.png',
      pattern: /unsafe provenance.*signed_url_query/i,
      mutate: (s) => { s.evidence = `https://${'cdn.example.test/a.png?Signature=abc'}`; },
    },
  ];

  const negativeResults = [];
  for (const testCase of negativeCases) {
    const sidecar = clone(testCase.asset.sidecar);
    testCase.mutate(sidecar);
    let rejected = false;
    let error = null;
    let patternOk = false;
    try {
      validateGeneratedAssetSidecar(sidecar, testCase.asset.bytes, { expectedName: testCase.expectedName });
      problems.push(`${testCase.name}: malformed sidecar was accepted`);
    } catch (err) {
      rejected = true;
      const rawMessage = err?.message || String(err);
      error = sanitizeSecretText(rawMessage).slice(0, 160);
      patternOk = testCase.pattern.test(rawMessage);
      if (!rejected || !patternOk) {
        problems.push(`${testCase.name}: error "${error}" did not match expected ${testCase.expected}`);
      }
    }
    negativeResults.push({
      name: testCase.name,
      expected: testCase.expected,
      rejected,
      error,
      ok: rejected && patternOk,
    });
  }

  const secretLabels = SIDECAR_SECRET_VALUE_PATTERNS.map((p) => p.label);
  const secretNegativeNames = new Set([
    'secret_marker_extra_field',
    'secret_key_field',
    'api_key_marker',
    'op_uri_marker',
    'signed_url_query',
  ]);
  const secretRejected = negativeResults.filter((r) => secretNegativeNames.has(r.name) && r.rejected).length;
  evidence.generated_asset_contract = {
    schema_version: 1,
    sidecar_size_cap_bytes: SIDECAR_MAX_BYTES,
    valid_cases: validCases,
    negative_cases: negativeResults,
    secret_guard: {
      patterns: [...secretLabels, 'secret_key'],
      negative_cases: secretNegativeNames.size,
      rejected: secretRejected,
      raw_values_logged: false,
      ok: secretRejected === secretNegativeNames.size,
    },
    ok: problems.length === 0,
  };
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { detail: `${validCases.length} valid generated image sidecars (${validCases.map((v) => v.name).join(', ')}) verified; ${negativeResults.length} negative contract cases rejected; sidecar cap ${SIDECAR_MAX_BYTES} bytes; secret/signed-URL guard labels=${[...secretLabels, 'secret_key'].join('/')}` };
}

// ---------------------------------------------------------------------------
// Optional modes: live-free catalog GET + guarded paid generation
// ---------------------------------------------------------------------------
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
    : `/fast/scratch/rbx-r4/tmp/verify-image/paid-${new Date().toISOString().replace(/[:.]/g, '-')}`;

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
  await runCheck('imageEditsDryRun', () => checkImageEditsDryRun({ root, fixturesDir, evidence }));
  await runCheck('jpegWebpHeaderContracts', () => checkJpegWebpHeaderContracts({ root, evidence }));
  await runCheck('generatedAssetSidecarContract', () => checkGeneratedAssetSidecarContract({ evidence }));
  if (golden) await runCheck('studioInspectorParity', () => checkStudioInspectorParity({ root, golden, evidence }));
  else addCheck('studioInspectorParity', 'FAIL', 'golden.json unavailable');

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
