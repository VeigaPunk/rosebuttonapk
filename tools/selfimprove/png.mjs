// Minimal dependency-free PNG decoder for the self-improvement pixel target.
//
// Node ESM with a single builtin dependency (`node:zlib`). Decodes
// non-interlaced PNGs into 8-bit RGBA:
//   - color types 0 (grey), 2 (RGB), 3 (palette), 4 (grey+alpha), 6 (RGBA)
//   - bit depths 1/2/4/8/16 where valid per the PNG spec (16-bit keeps the
//     high-order byte; tRNS comparisons use the full 16-bit sample)
//   - all five scanline filters, multiple consecutive IDAT chunks, tRNS
//   - strict chunk framing, length and CRC validation (all chunks), IHDR must
//     be first, IEND must be last with no trailing bytes.
// Interlaced (Adam7) images and unsupported formats are rejected with a
// PngError carrying a stable `code`.
//
// Decoding writes pixels straight into a typed-array output buffer and
// `readPngPixel` stops unfiltering at the target row while still validating
// the complete file (chunk framing, CRCs, palette indices and every scanline
// filter byte). This differs deliberately from rosebuttonxxt/tools/png.mjs,
// which skips CRC validation of ignored ancillary chunks and uses
// ERR_PNG_NO_IHDR / ERR_PNG_PIXEL_DATA_TOO_LARGE for two cases: this decoder
// keeps strict CRC checks and its own stable error codes.
//
// Exports:
//   decodePngBytes(bytes)      -> { width, height, rgba: Uint8Array }
//   readPng(bytes)             -> same (alias)
//   readPngPixel(bytes, x, y)  -> { width, height, rgba: [r, g, b, a] }
//   pngSize(bytes)             -> { width, height } (validates PNG signature + IHDR)
//   crc32(bytes)               -> unsigned 32-bit CRC-32 (uses node:zlib crc32 when available)
//   PngError                   -> Error subclass { name: "PngError", code: "ERR_PNG_*" }
//
// Stable error codes:
//   ERR_PNG_COORDS         invalid pixel coordinates for readPngPixel
//   ERR_PNG_SIGNATURE      missing/invalid 8-byte signature or non-byte input
//   ERR_PNG_TRUNCATED      truncated file/chunk or truncated inflated pixel data
//   ERR_PNG_CRC            chunk CRC mismatch
//   ERR_PNG_CHUNK          invalid chunk framing/type/length or non-empty IEND
//   ERR_PNG_IHDR           missing/duplicate/malformed IHDR or invalid compression/filter/interlace field
//   ERR_PNG_DIMENSIONS     zero width or height
//   ERR_PNG_TOO_LARGE      dimension > 65535 or width*height > 33,554,432 (bomb bound)
//   ERR_PNG_COLOR_TYPE     unsupported color type
//   ERR_PNG_BIT_DEPTH      unsupported bit depth (individually or for the color type)
//   ERR_PNG_INTERLACE      interlaced (Adam7) PNG is not supported
//   ERR_PNG_NO_IDAT        PNG has no IDAT chunk
//   ERR_PNG_NO_IEND        PNG has no IEND chunk
//   ERR_PNG_TRAILING       trailing bytes after IEND
//   ERR_PNG_ORDER          chunk ordering violation (non-consecutive IDAT, PLTE/tRNS after IDAT, ...)
//   ERR_PNG_PLTE           missing/duplicate/invalid PLTE chunk
//   ERR_PNG_TRNS           duplicate/invalid tRNS chunk
//   ERR_PNG_CRITICAL_CHUNK unknown critical chunk
//   ERR_PNG_ZLIB           corrupt zlib stream
//   ERR_PNG_IDAT           extra inflated pixel data or extra compressed bytes after the zlib stream
//   ERR_PNG_FILTER         invalid scanline filter byte
//   ERR_PNG_PALETTE        palette index out of range

import * as zlib from "node:zlib";

