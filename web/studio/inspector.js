// Image inspection for the OpenDesign studio page: magic-byte sniffing, alpha stats,
// deterministic palette and region statistics, single-pixel sampling, and 43-row color
// formatting through the real rosebuttonxxt color core.
//
// The pure functions run unchanged in the browser and Node. decodeImageBytes and
// decodeCanvasImage touch browser image/canvas APIs only when called, never at import.
// The color core is imported by its packaged asset-relative path: after sync the page lives
// in assets/studio/ beside assets/rosebuttonxxt/; in Node a scratch layout mirrors that tree.
import { formatAll, fromRgba8 } from "../rosebuttonxxt/src/color/index.js";
import { decodePngStraight } from "../rosebuttonxxt/xxt-png.mjs";

export const IMAGE_LIMITS = Object.freeze({
  maxPixels: 4194304,
  maxBytes: 33554432,
});

const PNG_MAGIC = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONTEXT_OPTIONS = Object.freeze({ colorSpace: "srgb", willReadFrequently: true });

function toByteView(input) {
  if (input instanceof ArrayBuffer || Object.prototype.toString.call(input) === "[object ArrayBuffer]") {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

function matchesAt(view, offset, bytes) {
  if (view.length < offset + bytes.length) return false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (view[offset + index] !== bytes[index]) return false;
  }
  return true;
}

/** Identify PNG, JPEG or WebP from magic bytes; null for anything else or unsupported input. */
export function sniffImageType(bytes) {
  const view = toByteView(bytes);
  if (!view) return null;
  if (matchesAt(view, 0, PNG_MAGIC)) return "png";
  if (view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) return "jpeg";
  if (
    view.length >= 12
    && view[0] === 0x52 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x46
    && view[8] === 0x57 && view[9] === 0x45 && view[10] === 0x42 && view[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

function readJpegDimensions(view) {
  if (view.length < 4 || view[0] !== 0xff || view[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < view.length) {
    if (view[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < view.length && view[offset] === 0xff) offset += 1;
    if (offset >= view.length) return null;
    const marker = view[offset];
    offset += 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > view.length) return null;
    const length = (view[offset] << 8) | view[offset + 1];
    if (length < 2 || offset + length > view.length) return null;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (length < 7) return null;
      const height = (view[offset + 3] << 8) | view[offset + 4];
      const width = (view[offset + 5] << 8) | view[offset + 6];
      return { width, height };
    }
    offset += length;
  }
  return null;
}

function readWebpDimensions(view) {
  if (view.length < 20) return null;
  if (view[0] !== 0x52 || view[1] !== 0x49 || view[2] !== 0x46 || view[3] !== 0x46
    || view[8] !== 0x57 || view[9] !== 0x45 || view[10] !== 0x42 || view[11] !== 0x50) {
    return null;
  }
  const fourcc = String.fromCharCode(view[12], view[13], view[14], view[15]);
  if (fourcc === "VP8 ") {
    if (view.length < 30 || view[23] !== 0x9d || view[24] !== 0x01 || view[25] !== 0x2a) return null;
    const width = (view[26] | (view[27] << 8)) & 0x3fff;
    const height = (view[28] | (view[29] << 8)) & 0x3fff;
    return { width, height };
  }
  if (fourcc === "VP8L") {
    if (view.length < 25 || view[20] !== 0x2f) return null;
    const bits = (view[21] | (view[22] << 8) | (view[23] << 16) | (view[24] << 24)) >>> 0;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (fourcc === "VP8X") {
    if (view.length < 30) return null;
    const width = (view[24] | (view[25] << 8) | (view[26] << 16)) + 1;
    const height = (view[27] | (view[28] << 8) | (view[29] << 16)) + 1;
    return { width, height };
  }
  return null;
}

/** Parse JPEG/WebP dimensions from headers before browser decode rejects dimension bombs. */
export function sniffImageDimensions(bytes) {
  const view = toByteView(bytes);
  if (!view) return null;
  const format = sniffImageType(view);
  if (format === "jpeg") return readJpegDimensions(view);
  if (format === "webp") return readWebpDimensions(view);
  return null;
}

/** MIME type for a sniffed format id; "" when the format is unknown. */
export function mimeForFormat(format) {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    default:
      return "";
  }
}

/** Every registered color notation (43 rows) for an 8-bit sRGB pixel. */
export function formatRgbaRows(r, g, b, a = 255) {
  return formatAll(fromRgba8(r, g, b, a));
}

function assertByteData(data, label) {
  if (!data || typeof data.length !== "number") {
    throw new Error(`${label}: data must be a Uint8Array or Uint8ClampedArray of RGBA bytes.`);
  }
  if (data.BYTES_PER_ELEMENT !== undefined && data.BYTES_PER_ELEMENT !== 1) {
    throw new Error(`${label}: data must contain 8-bit RGBA bytes.`);
  }
}

function assertRgbaImage(data, width, height, label) {
  if (!Number.isInteger(width) || width <= 0) {
    throw new Error(`${label}: width must be a positive integer (got ${width}).`);
  }
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`${label}: height must be a positive integer (got ${height}).`);
  }
  assertByteData(data, label);
  const required = width * height * 4;
  if (!Number.isSafeInteger(required)) {
    throw new Error(`${label}: ${width}x${height} is too large to index.`);
  }
  if (data.length < required) {
    throw new Error(`${label}: expected at least ${required} RGBA bytes for ${width}x${height}, got ${data.length}.`);
  }
}

/**
 * Alpha-channel summary over RGBA bytes (4-byte stride).
 * Shares are raw ratios in 0..1 and are not rounded. An empty buffer reports zeros.
 */
export function alphaStats(data) {
  assertByteData(data, "alphaStats");
  const length = data.length;
  if (length % 4 !== 0) {
    throw new Error(`alphaStats: RGBA byte length must be a multiple of 4 (got ${length}).`);
  }
  const pixels = length / 4;
  if (pixels === 0) {
    return { min: 0, max: 0, transparentShare: 0, opaqueShare: 0, translucentShare: 0 };
  }
  const histogram = new Uint32Array(256);
  for (let index = 3; index < length; index += 4) {
    histogram[data[index]] += 1;
  }
  let min = 0;
  while (min < 256 && histogram[min] === 0) min += 1;
  let max = 255;
  while (max > 0 && histogram[max] === 0) max -= 1;
  const transparent = histogram[0];
  const opaque = histogram[255];
  const translucent = pixels - transparent - opaque;
  return {
    min,
    max,
    transparentShare: transparent / pixels,
    opaqueShare: opaque / pixels,
    translucentShare: translucent / pixels,
  };
}

function gridSampleCount(width, height, step) {
  return Math.ceil(width / step) * Math.ceil(height / step);
}

/**
 * Deterministic color histogram over RGBA pixels.
 *
 * Sampling rule when width*height > maxSamples:
 *   step = ceil(sqrt((width * height) / maxSamples)); if the grid
 *   ceil(width/step) * ceil(height/step) still exceeds maxSamples, advance to the smallest
 *   integer step that fits (found deterministically). Sample pixels with x % step === 0 and
 *   y % step === 0 in row-major order, which always includes (0, 0) and at least one pixel
 *   and never visits more than maxSamples pixels. Smaller images visit every pixel.
 *
 * Results sort by count descending, then unsigned packed RGBA key ascending.
 * topK is clamped to 1..64 (default 8); share is the raw ratio count / sampledPixels.
 */
export function paletteFromRgba(data, width, height, options = {}) {
  assertRgbaImage(data, width, height, "paletteFromRgba");
  const opts = options && typeof options === "object" ? options : {};
  const rawTopK = opts.topK === undefined ? 8 : Number(opts.topK);
  const topK = Number.isFinite(rawTopK) ? Math.min(64, Math.max(1, Math.trunc(rawTopK))) : 8;
  const rawMaxSamples = opts.maxSamples === undefined ? 65536 : Number(opts.maxSamples);
  const maxSamples = Number.isFinite(rawMaxSamples) ? Math.max(1, Math.floor(rawMaxSamples)) : 65536;

  const pixelCount = width * height;
  let step = 1;
  if (pixelCount > maxSamples) {
    step = Math.max(1, Math.ceil(Math.sqrt(pixelCount / maxSamples)));
    if (gridSampleCount(width, height, step) > maxSamples) {
      let low = step + 1;
      let high = Math.max(width, height);
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (gridSampleCount(width, height, mid) <= maxSamples) high = mid;
        else low = mid + 1;
      }
      step = low;
    }
  }

  // Packed-RGBA keys in a typed array: sorting Uint32Array is numeric ascending, so a
  // run-length scan visits keys in the exact tie-break order (count desc, key asc) and a
  // size-K heap keeps the top palette without allocating per-sample Map entries.
  const gridWidth = Math.ceil(width / step);
  const gridHeight = Math.ceil(height / step);
  const keys = new Uint32Array(gridWidth * gridHeight);
  let keyIndex = 0;
  for (let y = 0; y < height; y += step) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += step) {
      const offset = rowOffset + x * 4;
      keys[keyIndex] = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
      keyIndex += 1;
    }
  }
  const sampledPixels = keyIndex;
  const sorted = keyIndex === keys.length ? keys : keys.subarray(0, keyIndex);
  sorted.sort();
  const heapCount = new Uint32Array(topK);
  const heapKey = new Uint32Array(topK);
  let heapSize = 0;
  const isWorse = (countA, keyA, countB, keyB) => countA < countB || (countA === countB && keyA > keyB);
  const swapHeap = (a, b) => {
    const count = heapCount[a];
    const key = heapKey[a];
    heapCount[a] = heapCount[b];
    heapKey[a] = heapKey[b];
    heapCount[b] = count;
    heapKey[b] = key;
  };
  const siftUp = (index) => {
    let current = index;
    while (current > 0) {
      const parent = (current - 1) >> 1;
      if (!isWorse(heapCount[current], heapKey[current], heapCount[parent], heapKey[parent])) break;
      swapHeap(current, parent);
      current = parent;
    }
  };
  const siftDown = (index) => {
    let current = index;
    for (;;) {
      const left = current * 2 + 1;
      if (left >= heapSize) break;
      let worst = left;
      const right = left + 1;
      if (right < heapSize && isWorse(heapCount[right], heapKey[right], heapCount[left], heapKey[left])) {
        worst = right;
      }
      if (!isWorse(heapCount[worst], heapKey[worst], heapCount[current], heapKey[current])) break;
      swapHeap(worst, current);
      current = worst;
    }
  };
  let index = 0;
  while (index < keyIndex) {
    const key = sorted[index];
    let next = index + 1;
    while (next < keyIndex && sorted[next] === key) next += 1;
    const count = next - index;
    if (heapSize < topK) {
      heapCount[heapSize] = count;
      heapKey[heapSize] = key;
      siftUp(heapSize);
      heapSize += 1;
    } else if (!isWorse(count, key, heapCount[0], heapKey[0])) {
      heapCount[0] = count;
      heapKey[0] = key;
      siftDown(0);
    }
    index = next;
  }
  const entries = new Array(heapSize);
  for (let entry = 0; entry < heapSize; entry += 1) {
    entries[entry] = { key: heapKey[entry], count: heapCount[entry] };
  }
  entries.sort((a, b) => (b.count - a.count) || (a.key - b.key));
  const limit = Math.min(topK, entries.length);
  const palette = new Array(limit);
  for (let entry = 0; entry < limit; entry += 1) {
    const { key, count } = entries[entry];
    palette[entry] = {
      rgba: [(key >>> 24) & 0xff, (key >>> 16) & 0xff, (key >>> 8) & 0xff, key & 0xff],
      count,
      share: count / sampledPixels,
    };
  }
  return palette;
}

