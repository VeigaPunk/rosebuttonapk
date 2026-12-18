// Straight-alpha PNG decoder shared by the offline Android xxt page and Node verification.
//
// Canvas 2D round-trips premultiply alpha: transparent pixels lose their RGB and
// semi-transparent pixels shift by a channel (e.g. [68,85,102,128] -> [68,86,102,128],
// [0,0,255,0] -> [0,0,0,0]). This decoder reads the PNG chunks directly, inflates IDAT with
// DecompressionStream and returns the exact stored RGBA8 samples. PNGs that need the browser
// decoder (interlaced, or an environment without DecompressionStream) return null so callers
// can fall back to the canvas path. Invalid/corrupt PNGs throw.

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const VALID_BIT_DEPTHS = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const COLOR_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const MAX_CHUNK_LENGTH = 0x7fffffff;
const INFLATE_PREALLOC_LIMIT = 64 * 1024 * 1024;

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readU32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return null;
}

async function inflateZlib(bytes, maxBytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const out = maxBytes <= INFLATE_PREALLOC_LIMIT ? new Uint8Array(maxBytes) : null;
  const chunks = out ? null : [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkBytes = value.byteLength;
      if (total + chunkBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`inflated data exceeds expected ${maxBytes} bytes`);
      }
      if (out) out.set(value, total);
      else chunks.push(value);
      total += chunkBytes;
    }
  } finally {
    reader.releaseLock();
  }
  if (out) return total === maxBytes ? out : out.subarray(0, total);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/**
 * Decode a PNG to straight RGBA8.
 *
 * @param {Uint8Array|ArrayBuffer} input PNG bytes.
 * @param {{ maxPixels?: number }} [options] Maximum accepted width*height.
 * @returns {Promise<{ width: number, height: number, rgba: Uint8ClampedArray } | null>} null when
 *   the PNG needs the browser fallback (valid interlaced PNG or no DecompressionStream).
 */