const { inflateSync } = zlib;
const nativeCrc32 = typeof zlib.crc32 === "function" ? zlib.crc32 : null;
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const VALID_BIT_DEPTHS = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const ALL_BIT_DEPTHS = [1, 2, 4, 8, 16];
const GREY_LUTS = {
  1: Uint8Array.of(0, 255),
  2: Uint8Array.of(0, 85, 170, 255),
  4: Uint8Array.from({ length: 16 }, (_, index) => index * 17),
};
const MAX_DIMENSION = 65535;
const MAX_PIXELS = 33_554_432; // 2^25 pixels -> at most 128 MiB of decoded RGBA

/** PNG format/integrity error. `code` is a stable ERR_PNG_* string. */
export class PngError extends Error {
  constructor(message, code = "ERR_PNG") {
    super(message);
    this.name = "PngError";
    this.code = code;
  }
}

function signatureError() {
  return new PngError("not a PNG file", "ERR_PNG_SIGNATURE");
}

function truncatedError() {
  return new PngError("truncated PNG chunk", "ERR_PNG_TRUNCATED");
}

function crcError(type) {
  return new PngError(`corrupt PNG chunk ${type}: CRC mismatch`, "ERR_PNG_CRC");
}

function orderError(message) {
  return new PngError(message, "ERR_PNG_ORDER");
}

function plteError(message) {
  return new PngError(message, "ERR_PNG_PLTE");
}

function trnsError(message) {
  return new PngError(message, "ERR_PNG_TRNS");
}

function asBufferView(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  throw signatureError();
}

function checkDimensions(width, height) {
  if (width === 0 || height === 0) {
    throw new PngError(`invalid PNG dimensions: ${width}x${height}`, "ERR_PNG_DIMENSIONS");
  }
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new PngError(
      `PNG dimensions too large: ${width}x${height} (limit ${MAX_DIMENSION})`,
      "ERR_PNG_TOO_LARGE",
    );
  }
  if (width * height > MAX_PIXELS) {
    throw new PngError(
      `PNG image too large: ${width}x${height} pixels (limit ${MAX_PIXELS})`,
      "ERR_PNG_TOO_LARGE",
    );
  }
}

function readHeader(input) {
  const buffer = asBufferView(input);
  if (buffer.length < SIGNATURE.length) throw signatureError();
  for (let index = 0; index < SIGNATURE.length; index += 1) {
    if (buffer[index] !== SIGNATURE[index]) throw signatureError();
  }
  if (buffer.length < 16) throw truncatedError();
  if (buffer.toString("latin1", 12, 16) !== "IHDR") {
    throw new PngError("PNG has no IHDR chunk (IHDR must be first)", "ERR_PNG_IHDR");
  }
  const ihdrLength = buffer.readUInt32BE(8);
  if (ihdrLength !== 13) {
    throw new PngError(`invalid PNG IHDR chunk length: ${ihdrLength}`, "ERR_PNG_IHDR");
  }
  if (buffer.length < 33) throw truncatedError();
  if (buffer.readUInt32BE(29) !== crc32Range(buffer, 12, 29)) throw crcError("IHDR");

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  checkDimensions(width, height);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const compressionMethod = buffer[26];
  const filterMethod = buffer[27];
  const interlaceMethod = buffer[28];
  if (compressionMethod !== 0) {
    throw new PngError(`unsupported PNG compression method: ${compressionMethod}`, "ERR_PNG_IHDR");
  }
  if (filterMethod !== 0) {
    throw new PngError(`unsupported PNG filter method: ${filterMethod}`, "ERR_PNG_IHDR");
  }
  if (interlaceMethod > 1) {
    throw new PngError(`invalid PNG interlace method: ${interlaceMethod}`, "ERR_PNG_IHDR");
  }
  return { buffer, width, height, bitDepth, colorType, interlaceMethod };
}