function regionGrid(value) {
  return Number.isInteger(value) && value >= 1 && value <= 16;
}

/**
 * Non-overlapping rows x cols grid means. Cell boundaries are
 * floor(index * size / count)..floor((index + 1) * size / count), so an axis smaller than
 * its cell count yields empty cells (count 0, rgba [0,0,0,0], counted in the result).
 * Each channel (including alpha bytes) is a plain arithmetic mean rounded to nearest integer;
 * RGB values are not alpha-premultiplied.
 */
export function regionMeans(data, width, height, rows = 3, cols = 3) {
  assertRgbaImage(data, width, height, "regionMeans");
  if (!regionGrid(rows)) {
    throw new Error(`regionMeans: rows must be an integer from 1 to 16 (got ${rows}).`);
  }
  if (!regionGrid(cols)) {
    throw new Error(`regionMeans: cols must be an integer from 1 to 16 (got ${cols}).`);
  }
  const cells = [];
  for (let row = 0; row < rows; row += 1) {
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.floor(((row + 1) * height) / rows);
    for (let col = 0; col < cols; col += 1) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.floor(((col + 1) * width) / cols);
      const cellWidth = x1 - x0;
      const cellHeight = y1 - y0;
      const count = cellWidth * cellHeight;
      let rgba = [0, 0, 0, 0];
      if (count > 0) {
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let aSum = 0;
        for (let y = y0; y < y1; y += 1) {
          let offset = (y * width + x0) * 4;
          let x = x0;
          // Unroll four pixels per iteration; integer sums are identical to the scalar loop.
          for (; x + 3 < x1; x += 4) {
            rSum += data[offset] + data[offset + 4] + data[offset + 8] + data[offset + 12];
            gSum += data[offset + 1] + data[offset + 5] + data[offset + 9] + data[offset + 13];
            bSum += data[offset + 2] + data[offset + 6] + data[offset + 10] + data[offset + 14];
            aSum += data[offset + 3] + data[offset + 7] + data[offset + 11] + data[offset + 15];
            offset += 16;
          }
          for (; x < x1; x += 1) {
            rSum += data[offset];
            gSum += data[offset + 1];
            bSum += data[offset + 2];
            aSum += data[offset + 3];
            offset += 4;
          }
        }
        rgba = [
          Math.round(rSum / count),
          Math.round(gSum / count),
          Math.round(bSum / count),
          Math.round(aSum / count),
        ];
      }
      cells.push({
        row,
        col,
        x0,
        y0,
        x1,
        y1,
        width: cellWidth,
        height: cellHeight,
        count,
        rgba,
      });
    }
  }
  return cells;
}

