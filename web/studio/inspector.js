// Image inspection for the OpenDesign studio page: magic-byte sniffing, alpha stats,
// deterministic palette and region statistics, single-pixel sampling, and 43-row color
// formatting through the real rosebuttonxxt color core.
//
// The pure functions run unchanged in the browser and Node. decodeImageBytes and
// decodeCanvasImage touch browser image/canvas APIs only when called, never at import.
// The color core is imported by its packaged asset-relative path: after sync the page lives
// in assets/studio/ beside assets/rosebuttonxxt/; in Node a scratch layout mirrors that tree.
import { formatAll, fromRgba8, parseColor, registry } from "../rosebuttonxxt/src/color/index.js";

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
  let min = 255;
  let max = 0;
  let transparent = 0;
  let opaque = 0;
  let translucent = 0;
  for (let index = 3; index < length; index += 4) {
    const alpha = data[index];
    if (alpha < min) min = alpha;
    if (alpha > max) max = alpha;
    if (alpha === 0) transparent += 1;
    else if (alpha === 255) opaque += 1;
    else translucent += 1;
  }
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

  const histogram = new Map();
  let sampledPixels = 0;
  for (let y = 0; y < height; y += step) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += step) {
      const offset = rowOffset + x * 4;
      const key = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
      histogram.set(key, (histogram.get(key) || 0) + 1);
      sampledPixels += 1;
    }
  }

  const entries = Array.from(histogram, ([key, count]) => ({ key, count }));
  entries.sort((a, b) => (b.count - a.count) || (a.key - b.key));
  const limit = Math.min(topK, entries.length);
  const palette = new Array(limit);
  for (let index = 0; index < limit; index += 1) {
    const { key, count } = entries[index];
    palette[index] = {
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
          for (let x = x0; x < x1; x += 1) {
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

function readCanvasPixels(image, width, height) {
  const { context } = createReadCanvas(width, height);
  context.drawImage(image, 0, 0, width, height);
  const imageData = context.getImageData(0, 0, width, height);
  if (!imageData || !imageData.data) {
    throw new Error("Unable to decode image: the canvas returned no pixel data.");
  }
  return new Uint8ClampedArray(imageData.data);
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
 * Uses createImageBitmap with color management and premultiplication disabled when
 * available, falling back to HTMLImageElement plus an object URL. Draws at 1:1 into an
 * OffscreenCanvas (DOM canvas fallback), returns a Uint8ClampedArray copy, and closes the
 * bitmap when finished.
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
    const rgba = readCanvasPixels(image, width, height);
    return { width, height, rgba, format, decoder: "canvas" };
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

/** Decode an already-loaded HTMLImageElement (for example the bundled sample.png). */
export async function decodeCanvasImage(image) {
  if (!image) {
    throw new Error("Unable to decode image: no image was provided.");
  }
  const { width, height } = imageSize(image);
  assertPixelLimit(width, height);
  const rgba = readCanvasPixels(image, width, height);
  return { width, height, rgba, format: null, decoder: "canvas" };
}