function validateFormat({ bitDepth, colorType, interlaceMethod }) {
  if (!ALL_BIT_DEPTHS.includes(bitDepth)) {
    throw new PngError(`unsupported PNG bit depth: ${bitDepth}`, "ERR_PNG_BIT_DEPTH");
  }
  const channels = COLOR_CHANNELS[colorType];
  if (channels === undefined) {
    throw new PngError(`unsupported PNG color type: ${colorType}`, "ERR_PNG_COLOR_TYPE");
  }
  if (!VALID_BIT_DEPTHS[colorType].includes(bitDepth)) {
    throw new PngError(
      `unsupported PNG bit depth: ${bitDepth} for color type ${colorType}`,
      "ERR_PNG_BIT_DEPTH",
    );
  }
  if (interlaceMethod !== 0) {
    throw new PngError("interlaced PNGs are not supported", "ERR_PNG_INTERLACE");
  }
}

function isAsciiLetter(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function inflateProblem(error) {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (code === "ERR_BUFFER_TOO_LARGE") {
    return new PngError("extra PNG pixel data", "ERR_PNG_IDAT");
  }
  if (code === "Z_BUF_ERROR") {
    return new PngError("truncated PNG pixel data", "ERR_PNG_TRUNCATED");
  }
  const message = error instanceof Error ? error.message : String(error);
  return new PngError(`corrupt PNG compressed data: ${message}`, "ERR_PNG_ZLIB");
}

function parseChunks(header) {
  const { buffer, width, height, bitDepth, colorType } = header;
  const channels = COLOR_CHANNELS[colorType];
  const stride = Math.ceil((width * channels * bitDepth) / 8);
  const expectedRaw = height * (stride + 1);

  let offset = 33;
  let sawPlte = false;
  let plte = null;
  let trns = null;
  let sawIdat = false;
  let idatEnded = false;
  let sawIend = false;
  const idat = [];
  let idatLength = 0;

  while (offset < buffer.length) {
    if (offset + 12 > buffer.length) throw truncatedError();
    const length = buffer.readUInt32BE(offset);
    if (length > 0x7fffffff) {
      throw new PngError(`invalid PNG chunk length: ${length}`, "ERR_PNG_CHUNK");
    }
    const typeOffset = offset + 4;
    for (let index = 0; index < 4; index += 1) {
      if (!isAsciiLetter(buffer[typeOffset + index])) {
        throw new PngError("invalid PNG chunk type", "ERR_PNG_CHUNK");
      }
    }
    const type = buffer.toString("latin1", typeOffset, typeOffset + 4);
    const dataOffset = offset + 8;
    const dataEnd = dataOffset + length;
    const next = dataEnd + 4;
    if (next > buffer.length) throw truncatedError();
    if (crc32Range(buffer, typeOffset, dataEnd) !== buffer.readUInt32BE(dataEnd)) {
      throw crcError(type);
    }
    const data = buffer.subarray(dataOffset, dataEnd);
    const critical = (buffer[typeOffset] & 0x20) === 0;
    if (type !== "IDAT" && sawIdat) idatEnded = true;

    if (type === "IHDR") {
      throw new PngError("PNG has duplicate IHDR chunk", "ERR_PNG_IHDR");
    }

    if (type === "IEND") {
      if (length !== 0) {
        throw new PngError(`invalid PNG IEND chunk length: ${length}`, "ERR_PNG_CHUNK");
      }
      sawIend = true;
      offset = next;
      if (offset !== buffer.length) {
        throw new PngError("PNG has trailing data after IEND chunk", "ERR_PNG_TRAILING");
      }
      break;
    }

    if (type === "PLTE") {
      if (sawIdat) throw orderError("PLTE chunk must precede IDAT");
      if (sawPlte) throw plteError("PNG has duplicate PLTE chunk");
      if (colorType === 0 || colorType === 4) {
        throw plteError(`invalid PNG PLTE chunk for color type ${colorType}`);
      }
      if (length === 0 || length % 3 !== 0 || length > 768) {
        throw plteError("invalid PNG PLTE chunk");
      }
      if (bitDepth < 8 && length / 3 > 1 << bitDepth) {
        throw plteError("invalid PNG PLTE chunk");
      }
      if (trns !== null) throw orderError("PLTE chunk must precede tRNS");
      sawPlte = true;
      plte = data;
      offset = next;
      continue;
    }

    if (type === "tRNS") {
      if (sawIdat) throw orderError("tRNS chunk must precede IDAT");
      if (trns !== null) throw trnsError("PNG has duplicate tRNS chunk");
      if (colorType === 4 || colorType === 6) {
        throw trnsError(`invalid PNG tRNS chunk for color type ${colorType}`);
      }
      if (colorType === 0) {
        if (length !== 2) throw trnsError("invalid PNG tRNS chunk");
        const grey = data.readUInt16BE(0);
        const maximum = bitDepth === 16 ? 65535 : (1 << bitDepth) - 1;
        if (grey > maximum) throw trnsError("invalid PNG tRNS chunk");
        trns = { grey };
      } else if (colorType === 2) {
        if (length !== 6) throw trnsError("invalid PNG tRNS chunk");
        const red = data.readUInt16BE(0);
        const green = data.readUInt16BE(2);
        const blue = data.readUInt16BE(4);
        const maximum = bitDepth === 16 ? 65535 : 255;
        if (red > maximum || green > maximum || blue > maximum) {
          throw trnsError("invalid PNG tRNS chunk");
        }
        trns = { red, green, blue };
      } else {
        if (!sawPlte) throw orderError("tRNS chunk must follow PLTE");
        if (length === 0 || length > plte.length / 3) {
          throw trnsError("invalid PNG tRNS chunk");
        }
        trns = { palette: data };
      }
      offset = next;
      continue;
    }

    if (type === "IDAT") {
      if (idatEnded) throw orderError("PNG IDAT chunks must be consecutive");
      if (colorType === 3 && !sawPlte) throw orderError("PLTE chunk must precede IDAT");
      sawIdat = true;
      idat.push(data);
      idatLength += length;
      offset = next;
      continue;
    }

    if (critical) {
      throw new PngError(`unsupported PNG critical chunk: ${type}`, "ERR_PNG_CRITICAL_CHUNK");
    }
    offset = next;
  }

  if (!sawIend) throw new PngError("PNG has no IEND chunk", "ERR_PNG_NO_IEND");
  if (colorType === 3 && !sawPlte) throw plteError("PNG palette image has no PLTE chunk");
  if (idat.length === 0) throw new PngError("PNG has no IDAT chunk", "ERR_PNG_NO_IDAT");

  const compressed = idat.length === 1 ? idat[0] : Buffer.concat(idat, idatLength);
  let inflated;
  try {
    inflated = inflateSync(compressed, { maxOutputLength: expectedRaw, info: true });
  } catch (error) {
    throw inflateProblem(error);
  }
  const raw = Buffer.isBuffer(inflated) ? inflated : inflated.buffer;
  const bytesWritten =
    inflated && typeof inflated === "object" && inflated.engine
      ? inflated.engine.bytesWritten
      : null;
  if (typeof bytesWritten === "number" && bytesWritten !== compressed.length) {
    throw new PngError("extra data in PNG IDAT stream", "ERR_PNG_IDAT");
  }
  if (raw.length < expectedRaw) {
    throw new PngError("truncated PNG pixel data", "ERR_PNG_TRUNCATED");
  }
  if (raw.length > expectedRaw) {
    throw new PngError("extra PNG pixel data", "ERR_PNG_IDAT");
  }

  return { width, height, bitDepth, colorType, raw, plte, trns };
}

function unfilterRow(raw, rowStart, previousStart, stride, bytesPerPixel) {
  const filter = raw[rowStart];
  if (filter === 0) return;
  const line = raw.subarray(rowStart + 1, rowStart + 1 + stride);
  const first = Math.min(bytesPerPixel, stride);
  if (filter === 1) {
    for (let x = first; x < stride; x += 1) {
      line[x] = (line[x] + line[x - bytesPerPixel]) & 0xff;
    }
    return;
  }
  if (filter === 2) {
    if (previousStart < 0) return;
    const previous = raw.subarray(previousStart + 1, previousStart + 1 + stride);
    for (let x = 0; x < stride; x += 1) {
      line[x] = (line[x] + previous[x]) & 0xff;
    }
    return;
  }
  if (filter === 3) {
    if (previousStart < 0) {
      for (let x = first; x < stride; x += 1) {
        line[x] = (line[x] + (line[x - bytesPerPixel] >> 1)) & 0xff;
      }
      return;
    }
    const previous = raw.subarray(previousStart + 1, previousStart + 1 + stride);
    for (let x = 0; x < first; x += 1) {
      line[x] = (line[x] + (previous[x] >> 1)) & 0xff;
    }
    for (let x = first; x < stride; x += 1) {
      line[x] = (line[x] + ((line[x - bytesPerPixel] + previous[x]) >> 1)) & 0xff;
    }
    return;
  }
  if (filter === 4) {
    if (previousStart < 0) {
      for (let x = first; x < stride; x += 1) {
        line[x] = (line[x] + line[x - bytesPerPixel]) & 0xff;
      }
      return;
    }
    const previous = raw.subarray(previousStart + 1, previousStart + 1 + stride);
    for (let x = 0; x < first; x += 1) {
      line[x] = (line[x] + previous[x]) & 0xff;
    }
    for (let x = first; x < stride; x += 1) {
      const left = line[x - bytesPerPixel];
      const above = previous[x];
      const aboveLeft = previous[x - bytesPerPixel];
      // Select the Paeth predictor branchlessly to avoid data-dependent branches.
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
      line[x] = (line[x] + predictor) & 0xff;
    }
    return;
  }
  throw new PngError(`unsupported PNG filter type: ${filter}`, "ERR_PNG_FILTER");
}

function paletteIndexOutOfRange() {
  return new PngError("PNG palette index out of range", "ERR_PNG_PALETTE");
}

function pixelFromLine({ raw, bitDepth, colorType, plte, trns }, lineStart, x) {
  if (colorType === 6) {
    if (bitDepth === 8) {
      const source = lineStart + x * 4;
      return [raw[source], raw[source + 1], raw[source + 2], raw[source + 3]];
    }
    const source = lineStart + x * 8;
    return [raw[source], raw[source + 2], raw[source + 4], raw[source + 6]];
  }
  if (colorType === 2) {
    if (bitDepth === 8) {
      const source = lineStart + x * 3;
      const red = raw[source];
      const green = raw[source + 1];
      const blue = raw[source + 2];
      const alpha =
        trns !== null && red === trns.red && green === trns.green && blue === trns.blue ? 0 : 255;
      return [red, green, blue, alpha];
    }
    const source = lineStart + x * 6;
    const red16 = (raw[source] << 8) | raw[source + 1];
    const green16 = (raw[source + 2] << 8) | raw[source + 3];
    const blue16 = (raw[source + 4] << 8) | raw[source + 5];
    const alpha =
      trns !== null && red16 === trns.red && green16 === trns.green && blue16 === trns.blue
        ? 0
        : 255;
    return [raw[source], raw[source + 2], raw[source + 4], alpha];
  }
  if (colorType === 0) {
    if (bitDepth === 8) {
      const sample = raw[lineStart + x];
      const alpha = trns !== null && sample === trns.grey ? 0 : 255;
      return [sample, sample, sample, alpha];
    }
    if (bitDepth === 16) {
      const source = lineStart + x * 2;
      const sample = (raw[source] << 8) | raw[source + 1];
      const grey = raw[source];
      const alpha = trns !== null && sample === trns.grey ? 0 : 255;
      return [grey, grey, grey, alpha];
    }
    const bitOffset = x * bitDepth;
    const sampleMaximum = (1 << bitDepth) - 1;
    const sample = (raw[lineStart + (bitOffset >>> 3)] >>> (8 - bitDepth - (bitOffset & 7))) & sampleMaximum;
    const grey = Math.round((sample * 255) / sampleMaximum);
    const alpha = trns !== null && sample === trns.grey ? 0 : 255;
    return [grey, grey, grey, alpha];
  }
  if (colorType === 4) {
    if (bitDepth === 8) {
      const source = lineStart + x * 2;
      const grey = raw[source];
      return [grey, grey, grey, raw[source + 1]];
    }
    const source = lineStart + x * 4;
    const grey = raw[source];
    return [grey, grey, grey, raw[source + 2]];
  }
  // Palette image: translate indices through PLTE (and optional tRNS alpha).
  const entries = plte.length / 3;
  const paletteAlpha = trns === null ? null : trns.palette;
  let index;
  if (bitDepth === 8) {
    index = raw[lineStart + x];
  } else {
    const bitOffset = x * bitDepth;
    const sampleMaximum = (1 << bitDepth) - 1;
    index = (raw[lineStart + (bitOffset >>> 3)] >>> (8 - bitDepth - (bitOffset & 7))) & sampleMaximum;
  }
  if (index >= entries) throw paletteIndexOutOfRange();
  const source = index * 3;
  const alpha = paletteAlpha !== null && index < paletteAlpha.length ? paletteAlpha[index] : 255;
  return [plte[source], plte[source + 1], plte[source + 2], alpha];
}

function validatePaletteRow(raw, lineStart, width, bitDepth, entries) {
  if (bitDepth === 8) {
    for (let x = 0; x < width; x += 1) {
      if (raw[lineStart + x] >= entries) throw paletteIndexOutOfRange();
    }
    return;
  }
  const sampleMaximum = (1 << bitDepth) - 1;
  for (let x = 0; x < width; x += 1) {
    const bitOffset = x * bitDepth;
    const index =
      (raw[lineStart + (bitOffset >>> 3)] >>> (8 - bitDepth - (bitOffset & 7))) & sampleMaximum;
    if (index >= entries) throw paletteIndexOutOfRange();
  }
}

function decodeRowsPortable(parsed) {
  const { width, height, bitDepth, colorType, raw } = parsed;
  const channels = COLOR_CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowLength = stride + 1;
  const rgba = new Uint8Array(width * height * 4);
  let previousStart = -1;
  for (let y = 0; y < height; y += 1) {
    const start = y * rowLength;
    unfilterRow(raw, start, previousStart, stride, bytesPerPixel);
    previousStart = start;
    const lineStart = start + 1;
    const targetRow = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const pixel = pixelFromLine(parsed, lineStart, x);
      const target = targetRow + x * 4;
      rgba[target] = pixel[0];
      rgba[target + 1] = pixel[1];
      rgba[target + 2] = pixel[2];
      rgba[target + 3] = pixel[3];
    }
  }
  return rgba;
}