function sliceBytes(data, length) {
  if (data.length === length) return data;
  if (typeof data.subarray === "function") return data.subarray(0, length);
  if (typeof data.slice === "function") return data.slice(0, length);
  return data;
}

/** Complete deterministic inspection of one RGBA frame. */
export function analyzeRgba(data, width, height, options = {}) {
  assertRgbaImage(data, width, height, "analyzeRgba");
  const opts = options && typeof options === "object" ? options : {};
  const pixelCount = width * height;
  const usedBytes = sliceBytes(data, pixelCount * 4);
  const rows = opts.rows === undefined ? 3 : opts.rows;
  const cols = opts.cols === undefined ? 3 : opts.cols;
  return {
    width,
    height,
    pixelCount,
    alpha: alphaStats(usedBytes),
    palette: paletteFromRgba(data, width, height, opts),
    regions: regionMeans(data, width, height, rows, cols),
  };
}

/** Read one pixel; invalid coordinates return a user-facing "Cannot determine" result. */
export function sampleRgba(data, width, height, x, y) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    return { ok: false, message: `Cannot determine: image size ${width}x${height} is invalid.` };
  }
  if (!data || typeof data.length !== "number" || data.length < width * height * 4) {
    return { ok: false, message: `Cannot determine: image data does not cover ${width}x${height} pixels.` };
  }
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return { ok: false, message: `Cannot determine: coordinates must be whole numbers (got x=${x}, y=${y}).` };
  }
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return {
      ok: false,
      message: `Cannot determine: (${x}, ${y}) is outside the ${width}x${height} image (valid x=0..${width - 1}, y=0..${height - 1}).`,
    };
  }
  const offset = (y * width + x) * 4;
  return {
    ok: true,
    rgba: [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]],
  };
}