export async function decodePngStraight(input, options = {}) {
  if (typeof DecompressionStream !== "function" || typeof Blob !== "function") return null;
  const bytes = toBytes(input);
  if (!bytes) throw new Error("PNG decode expects bytes.");
  if (bytes.length < 8 || SIGNATURE.some((byte, index) => bytes[index] !== byte)) {
    throw new Error("not a PNG");
  }
  const maxPixels = Number.isFinite(options.maxPixels) ? options.maxPixels : Infinity;

  let ihdr = null;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let idatBytes = 0;
  let sawIdat = false;
  let idatEnded = false;
  let sawIend = false;
  let offset = 8;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new Error("truncated PNG chunk header");
    const length = readU32(bytes, offset);
    if (length > MAX_CHUNK_LENGTH) throw new Error("invalid PNG chunk length");
    const typeOffset = offset + 4;
    const dataOffset = offset + 8;
    const crcOffset = dataOffset + length;
    const next = crcOffset + 4;
    if (next > bytes.length) throw new Error("truncated PNG chunk");
    let type = "";
    for (let i = 0; i < 4; i += 1) {
      const code = bytes[typeOffset + i];
      if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) throw new Error("invalid PNG chunk type");
      type += String.fromCharCode(code);
    }
    if (crc32(bytes, typeOffset, crcOffset) !== readU32(bytes, crcOffset)) {
      throw new Error(`PNG CRC mismatch in ${type} chunk`);
    }
    const data = bytes.subarray(dataOffset, crcOffset);
    offset = next;

    if (!ihdr && type !== "IHDR") throw new Error("PNG first chunk must be IHDR");
    if (sawIdat && type !== "IDAT") idatEnded = true;

    if (type === "IHDR") {
      if (ihdr) throw new Error("duplicate IHDR chunk");
      if (data.length !== 13) throw new Error("invalid IHDR length");
      const width = readU32(data, 0);
      const height = readU32(data, 4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (width === 0 || height === 0) throw new Error("PNG has zero dimensions");
      if (compression !== 0) throw new Error(`unsupported PNG compression method ${compression}`);
      if (filterMethod !== 0) throw new Error(`unsupported PNG filter method ${filterMethod}`);
      if (!Object.prototype.hasOwnProperty.call(VALID_BIT_DEPTHS, colorType) || !VALID_BIT_DEPTHS[colorType].includes(bitDepth)) {
        throw new Error(`unsupported PNG color type ${colorType} / bit depth ${bitDepth}`);
      }
      if (interlace !== 0 && interlace !== 1) throw new Error(`invalid PNG interlace method ${interlace}`);
      if (width * height > maxPixels) {
        const error = new Error(`PNG image ${width}×${height} exceeds ${maxPixels} pixels`);
        error.code = "PNG_TOO_LARGE";
        error.width = width;
        error.height = height;
        throw error;
      }
      if (interlace === 1) return null;
      ihdr = { width, height, bitDepth, colorType };
    } else if (type === "PLTE") {
      if (sawIdat) throw new Error("PNG PLTE chunk must appear before IDAT");
      if (palette) throw new Error("duplicate PLTE chunk");
      if (trns) throw new Error("PNG PLTE chunk must appear before tRNS");
      if (ihdr.colorType === 0 || ihdr.colorType === 4) throw new Error("PLTE chunk forbidden for grayscale");
      if (data.length === 0 || data.length % 3 !== 0 || data.length > 768) {
        throw new Error(`invalid PLTE length ${data.length}`);
      }
      if (ihdr.colorType === 3 && data.length / 3 > 1 << ihdr.bitDepth) {
        throw new Error("PLTE has more entries than the bit depth allows");
      }
      palette = data;
    } else if (type === "tRNS") {
      if (sawIdat) throw new Error("PNG tRNS chunk must appear before IDAT");
      if (trns) throw new Error("duplicate tRNS chunk");
      if (ihdr.colorType === 4 || ihdr.colorType === 6) throw new Error("tRNS chunk forbidden for alpha color types");
      if (ihdr.colorType === 0 && data.length !== 2) throw new Error("invalid tRNS length for grayscale");
      if (ihdr.colorType === 2 && data.length !== 6) throw new Error("invalid tRNS length for truecolor");
      if (ihdr.colorType === 3) {
        if (!palette) throw new Error("tRNS chunk for palette image must follow PLTE");
        if (data.length === 0 || data.length > palette.length / 3) throw new Error("invalid tRNS length for palette");
      }
      trns = data;
    } else if (type === "IDAT") {
      if (idatEnded) throw new Error("IDAT chunks are not contiguous");
      sawIdat = true;
      idatParts.push(data);
      idatBytes += data.length;
    } else if (type === "IEND") {
      if (data.length !== 0) throw new Error("invalid IEND length");
      sawIend = true;
      if (offset !== bytes.length) throw new Error("trailing bytes after IEND");
      break;
    } else if (type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90) {
      throw new Error(`unknown critical chunk ${type}`);
    }
  }

  if (!ihdr) throw new Error("missing IHDR chunk");
  if (!sawIend) throw new Error("missing IEND chunk");
  if (!sawIdat || idatParts.length === 0) throw new Error("missing IDAT chunk");
  if (ihdr.colorType === 3 && !palette) throw new Error("missing PLTE chunk for palette image");

  const { width, height, bitDepth, colorType } = ihdr;
  const channels = COLOR_CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const stride = rowBytes + 1;
  const expectedRaw = height * stride;

  let compressed;
  if (idatParts.length === 1) {
    compressed = idatParts[0];
  } else {
    compressed = new Uint8Array(idatBytes);
    let cursor = 0;
    for (const part of idatParts) {
      compressed.set(part, cursor);
      cursor += part.length;
    }
  }
  let inflated;
  try {
    inflated = await inflateZlib(compressed, expectedRaw);
  } catch (error) {
    throw new Error(`PNG IDAT inflate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (inflated.length !== expectedRaw) {
    throw new Error(`PNG decompressed ${inflated.length} bytes, expected ${expectedRaw}`);
  }

  // Unfilter in place: each scanline keeps its filter byte at rowStart - 1, so the
  // previous unfiltered row begins exactly `stride` bytes before the current row.
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * stride;
    const filter = inflated[srcRow];
    if (filter > 4) throw new Error(`invalid PNG filter ${filter} on row ${y}`);
    const rowStart = srcRow + 1;
    if (filter === 0) continue;
    if (filter === 1) {
      for (let x = bpp; x < rowBytes; x += 1) {
        inflated[rowStart + x] = (inflated[rowStart + x] + inflated[rowStart + x - bpp]) & 0xff;
      }
    } else if (filter === 2) {
      if (y === 0) continue;
      const prevStart = rowStart - stride;
      for (let x = 0; x < rowBytes; x += 1) {
        inflated[rowStart + x] = (inflated[rowStart + x] + inflated[prevStart + x]) & 0xff;
      }
    } else if (filter === 3) {
      if (y === 0) {
        for (let x = bpp; x < rowBytes; x += 1) {
          inflated[rowStart + x] = (inflated[rowStart + x] + (inflated[rowStart + x - bpp] >> 1)) & 0xff;
        }
      } else {
        const prevStart = rowStart - stride;
        for (let x = 0; x < bpp; x += 1) {
          inflated[rowStart + x] = (inflated[rowStart + x] + (inflated[prevStart + x] >> 1)) & 0xff;
        }
        for (let x = bpp; x < rowBytes; x += 1) {
          inflated[rowStart + x] = (inflated[rowStart + x] + ((inflated[rowStart + x - bpp] + inflated[prevStart + x]) >> 1)) & 0xff;
        }
      }
    } else if (y === 0) {
      // Paeth with up = upLeft = 0 reduces to Sub (predictor 0 for x < bpp, left otherwise).
      for (let x = bpp; x < rowBytes; x += 1) {
        inflated[rowStart + x] = (inflated[rowStart + x] + inflated[rowStart + x - bpp]) & 0xff;
      }
    } else {
      const prevStart = rowStart - stride;
      // For x < bpp, left = upLeft = 0, so the Paeth predictor is always up.
      for (let x = 0; x < bpp; x += 1) {
        inflated[rowStart + x] = (inflated[rowStart + x] + inflated[prevStart + x]) & 0xff;
      }
      for (let x = bpp; x < rowBytes; x += 1) {
        const left = inflated[rowStart + x - bpp];
        const above = inflated[prevStart + x];
        const aboveLeft = inflated[prevStart + x - bpp];
        // Select the Paeth predictor branchlessly with the same tie-breaking as
        // `paeth(left, above, aboveLeft)` (prefer left, then above, then aboveLeft).
        const d1 = above - aboveLeft;
        const d2 = left - aboveLeft;
        const pa = Math.abs(d1);
        const pb = Math.abs(d2);
        const pc = Math.abs(d1 + d2);
        const pickLeft = (pa <= pb) & (pa <= pc);
        const pickAbove = pb <= pc;
        const maskLeft = -pickLeft;
        const maskAbove = -(pickAbove & (1 - pickLeft));
        const maskC = ~(maskLeft | maskAbove);
        const predictor = (left & maskLeft) | (above & maskAbove) | (aboveLeft & maskC);
        inflated[rowStart + x] = (inflated[rowStart + x] + predictor) & 0xff;
      }
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const outStride = width * 4;
  const paletteEntries = palette ? palette.length / 3 : 0;
  const trnsGray = colorType === 0 && trns ? (trns[0] << 8) | trns[1] : -1;
  const trnsRgb = colorType === 2 && trns
    ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]]
    : null;

  if (colorType === 6) {
    if (bitDepth === 8) {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        rgba.set(inflated.subarray(rowOffset, rowOffset + rowBytes), y * outStride);
      }
    } else {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const p = rowOffset + x * 8;
          const out = outRow + x * 4;
          rgba[out] = inflated[p];
          rgba[out + 1] = inflated[p + 2];
          rgba[out + 2] = inflated[p + 4];
          rgba[out + 3] = inflated[p + 6];
        }
      }
    }
  } else if (colorType === 2) {
    if (bitDepth === 8) {
      if (trnsRgb) {
        const tr = trnsRgb[0];
        const tg = trnsRgb[1];
        const tb = trnsRgb[2];
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * stride + 1;
          const outRow = y * outStride;
          for (let x = 0; x < width; x += 1) {
            const p = rowOffset + x * 3;
            const out = outRow + x * 4;
            const r = inflated[p];
            const g = inflated[p + 1];
            const b = inflated[p + 2];
            rgba[out] = r;
            rgba[out + 1] = g;
            rgba[out + 2] = b;
            rgba[out + 3] = r === tr && g === tg && b === tb ? 0 : 255;
          }
        }
      } else {
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * stride + 1;
          const outRow = y * outStride;
          for (let x = 0; x < width; x += 1) {
            const p = rowOffset + x * 3;
            const out = outRow + x * 4;
            rgba[out] = inflated[p];
            rgba[out + 1] = inflated[p + 1];
            rgba[out + 2] = inflated[p + 2];
            rgba[out + 3] = 255;
          }
        }
      }
    } else {
      if (trnsRgb) {
        const tr = trnsRgb[0];
        const tg = trnsRgb[1];
        const tb = trnsRgb[2];
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * stride + 1;
          const outRow = y * outStride;
          for (let x = 0; x < width; x += 1) {
            const p = rowOffset + x * 6;
            const out = outRow + x * 4;
            const r = (inflated[p] << 8) | inflated[p + 1];
            const g = (inflated[p + 2] << 8) | inflated[p + 3];
            const b = (inflated[p + 4] << 8) | inflated[p + 5];
            rgba[out] = r >> 8;
            rgba[out + 1] = g >> 8;
            rgba[out + 2] = b >> 8;
            rgba[out + 3] = r === tr && g === tg && b === tb ? 0 : 255;
          }
        }
      } else {
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * stride + 1;
          const outRow = y * outStride;
          for (let x = 0; x < width; x += 1) {
            const p = rowOffset + x * 6;
            const out = outRow + x * 4;
            rgba[out] = inflated[p];
            rgba[out + 1] = inflated[p + 2];
            rgba[out + 2] = inflated[p + 4];
            rgba[out + 3] = 255;
          }
        }
      }
    }
  } else if (colorType === 3) {
    if (bitDepth === 8) {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const index = inflated[rowOffset + x];
          if (index >= paletteEntries) throw new Error(`palette index ${index} out of range at (${x},${y})`);
          const out = outRow + x * 4;
          const pi = index * 3;
          rgba[out] = palette[pi];
          rgba[out + 1] = palette[pi + 1];
          rgba[out + 2] = palette[pi + 2];
          rgba[out + 3] = trns && index < trns.length ? trns[index] : 255;
        }
      }
    } else {
      const mask = (1 << bitDepth) - 1;
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const bitOffset = x * bitDepth;
          const byte = inflated[rowOffset + (bitOffset >> 3)];
          const index = (byte >> (8 - bitDepth - (bitOffset & 7))) & mask;
          if (index >= paletteEntries) throw new Error(`palette index ${index} out of range at (${x},${y})`);
          const out = outRow + x * 4;
          const pi = index * 3;
          rgba[out] = palette[pi];
          rgba[out + 1] = palette[pi + 1];
          rgba[out + 2] = palette[pi + 2];
          rgba[out + 3] = trns && index < trns.length ? trns[index] : 255;
        }
      }
    }
  } else if (colorType === 0) {
    if (bitDepth === 8) {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const value = inflated[rowOffset + x];
          const out = outRow + x * 4;
          rgba[out] = value;
          rgba[out + 1] = value;
          rgba[out + 2] = value;
          rgba[out + 3] = trns && value === trnsGray ? 0 : 255;
        }
      }
    } else if (bitDepth === 16) {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const p = rowOffset + x * 2;
          const value = inflated[p];
          const sample = (value << 8) | inflated[p + 1];
          const out = outRow + x * 4;
          rgba[out] = value;
          rgba[out + 1] = value;
          rgba[out + 2] = value;
          rgba[out + 3] = trns && sample === trnsGray ? 0 : 255;
        }
      }
    } else {
      const mask = (1 << bitDepth) - 1;
      const scale = new Uint8Array(mask + 1);
      for (let i = 0; i <= mask; i += 1) scale[i] = Math.round((i * 255) / mask);
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const bitOffset = x * bitDepth;
          const byte = inflated[rowOffset + (bitOffset >> 3)];
          const sample = (byte >> (8 - bitDepth - (bitOffset & 7))) & mask;
          const value = scale[sample];
          const out = outRow + x * 4;
          rgba[out] = value;
          rgba[out + 1] = value;
          rgba[out + 2] = value;
          rgba[out + 3] = trns && sample === trnsGray ? 0 : 255;
        }
      }
    }
  } else {
    // colorType === 4: grayscale + alpha
    if (bitDepth === 8) {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const p = rowOffset + x * 2;
          const gray = inflated[p];
          const out = outRow + x * 4;
          rgba[out] = gray;
          rgba[out + 1] = gray;
          rgba[out + 2] = gray;
          rgba[out + 3] = inflated[p + 1];
        }
      }
    } else {
      for (let y = 0; y < height; y += 1) {
        const rowOffset = y * stride + 1;
        const outRow = y * outStride;
        for (let x = 0; x < width; x += 1) {
          const p = rowOffset + x * 4;
          const gray = inflated[p];
          const out = outRow + x * 4;
          rgba[out] = gray;
          rgba[out + 1] = gray;
          rgba[out + 2] = gray;
          rgba[out + 3] = inflated[p + 2];
        }
      }
    }
  }

  return { width, height, rgba };
}