function decodeRows(parsed) {
  if (!HOST_LITTLE_ENDIAN) return decodeRowsPortable(parsed);
  const { width, height, bitDepth, colorType, raw, plte, trns } = parsed;
  const channels = COLOR_CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowLength = stride + 1;
  const length = width * height * 4;
  let rgba =
    typeof Buffer.allocUnsafeSlow === "function" ? Buffer.allocUnsafeSlow(length) : Buffer.alloc(length);
  if ((rgba.byteOffset & 3) !== 0) rgba = Buffer.from(new ArrayBuffer(length));
  const out32 = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  const sampleMaximum = (1 << bitDepth) - 1;
  const greyLut = GREY_LUTS[bitDepth];
  const entries = colorType === 3 ? plte.length / 3 : 0;
  const paletteAlpha = trns !== null && colorType === 3 ? trns.palette : null;
  let paletteLut = null;
  if (colorType === 3) {
    paletteLut = new Uint32Array(entries);
    for (let index = 0; index < entries; index += 1) {
      const source = index * 3;
      const alpha = paletteAlpha !== null && index < paletteAlpha.length ? paletteAlpha[index] : 255;
      paletteLut[index] =
        (alpha << 24) | (plte[source + 2] << 16) | (plte[source + 1] << 8) | plte[source];
    }
  }

  let previousStart = -1;
  for (let y = 0; y < height; y += 1) {
    const start = y * rowLength;
    unfilterRow(raw, start, previousStart, stride, bytesPerPixel);
    previousStart = start;
    const lineStart = start + 1;
    const targetRow = y * width * 4;
    const out = y * width;

    if (colorType === 6) {
      if (bitDepth === 8) {
        rgba.set(raw.subarray(lineStart, lineStart + stride), targetRow);
      } else {
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 8;
          out32[out + x] =
            (raw[source + 6] << 24) |
            (raw[source + 4] << 16) |
            (raw[source + 2] << 8) |
            raw[source];
        }
      }
    } else if (colorType === 2) {
      if (bitDepth === 8) {
        if (trns === null) {
          for (let x = 0; x < width; x += 1) {
            const source = lineStart + x * 3;
            out32[out + x] =
              0xff000000 | (raw[source + 2] << 16) | (raw[source + 1] << 8) | raw[source];
          }
        } else {
          const { red, green, blue } = trns;
          for (let x = 0; x < width; x += 1) {
            const source = lineStart + x * 3;
            const r = raw[source];
            const g = raw[source + 1];
            const b = raw[source + 2];
            const alpha = r === red && g === green && b === blue ? 0 : 0xff000000;
            out32[out + x] = alpha | (b << 16) | (g << 8) | r;
          }
        }
      } else if (trns === null) {
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 6;
          out32[out + x] =
            0xff000000 | (raw[source + 4] << 16) | (raw[source + 2] << 8) | raw[source];
        }
      } else {
        const { red, green, blue } = trns;
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 6;
          const red16 = (raw[source] << 8) | raw[source + 1];
          const green16 = (raw[source + 2] << 8) | raw[source + 3];
          const blue16 = (raw[source + 4] << 8) | raw[source + 5];
          const alpha = red16 === red && green16 === green && blue16 === blue ? 0 : 0xff000000;
          out32[out + x] =
            alpha | (raw[source + 4] << 16) | (raw[source + 2] << 8) | raw[source];
        }
      }
    } else if (colorType === 0) {
      if (bitDepth === 8) {
        const tr = trns === null ? -1 : trns.grey;
        for (let x = 0; x < width; x += 1) {
          const sample = raw[lineStart + x];
          const alpha = sample === tr ? 0 : 0xff000000;
          out32[out + x] = alpha | (sample << 16) | (sample << 8) | sample;
        }
      } else if (bitDepth === 16) {
        const tr = trns === null ? -1 : trns.grey;
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 2;
          const sample = (raw[source] << 8) | raw[source + 1];
          const grey = raw[source];
          const alpha = sample === tr ? 0 : 0xff000000;
          out32[out + x] = alpha | (grey << 16) | (grey << 8) | grey;
        }
      } else {
        const tr = trns === null ? -1 : trns.grey;
        for (let x = 0; x < width; x += 1) {
          const bitOffset = x * bitDepth;
          const sample =
            (raw[lineStart + (bitOffset >>> 3)] >>> (8 - bitDepth - (bitOffset & 7))) & sampleMaximum;
          const grey = greyLut[sample];
          const alpha = sample === tr ? 0 : 0xff000000;
          out32[out + x] = alpha | (grey << 16) | (grey << 8) | grey;
        }
      }
    } else if (colorType === 4) {
      if (bitDepth === 8) {
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 2;
          const grey = raw[source];
          const alpha = raw[source + 1];
          out32[out + x] = (alpha << 24) | (grey << 16) | (grey << 8) | grey;
        }
      } else {
        for (let x = 0; x < width; x += 1) {
          const source = lineStart + x * 4;
          const grey = raw[source];
          const alpha = raw[source + 2];
          out32[out + x] = (alpha << 24) | (grey << 16) | (grey << 8) | grey;
        }
      }
    } else if (bitDepth === 8) {
      for (let x = 0; x < width; x += 1) {
        const index = raw[lineStart + x];
        if (index >= entries) throw paletteIndexOutOfRange();
        out32[out + x] = paletteLut[index];
      }
    } else {
      for (let x = 0; x < width; x += 1) {
        const bitOffset = x * bitDepth;
        const index =
          (raw[lineStart + (bitOffset >>> 3)] >>> (8 - bitDepth - (bitOffset & 7))) & sampleMaximum;
        if (index >= entries) throw paletteIndexOutOfRange();
        out32[out + x] = paletteLut[index];
      }
    }
  }

  return rgba;
}