function assertPixelLimit(width, height) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Unable to decode image: invalid dimensions ${width}x${height}.`);
  }
  if (width * height > IMAGE_LIMITS.maxPixels) {
    throw new Error(
      `Image is too large: ${width}x${height} exceeds 2048x2048 (${IMAGE_LIMITS.maxPixels} pixels).`,
    );
  }
}

function imageSize(image) {
  if (typeof image.naturalWidth === "number" && typeof image.naturalHeight === "number") {
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  return { width: image.width, height: image.height };
}

function createReadCanvas(width, height) {
  if (typeof OffscreenCanvas === "function") {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d", CONTEXT_OPTIONS);
      if (context) return { canvas, context };
    } catch (_error) {
      // Fall through to a DOM canvas when OffscreenCanvas or its 2D context is unavailable.
    }
  }
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") {
    throw new Error("Cannot decode image: no 2D canvas is available in this environment.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let context = null;
  try {
    context = canvas.getContext("2d", CONTEXT_OPTIONS);
  } catch (_error) {
    context = null;
  }
  if (!context) {
    throw new Error("Cannot decode image: the 2D canvas context is unavailable.");
  }
  return { canvas, context };
}

// Straight-alpha readback through WebGL: upload the decoded image with premultiplication and
// color conversion disabled, attach it to a framebuffer and read RGBA bytes back. A 2D canvas
// premultiplies during drawImage/getImageData ([68,85,102,128] -> [68,86,102,128],
// [0,0,255,0] -> [0,0,0,0]), so the 2D path is only a last-resort fallback and is reported as
// non-straight. Returns null when WebGL or the texture size is unavailable.
function readWebglPixels(source, width, height) {
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") {
    return null;
  }
  let gl = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    gl = canvas.getContext("webgl", {
      alpha: true,
      antialias: false,
      depth: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      stencil: false,
    });
  } catch (_error) {
    gl = null;
  }
  if (!gl) return null;
  let texture = null;
  let framebuffer = null;
  try {
    const maxTexture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    if (Number.isFinite(maxTexture) && maxTexture > 0 && (width > maxTexture || height > maxTexture)) {
      return null;
    }
    const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (viewportDims && (width > viewportDims[0] || height > viewportDims[1])) return null;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (typeof gl.UNPACK_COLORSPACE_CONVERSION_WEBGL === "number") {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    }
    texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (gl.getError() !== gl.NO_ERROR) return null;
    framebuffer = gl.createFramebuffer();
    if (!framebuffer) return null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    const bytes = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (gl.getError() !== gl.NO_ERROR) return null;
    return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch (_error) {
    return null;
  } finally {
    try {
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (texture) gl.deleteTexture(texture);
      const lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    } catch (_error) {
      // Ignore cleanup failures.
    }
  }
}

function readRgbaPixels(image, width, height) {
  const exact = readWebglPixels(image, width, height);
  if (exact) return { rgba: exact, straight: true, decoder: "webgl-straight" };
  const { context } = createReadCanvas(width, height);
  context.drawImage(image, 0, 0, width, height);
  const imageData = context.getImageData(0, 0, width, height);
  if (!imageData || !imageData.data) {
    throw new Error("Unable to decode image: the canvas returned no pixel data.");
  }
  return { rgba: new Uint8ClampedArray(imageData.data), straight: false, decoder: "canvas-2d" };
}

async function decodePngBytesExact(bytes) {
  let decoded;
  try {
    decoded = await decodePngStraight(bytes, { maxPixels: IMAGE_LIMITS.maxPixels });
  } catch (error) {
    if (error && error.code === "PNG_TOO_LARGE") {
      throw new Error(
        `Image is too large: ${error.width}x${error.height} exceeds 2048x2048 (${IMAGE_LIMITS.maxPixels} pixels).`,
      );
    }
    throw new Error(`Cannot decode image: ${error && error.message ? error.message : String(error)}`);
  }
  if (!decoded) return null;
  assertPixelLimit(decoded.width, decoded.height);
  if (!decoded.rgba || decoded.rgba.length !== decoded.width * decoded.height * 4) {
    throw new Error("Cannot decode image: the image pixels could not be read.");
  }
  return { width: decoded.width, height: decoded.height, rgba: decoded.rgba, format: "png", decoder: "png-straight" };
}

function loadImageElement(blob) {
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") {
    throw new Error(
      "Cannot decode image: createImageBitmap is unavailable or failed and there is no DOM image support.",
    );
  }
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("Cannot decode image: URL.createObjectURL is unavailable.");
  }
  const objectUrl = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const image = document.createElement("img");
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Unable to decode image: the browser could not load the file."));
    image.src = objectUrl;
  }).finally(() => {
    if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(objectUrl);
  });
}

/**
 * Decode PNG, JPEG or WebP bytes in the browser to straight RGBA pixels.
 * Magic bytes decide the format and Blob MIME type; mimeHint is advisory only.
 * PNG bytes decode exactly through the shared straight-alpha PNG decoder when possible;
 * JPEG/WebP and fallback PNGs use createImageBitmap (color conversion and premultiplication
 * disabled) or HTMLImageElement plus WebGL UNPACK_PREMULTIPLY_ALPHA_WEBGL=false readback.
 * Only when WebGL is unavailable does a 2D canvas fallback run, which premultiplies alpha and
 * is labeled `canvas-2d` so callers can report the decoder honestly. Closes the bitmap when
 * finished.
 */
export async function decodeImageBytes(input, mimeHint) {
  const bytes = toByteView(input);
  if (!bytes) {
    throw new Error("Image data must be a Uint8Array or ArrayBuffer.");
  }
  const format = sniffImageType(bytes);
  if (!format) {
    throw new Error("Unsupported image: choose a PNG, JPEG or WebP file.");
  }
  if (bytes.length > IMAGE_LIMITS.maxBytes) {
    throw new Error(
      `Image file is too large: ${bytes.length} bytes exceeds the ${IMAGE_LIMITS.maxBytes}-byte limit.`,
    );
  }
  if (typeof Blob !== "function") {
    throw new Error("Cannot decode image: Blob support is unavailable.");
  }
  void mimeHint;
  if (format === "png") {
    const exact = await decodePngBytesExact(bytes);
    if (exact) return exact;
  } else {
    const headerDims = sniffImageDimensions(bytes);
    if (headerDims) assertPixelLimit(headerDims.width, headerDims.height);
  }
  const blob = new Blob([bytes], { type: mimeForFormat(format) });
  let image = null;
  let isBitmap = false;
  try {
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(blob, {
          colorSpaceConversion: "none",
          premultiplyAlpha: "none",
        });
        if (bitmap) {
          image = bitmap;
          isBitmap = true;
        }
      } catch (_error) {
        image = null;
      }
    }
    if (!image) {
      image = await loadImageElement(blob);
    }
    const { width, height } = imageSize(image);
    assertPixelLimit(width, height);
    const pixels = readRgbaPixels(image, width, height);
    return { width, height, rgba: pixels.rgba, format, decoder: pixels.decoder };
  } finally {
    if (isBitmap && image && typeof image.close === "function") {
      try {
        image.close();
      } catch (_error) {
        // Ignore close failures after decoding.
      }
    }
  }
}

/**
 * Decode an already-loaded HTMLImageElement (for example the bundled sample.png or a
 * same-origin generated image). Uses the straight-alpha WebGL readback and reports a 2D canvas
 * fallback as `canvas-2d` because 2D canvas premultiplies alpha.
 */
export async function decodeCanvasImage(image) {
  if (!image) {
    throw new Error("Unable to decode image: no image was provided.");
  }
  const { width, height } = imageSize(image);
  assertPixelLimit(width, height);
  const pixels = readRgbaPixels(image, width, height);
  return { width, height, rgba: pixels.rgba, format: null, decoder: pixels.decoder };
}