/** Reads width and height from a PNG's IHDR chunk without decoding pixels. */
export function pngSize(buffer) {
  const { width, height } = readHeader(buffer);
  return { width, height };
}

/** Decodes a non-interlaced PNG into 8-bit RGBA. */
export function decodePngBytes(bytes) {
  const header = readHeader(bytes);
  validateFormat(header);
  const parsed = parseChunks(header);
  const rgba = decodeRows(parsed);
  return { width: parsed.width, height: parsed.height, rgba };
}

/** Alias of decodePngBytes. */
export function readPng(bytes) {
  return decodePngBytes(bytes);
}

/**
 * Decodes one pixel from a non-interlaced PNG while still validating the whole
 * file (chunks, strict CRCs, palette indices, filters and limits). Only rows
 * up to `y` are unfiltered; scanlines after `y` only have their filter byte
 * checked, except palette images where every row's indices are validated.
 *
 * @returns {{ width: number, height: number, rgba: [number, number, number, number] }}
 */
export function readPngPixel(input, x, y) {
  const header = readHeader(input);
  validateFormat(header);
  const { width, height } = header;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
    throw new PngError(`invalid PNG pixel coordinates: ${x},${y}`, "ERR_PNG_COORDS");
  }
  const parsed = parseChunks(header);
  return { width, height, rgba: decodePixel(parsed, x, y) };
}

function decodePixel(parsed, x, y) {
  const { width, height, bitDepth, colorType, raw, plte } = parsed;
  const channels = COLOR_CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowLength = stride + 1;
  const entries = colorType === 3 ? plte.length / 3 : 0;
  let previousStart = -1;
  let pixel = null;
  for (let row = 0; row < height; row += 1) {
    const start = row * rowLength;
    if (row <= y || colorType === 3) {
      unfilterRow(raw, start, previousStart, stride, bytesPerPixel);
      previousStart = start;
      const lineStart = start + 1;
      if (colorType === 3) validatePaletteRow(raw, lineStart, width, bitDepth, entries);
      if (row === y) {
        pixel = pixelFromLine(parsed, lineStart, x);
        if (colorType !== 3) {
          for (let rest = row + 1; rest < height; rest += 1) {
            const filter = raw[rest * rowLength];
            if (filter > 4) {
              throw new PngError(`unsupported PNG filter type: ${filter}`, "ERR_PNG_FILTER");
            }
          }
          break;
        }
      }
    }
  }
  return pixel;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32Range(buffer, start, end) {
  if (end <= start) return 0;
  if (nativeCrc32 !== null && end - start >= 64) {
    return nativeCrc32(buffer.subarray(start, end)) >>> 0;
  }
  let crc = 0xffffffff;
  for (let index = start; index < end; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** CRC-32 (IEEE 802.3 / PNG) of the given bytes as an unsigned 32-bit number. */
export function crc32(input) {
  const view = asBufferView(input);
  return crc32Range(view, 0, view.length);
}
