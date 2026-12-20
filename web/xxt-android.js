// Offline Android entry for rosebuttonxxt: color notation, PNG/JPEG/WebP pixel sampling and
// live computed-font reporting. Uses the real packaged rosebuttonxxt modules via relative ES
// imports; no extension APIs exist here and the page never touches the network.
import * as color from "./src/color/index.js";
import * as font from "./src/font/index.js";
import { renderFamilies, renderResult } from "./src/ui/render.js";
import { copyButton, node } from "./src/ui/dom.js";
import { decodePngStraight } from "./xxt-png.mjs";

const core = {
  formatAll: color.formatAll,
  fromRgba8: color.fromRgba8,
  parseColor: color.parseColor,
  formatFontAll: font.formatFontAll,
};

const SAMPLE_FONT_FAMILY = "JetBrainsMonoNL Nerd Font Mono";
const PIXEL_SAMPLE_URL = "./sample.png";
const DEFAULT_PIXEL = Object.freeze({ x: 100, y: 100 });
const MAX_PIXELS = 4194304;
const MAX_BYTES = 15 * 1024 * 1024;

// The 22 computed properties formatFontAll reads, in the core's contract order.
const COMPUTED_PROPERTIES = Object.freeze([
  ["fontFamily", "font-family"],
  ["fontSize", "font-size"],
  ["fontWeight", "font-weight"],
  ["fontStyle", "font-style"],
  ["fontStretch", "font-stretch"],
  ["fontVariantCaps", "font-variant-caps"],
  ["fontVariantLigatures", "font-variant-ligatures"],
  ["fontVariantNumeric", "font-variant-numeric"],
  ["fontVariantEastAsian", "font-variant-east-asian"],
  ["fontVariantAlternates", "font-variant-alternates"],
  ["fontVariantPosition", "font-variant-position"],
  ["fontKerning", "font-kerning"],
  ["fontOpticalSizing", "font-optical-sizing"],
  ["fontSizeAdjust", "font-size-adjust"],
  ["fontSynthesis", "font-synthesis"],
  ["fontFeatureSettings", "font-feature-settings"],
  ["fontVariationSettings", "font-variation-settings"],
  ["lineHeight", "line-height"],
  ["letterSpacing", "letter-spacing"],
  ["wordSpacing", "word-spacing"],
  ["textTransform", "text-transform"],
  ["color", "color"],
]);

function mount(selector) {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`xxt-android.html is missing ${selector}`);
  return element;
}

const colorSection = mount("#color-section");
const colorForm = mount("#color-form");
const colorInput = mount("#color-input");
const colorPresets = mount("#color-presets");
const colorResult = mount("#color-result");

const pixelSection = mount("#pixel-section");
const pixelPreview = mount("#pixel-preview");
const pixelPreviewImg = mount("#pixel-preview-img");
const pixelMarker = mount("#pixel-marker");
const pixelSource = mount("#pixel-source");
const pixelReadout = mount("#pixel-readout");
const pixelForm = mount("#pixel-form");
const pixelXInput = mount("#pixel-x");
const pixelYInput = mount("#pixel-y");
const pixelFileInput = mount("#pixel-file");
const pixelSampleButton = mount("#pixel-sample-btn");
const pixelResult = mount("#pixel-result");

const fontSection = mount("#font-section");
const fontForm = mount("#font-form");
const fontTextInput = mount("#font-text");
const fontWeightSelect = mount("#font-weight");
const fontStyleSelect = mount("#font-style");
const fontSizeInput = mount("#font-size");
const fontLetterSpacingSelect = mount("#font-letter-spacing");
const fontSample = mount("#font-sample");
const fontMeta = mount("#font-meta");
const fontSummary = mount("#font-summary");
const fontResult = mount("#font-result");

const announcer = mount("[data-announce]");

// Opening a family survives re-renders of the same section.
const colorOpenFamilies = new Set();
const pixelOpenFamilies = new Set();
const fontOpenFamilies = new Set();

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function announce(text) {
  if (announcer) announcer.textContent = String(text);
}

function renderOptions(openFamilies) {
  return {
    document,
    clipboard: navigator.clipboard,
    announce,
    openFamilies,
    setTimeout,
    clearTimeout,
  };
}

function markReadyIfComplete() {
  if (
    colorSection.getAttribute("data-ready") === "true"
    && pixelSection.getAttribute("data-ready") === "true"
    && fontSection.getAttribute("data-ready") === "true"
  ) {
    document.body.setAttribute("data-xxt-ready", "true");
  }
}

// ── Color ─────────────────────────────────────────────────────────────────

function colorError(message) {
  return node(document, "section", {
    className: "result error-result",
    attributes: {
      "data-result-kind": "error",
      "data-color-error": "",
      "aria-label": "Color notation error",
    },
  },
  node(document, "h2", { className: "result-title" },
    node(document, "span", { className: "eyebrow", text: "Color notation" })),
  node(document, "aside", { className: "callout tone-bad" },
    node(document, "strong", { className: "callout-label", text: "Error" }),
    node(document, "p", { text: message, attributes: { "data-error": "" } })));
}

function updateColor() {
  const text = colorInput.value;
  const parsed = core.parseColor(text);
  for (const button of colorPresets.querySelectorAll("[data-color-preset]")) {
    const preset = button.getAttribute("data-color-preset") || "";
    button.setAttribute("aria-pressed", String(preset === text.trim()));
  }
  if (!parsed.ok) {
    colorResult.replaceChildren(colorError(parsed.error.message));
    colorResult.setAttribute("data-state", "error");
    colorResult.removeAttribute("data-row-count");
    colorSection.setAttribute("data-state", "error");
    colorSection.setAttribute("data-ready", "true");
    announce(`Color error: ${parsed.error.message}`);
    markReadyIfComplete();
    return;
  }
  const rows = core.formatAll(parsed.color);
  const options = renderOptions(colorOpenFamilies);
  colorResult.replaceChildren(renderFamilies(rows, options, "color"));
  colorResult.setAttribute("data-state", "ok");
  colorResult.setAttribute("data-row-count", String(rows.length));
  colorSection.setAttribute("data-state", "ok");
  colorSection.setAttribute("data-ready", "true");
  markReadyIfComplete();
}

colorForm.addEventListener("submit", (event) => {
  event.preventDefault();
  updateColor();
});
colorInput.addEventListener("input", updateColor);
colorInput.addEventListener("change", updateColor);
colorPresets.addEventListener("click", (event) => {
  const target = event.target;
  const button = target && typeof target.closest === "function"
    ? target.closest("[data-color-preset]")
    : null;
  if (!button) return;
  colorInput.value = button.getAttribute("data-color-preset") || "";
  updateColor();
});

// ── Pixel ─────────────────────────────────────────────────────────────────

const sampleAssetUrl = new URL(PIXEL_SAMPLE_URL, document.baseURI).href;
let currentImage = null;
let activeObjectUrl = "";
let sampleLoadPending = false;
let pixelTimer;
let fileReadRevision = 0;

function sniffImageFormat(bytes) {
  if (!bytes || bytes.length < 3) return "";
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "webp";
  }
  return "";
}

async function readFileBytes(file) {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("file read failed"));
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) {
        resolve(new Uint8Array(result));
      } else if (ArrayBuffer.isView(result)) {
        resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
      } else {
        reject(new Error("file read failed"));
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

function validateImageDimensions(width, height, name) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Cannot decode ${name}: the image has no pixels.`);
  }
  if (width * height > MAX_PIXELS) {
    throw new Error(`Cannot decode ${name}: ${width}×${height} is too large. The maximum supported size is 2048×2048 pixels (${MAX_PIXELS} pixels).`);
  }
}

// Read JPEG SOFn, WebP VP8X/VP8/VP8L or PNG IHDR dimensions from the file header without decoding
// so dimension bombs are rejected before the browser allocates a decoded bitmap. Returns null
// when the header is malformed, unsupported or truncated so callers fall through to the browser.
function readU16Be(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU16Le(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32Be(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU32Le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readJpegDimensions(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let markerOffset = offset + 1;
    while (markerOffset < bytes.length && bytes[markerOffset] === 0xff) markerOffset += 1;
    if (markerOffset >= bytes.length) return null;
    const marker = bytes[markerOffset];
    offset = markerOffset + 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda || marker === 0x00) return null;
    if (offset + 2 > bytes.length) return null;
    const length = readU16Be(bytes, offset);
    if (length < 2 || offset + length > bytes.length) return null;
    const segment = offset + 2;
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (length < 7) return null;
      const height = readU16Be(bytes, segment + 1);
      const width = readU16Be(bytes, segment + 3);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    offset += length;
  }
  return null;
}

function readWebpDimensions(bytes) {
  if (
    !bytes || bytes.length < 12
    || bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46
    || bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const tag = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = readU32Le(bytes, offset + 4);
    const payload = offset + 8;
    const available = bytes.length - payload;
    if (tag === "VP8X") {
      if (available < 10) return null;
      const width = 1 + (bytes[payload + 4] | (bytes[payload + 5] << 8) | (bytes[payload + 6] << 16));
      const height = 1 + (bytes[payload + 7] | (bytes[payload + 8] << 8) | (bytes[payload + 9] << 16));
      return { width, height };
    }
    if (tag === "VP8 ") {
      if (available < 10) return null;
      if ((bytes[payload] & 1) !== 0) return null;
      if (bytes[payload + 3] !== 0x9d || bytes[payload + 4] !== 0x01 || bytes[payload + 5] !== 0x2a) return null;
      const width = readU16Le(bytes, payload + 6) & 0x3fff;
      const height = readU16Le(bytes, payload + 8) & 0x3fff;
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    if (tag === "VP8L") {
      if (available < 5) return null;
      if (bytes[payload] !== 0x2f) return null;
      const bits = readU32Le(bytes, payload + 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
    if (size > available) return null;
    offset = payload + size + (size & 1);
  }
  return null;
}

function readPngDimensions(bytes) {
  if (!bytes || bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47
    || bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) {
    return null;
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const width = readU32Be(bytes, 16);
  const height = readU32Be(bytes, 20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function imageHeaderDimensions(bytes, format) {
  if (format === "jpeg") return readJpegDimensions(bytes);
  if (format === "webp") return readWebpDimensions(bytes);
  if (format === "png") return readPngDimensions(bytes);
  return null;
}

function validateImageHeaderDimensions(bytes, format, name) {
  const header = imageHeaderDimensions(bytes, format);
  if (header) validateImageDimensions(header.width, header.height, name);
}

// PNGs decode straight from bytes so alpha is never premultiplied by a canvas. Valid interlaced
// PNGs and environments without DecompressionStream return null and fall back to the browser
// decoder below (WebGL straight readback when available, otherwise the premultiplied 2D canvas
// path). Corrupt PNGs rejected by the strict decoder surface their error instead of falling back.
async function decodePngExact(bytes, name) {
  let decoded;
  try {
    decoded = await decodePngStraight(bytes, { maxPixels: MAX_PIXELS });
  } catch (error) {
    if (error && error.code === "PNG_TOO_LARGE") {
      throw new Error(`Cannot decode ${name}: ${error.width}×${error.height} is too large. The maximum supported size is 2048×2048 pixels (${MAX_PIXELS} pixels).`);
    }
    throw new Error(`Cannot decode ${name}: ${messageOf(error)}`);
  }
  if (!decoded) return null;
  validateImageDimensions(decoded.width, decoded.height, name);
  if (!decoded.rgba || decoded.rgba.length !== decoded.width * decoded.height * 4) {
    throw new Error(`Cannot decode ${name}: the image pixels could not be read.`);
  }
  return { width: decoded.width, height: decoded.height, rgba: decoded.rgba, decoder: "png-straight" };
}

// Read straight RGBA through WebGL with UNPACK_PREMULTIPLY_ALPHA_WEBGL disabled. A 2D canvas
// premultiplies during drawImage/getImageData, which shifts semi-transparent channels and zeroes
// RGB under alpha 0 ([68,85,102,128] -> [68,86,102,128], [0,0,255,0] -> [0,0,0,0]). Returns
// { rgba } on success or { rgba: null, reason } when WebGL or the texture size is unavailable so
// callers fall back to the canvas reader.
function readWebglPixels(source, width, height) {
  const unavailable = (reason) => ({ rgba: null, reason });
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") {
    return unavailable("webgl-unavailable");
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
  } catch {
    gl = null;
  }
  if (!gl) return unavailable("webgl-unavailable");
  let texture = null;
  let framebuffer = null;
  try {
    const maxTexture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    if (Number.isFinite(maxTexture) && maxTexture > 0 && (width > maxTexture || height > maxTexture)) {
      return unavailable("texture-too-large");
    }
    const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (viewportDims && (width > viewportDims[0] || height > viewportDims[1])) {
      return unavailable("texture-too-large");
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (typeof gl.UNPACK_COLORSPACE_CONVERSION_WEBGL === "number") {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    }
    texture = gl.createTexture();
    if (!texture) return unavailable("webgl-read-failed");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (gl.getError() !== gl.NO_ERROR) return unavailable("webgl-read-failed");
    framebuffer = gl.createFramebuffer();
    if (!framebuffer) return unavailable("webgl-read-failed");
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      return unavailable("webgl-read-failed");
    }
    const bytes = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (gl.getError() !== gl.NO_ERROR) return unavailable("webgl-read-failed");
    return {
      rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      reason: "",
    };
  } catch {
    return unavailable("webgl-read-failed");
  } finally {
    try {
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (texture) gl.deleteTexture(texture);
      const lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    } catch {
      // Ignore cleanup failures.
    }
  }
}

const PREMULTIPLIED_FALLBACK_NOTE = "straight-alpha unavailable (2D canvas premultiplied)";

// Prefer the straight-alpha WebGL reader and fall back to the 2D canvas path when unavailable.
function readRgbaPixels(source, width, height, name) {
  const exact = readWebglPixels(source, width, height);
  if (exact.rgba) return { rgba: exact.rgba, straight: true, fallbackNote: "" };
  const fallbackNote = exact.reason === "texture-too-large"
    ? `${PREMULTIPLIED_FALLBACK_NOTE}; WebGL texture size limit`
    : PREMULTIPLIED_FALLBACK_NOTE;
  let context = null;
  if (typeof OffscreenCanvas === "function") {
    try {
      context = new OffscreenCanvas(width, height).getContext("2d", {
        colorSpace: "srgb",
        willReadFrequently: true,
      });
    } catch {
      context = null;
    }
  }
  if (!context) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      context = canvas.getContext("2d", { willReadFrequently: true });
    } catch {
      context = null;
    }
  }
  if (!context) {
    throw new Error(`Cannot decode ${name}: this browser cannot read image pixels.`);
  }
  try {
    context.drawImage(source, 0, 0);
  } catch {
    throw new Error(`Cannot decode ${name}: the image pixels could not be read.`);
  }
  let image;
  try {
    image = context.getImageData(0, 0, width, height);
  } catch {
    throw new Error(`Cannot decode ${name}: the browser would not expose its pixels.`);
  }
  if (!image || !image.data || image.data.length !== width * height * 4) {
    throw new Error(`Cannot decode ${name}: the image pixels could not be read.`);
  }
  return { rgba: image.data, straight: false, fallbackNote };
}

function decodeWithImageElement(url, name) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const width = image.naturalWidth;
        const height = image.naturalHeight;
        validateImageDimensions(width, height, name);
        const pixels = readRgbaPixels(image, width, height, name);
        resolve({
          width,
          height,
          rgba: pixels.rgba,
          decoder: pixels.straight ? "html-image-webgl-straight" : "html-image-premultiplied",
          fallbackNote: pixels.fallbackNote || "",
        });
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error(`Cannot decode ${name}: the image could not be read.`));
    image.src = url;
  });
}

async function decodeImageBlob(blob, name, previewUrl, bytes, format) {
  if (bytes) validateImageHeaderDimensions(bytes, format, name);
  if (format === "png" && bytes) {
    const exact = await decodePngExact(bytes, name);
    if (exact) return exact;
  }
  if (typeof createImageBitmap !== "function") {
    return decodeWithImageElement(previewUrl, name);
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
  } catch {
    return decodeWithImageElement(previewUrl, name);
  }
  try {
    const width = bitmap?.width;
    const height = bitmap?.height;
    validateImageDimensions(width, height, name);
    const pixels = readRgbaPixels(bitmap, width, height, name);
    return {
      width,
      height,
      rgba: pixels.rgba,
      decoder: pixels.straight ? "createImageBitmap-webgl-straight" : "createImageBitmap-premultiplied",
      fallbackNote: pixels.fallbackNote || "",
    };
  } finally {
    if (typeof bitmap?.close === "function") {
      try {
        bitmap.close();
      } catch {
        // The bitmap was already closed.
      }
    }
  }
}

function decoderFallbackNote(image) {
  if (!image || typeof image.decoder !== "string" || !image.decoder.endsWith("-premultiplied")) return "";
  return image.fallbackNote || PREMULTIPLIED_FALLBACK_NOTE;
}

function updatePixelSourceLabel(image) {
  if (!image) {
    pixelSource.textContent = "Source: sample.png unavailable";
    return;
  }
  const note = decoderFallbackNote(image);
  pixelSource.textContent = `Source: ${image.name} · ${image.width}×${image.height} px${note ? ` · ${note}` : ""}`;
  if (note) announce(pixelSource.textContent);
}

function showPixelError(message) {
  const options = renderOptions(pixelOpenFamilies);
  const result = renderResult({ kind: "error", tool: "pixel", message }, core, options);
  pixelResult.replaceChildren(result);
  pixelResult.setAttribute("data-state", "error");
  pixelResult.removeAttribute("data-rgba");
  pixelResult.removeAttribute("data-device");
  pixelSection.setAttribute("data-state", "error");
  pixelSection.setAttribute("data-ready", "true");
  pixelMarker.hidden = true;
  markReadyIfComplete();
}

const clampCoord = (raw, max) => {
  const v = Number(raw);
  if (!Number.isFinite(v)) return Math.max(0, Math.min(max - 1, DEFAULT_PIXEL.x));
  return Math.max(0, Math.min(max - 1, Math.trunc(v)));
};

function readPixelCoords() {
  const rawX = String(pixelXInput.value ?? "").trim();
  const rawY = String(pixelYInput.value ?? "").trim();
  if (rawX === "" || rawY === "") {
    return { ok: false, message: "Cannot determine: enter both X and Y device pixel coordinates." };
  }
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, message: "Cannot determine: pixel coordinates must be numbers." };
  }
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return { ok: false, message: "Cannot determine: pixel coordinates must be whole device pixels." };
  }
  return { ok: true, x, y };
}

function updatePixel() {
  clearTimeout(pixelTimer);
  pixelTimer = undefined;
  const image = currentImage;
  if (!image) {
    showPixelError("Load a PNG, JPEG or WebP image before sampling a pixel: sample.png or Choose PNG/JPEG/WebP.");
    return;
  }
  const coords = readPixelCoords();
  if (!coords.ok) {
    showPixelError(coords.message);
    return;
  }
  const { x, y } = coords;
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
    const note = decoderFallbackNote(image);
    pixelReadout.textContent = `Preview ${image.width}×${image.height} · valid X 0–${image.width - 1}, Y 0–${image.height - 1}${note ? ` · ${note}` : ""}`;
    showPixelError(`Cannot determine: pixel (${x}, ${y}) is outside the ${image.width}×${image.height} image. Choose X 0–${image.width - 1} and Y 0–${image.height - 1}.`);
    return;
  }
  const offset = (y * image.width + x) * 4;
  const rgba = [
    image.rgba[offset],
    image.rgba[offset + 1],
    image.rgba[offset + 2],
    image.rgba[offset + 3],
  ];
  const result = {
    kind: "pixel",
    at: Date.now(),
    rgba,
    point: { x, y },
    device: { x, y },
    scale: 1,
  };
  const options = renderOptions(pixelOpenFamilies);
  pixelResult.replaceChildren(renderResult(result, core, options));
  pixelResult.setAttribute("data-state", "ok");
  pixelResult.setAttribute("data-rgba", result.rgba.join(","));
  pixelResult.setAttribute("data-device", `${result.device.x},${result.device.y}`);
  pixelSection.setAttribute("data-state", "ok");
  pixelSection.setAttribute("data-ready", "true");
  pixelMarker.hidden = false;
  pixelMarker.style.left = `${((result.device.x + 0.5) / image.width) * 100}%`;
  pixelMarker.style.top = `${((result.device.y + 0.5) / image.height) * 100}%`;
  const fallbackNote = decoderFallbackNote(image);
  const readout = `Sampled device pixel (${result.device.x}, ${result.device.y}) of ${image.width}×${image.height} · rgba(${result.rgba.join(", ")})${fallbackNote ? ` · ${fallbackNote}` : ""}`;
  pixelReadout.textContent = readout;
  if (fallbackNote) announce(readout);
  markReadyIfComplete();
}

function schedulePixelUpdate() {
  clearTimeout(pixelTimer);
  pixelTimer = setTimeout(() => {
    pixelTimer = undefined;
    updatePixel();
  }, 80);
}

function revokeActiveObjectUrl() {
  if (!activeObjectUrl) return;
  URL.revokeObjectURL(activeObjectUrl);
  activeObjectUrl = "";
}

function isSamplePreviewShown() {
  return pixelPreviewImg.currentSrc === sampleAssetUrl || pixelPreviewImg.src === sampleAssetUrl;
}

function handlePreviewLoad() {
  if (!sampleLoadPending) return;
  if (!isSamplePreviewShown()) return;
  sampleLoadPending = false;
  const previous = currentImage && currentImage.kind === "sample" ? currentImage : null;
  try {
    const width = pixelPreviewImg.naturalWidth;
    const height = pixelPreviewImg.naturalHeight;
    validateImageDimensions(width, height, "sample.png");
    const pixels = readRgbaPixels(pixelPreviewImg, width, height, "sample.png");
    currentImage = {
      width,
      height,
      rgba: pixels.rgba,
      format: "png",
      decoder: pixels.straight ? "html-image-webgl-straight" : "html-image-premultiplied",
      fallbackNote: pixels.fallbackNote || "",
      previewSrc: sampleAssetUrl,
      name: "sample.png",
      kind: "sample",
    };
    updatePixelSourceLabel(currentImage);
    pixelPreviewImg.alt = "Sample PNG preview";
    updatePixel();
  } catch (error) {
    if (previous) {
      currentImage = previous;
      updatePixelSourceLabel(previous);
      pixelPreviewImg.alt = "Sample PNG preview";
    } else {
      currentImage = null;
      updatePixelSourceLabel(null);
    }
    showPixelError(messageOf(error));
  }
}

function handlePreviewError() {
  if (!sampleLoadPending) return;
  sampleLoadPending = false;
  currentImage = null;
  updatePixelSourceLabel(null);
  pixelReadout.textContent = "Preview image unavailable.";
  showPixelError("Cannot load ./sample.png: the sample image is missing or unreadable.");
}

function loadSampleImage() {
  fileReadRevision += 1;
  revokeActiveObjectUrl();
  if (currentImage && currentImage.kind === "file") currentImage = null;
  sampleLoadPending = true;
  pixelPreviewImg.alt = "Sample PNG preview";
  if (
    isSamplePreviewShown()
    && pixelPreviewImg.complete
    && pixelPreviewImg.naturalWidth > 0
  ) {
    handlePreviewLoad();
    return;
  }
  pixelPreviewImg.src = PIXEL_SAMPLE_URL;
  if (pixelPreviewImg.complete && pixelPreviewImg.naturalWidth > 0) handlePreviewLoad();
}

async function onPixelFileChange() {
  const file = pixelFileInput.files && pixelFileInput.files[0];
  if (!file) return;
  pixelFileInput.value = "";
  const revision = ++fileReadRevision;
  const name = file.name || "image";
  if (file.size > MAX_BYTES) {
    showPixelError(`Image file is too large: ${file.size} bytes exceeds the ${MAX_BYTES}-byte (15 MiB) limit.`);
    return;
  }
  let bytes;
  try {
    bytes = await readFileBytes(file);
  } catch {
    if (revision === fileReadRevision) showPixelError(`Cannot read ${name}.`);
    return;
  }
  if (revision !== fileReadRevision) return;
  const format = sniffImageFormat(bytes);
  if (!format) {
    showPixelError(`Cannot read ${name}: unsupported image format. Choose a PNG, JPEG or WebP image.`);
    return;
  }
  try {
    validateImageHeaderDimensions(bytes, format, name);
  } catch (error) {
    showPixelError(messageOf(error));
    return;
  }
  let blob;
  let previewUrl;
  try {
    blob = new Blob([bytes], { type: `image/${format}` });
    previewUrl = URL.createObjectURL(blob);
  } catch {
    showPixelError(`Cannot read ${name}.`);
    return;
  }
  let decoded;
  try {
    decoded = await decodeImageBlob(blob, name, previewUrl, bytes, format);
  } catch (error) {
    URL.revokeObjectURL(previewUrl);
    if (revision === fileReadRevision) showPixelError(messageOf(error));
    return;
  }
  if (revision !== fileReadRevision) {
    URL.revokeObjectURL(previewUrl);
    return;
  }
  const previousUrl = activeObjectUrl;
  activeObjectUrl = previewUrl;
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  sampleLoadPending = false;
  currentImage = {
    width: decoded.width,
    height: decoded.height,
    rgba: decoded.rgba,
    format,
    decoder: decoded.decoder,
    fallbackNote: decoded.fallbackNote || "",
    previewSrc: previewUrl,
    name,
    kind: "file",
  };
  pixelXInput.value = String(clampCoord(pixelXInput.value, currentImage.width));
  pixelYInput.value = String(clampCoord(pixelYInput.value, currentImage.height));
  pixelPreviewImg.alt = `Preview of ${name}`;
  pixelPreviewImg.src = previewUrl;
  updatePixelSourceLabel(currentImage);
  updatePixel();
}

function onPreviewClick(event) {
  const image = currentImage;
  if (!image) return;
  const rect = pixelPreviewImg.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const relativeX = (event.clientX - rect.left) / rect.width;
  const relativeY = (event.clientY - rect.top) / rect.height;
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(relativeX * image.width)));
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(relativeY * image.height)));
  pixelXInput.value = String(x);
  pixelYInput.value = String(y);
  updatePixel();
}

const GENERATED_PREFIX = "/opendesign/generated/";

function handoffImagePath() {
  try {
    const raw = new URLSearchParams(window.location.search).get("handoff");
    if (!raw || !raw.startsWith(GENERATED_PREFIX)) return "";
    const id = raw.slice(GENERATED_PREFIX.length);
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id) || id === "." || id === ".." || id.includes("..")) return "";
    return `${GENERATED_PREFIX}${id}`;
  } catch {
    return "";
  }
}

async function loadHandoffImage(path) {
  const revision = ++fileReadRevision;
  sampleLoadPending = false;
  revokeActiveObjectUrl();
  const href = new URL(path, document.baseURI).href;
  try {
    const name = path.slice(GENERATED_PREFIX.length);
    // The page CSP (connect-src 'none') prevents fetching the bytes for header sniffing, so the
    // format and pre-decode bounds come from native metadata when RosebuttonNative is available.
    // Without it the format is unknown and the post-load decode check is the bounded fallback.
    let meta = null;
    try {
      const native = window.RosebuttonNative;
      if (native && typeof native.openDesignImageMeta === "function") {
        const raw = native.openDesignImageMeta(name);
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed && parsed.ok !== false && parsed.image && typeof parsed.image === "object") {
          meta = parsed.image;
        }
      }
    } catch {
      meta = null;
    }
    let format = "unknown";
    if (meta) {
      if (Number.isFinite(meta.bytes) && meta.bytes > MAX_BYTES) {
        throw new Error(`Cannot decode generated image: ${meta.bytes} bytes exceeds the ${MAX_BYTES}-byte (15 MiB) limit.`);
      }
      if (Number.isFinite(meta.width) && Number.isFinite(meta.height)) {
        validateImageDimensions(meta.width, meta.height, "generated image");
      }
      if (meta.mime === "image/png") format = "png";
      else if (meta.mime === "image/jpeg") format = "jpeg";
      else if (meta.mime === "image/webp") format = "webp";
    }
    const decoded = await decodeWithImageElement(href, "generated image");
    if (revision !== fileReadRevision) return;
    currentImage = {
      width: decoded.width,
      height: decoded.height,
      rgba: decoded.rgba,
      format,
      decoder: decoded.decoder,
      fallbackNote: decoded.fallbackNote || "",
      previewSrc: href,
      name,
      kind: "generated",
    };
    pixelXInput.value = String(Math.min(DEFAULT_PIXEL.x, decoded.width - 1));
    pixelYInput.value = String(Math.min(DEFAULT_PIXEL.y, decoded.height - 1));
    pixelPreviewImg.alt = `Generated image ${currentImage.name}`;
    pixelPreviewImg.src = href;
    updatePixelSourceLabel(currentImage);
    updatePixel();
  } catch (error) {
    if (revision !== fileReadRevision) return;
    currentImage = null;
    updatePixelSourceLabel(null);
    showPixelError(messageOf(error));
  }
}

function initPixel() {
  const handoff = handoffImagePath();
  pixelXInput.value = String(DEFAULT_PIXEL.x);
  pixelYInput.value = String(DEFAULT_PIXEL.y);
  pixelPreviewImg.addEventListener("load", handlePreviewLoad);
  pixelPreviewImg.addEventListener("error", handlePreviewError);
  pixelPreview.addEventListener("click", onPreviewClick);
  pixelForm.addEventListener("submit", (event) => {
    event.preventDefault();
    updatePixel();
  });
  pixelXInput.addEventListener("input", schedulePixelUpdate);
  pixelYInput.addEventListener("input", schedulePixelUpdate);
  pixelXInput.addEventListener("change", updatePixel);
  pixelYInput.addEventListener("change", updatePixel);
  pixelSampleButton.addEventListener("click", loadSampleImage);
  pixelFileInput.addEventListener("change", () => { void onPixelFileChange(); });
  if (handoff) {
    void loadHandoffImage(handoff);
    return;
  }
  sampleLoadPending = true;
  if (pixelPreviewImg.complete) {
    if (pixelPreviewImg.naturalWidth > 0) handlePreviewLoad();
    else handlePreviewError();
  }
}

// ── Font ──────────────────────────────────────────────────────────────────

let fontRevision = 0;

function cleanDescriptor(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function cleanFamilyName(value) {
  let text = typeof value === "string" ? value.trim() : "";
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1);
    }
  }
  return text.replace(/\\(["'\\])/g, "$1").trim();
}

function normalizeFamily(value) {
  return cleanFamilyName(value).replace(/\s+/g, " ").trim().toLowerCase();
}

function firstFamily(stack) {
  const text = typeof stack === "string" ? stack : "";
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      if (character === "\\") {
        index += 1;
      } else if (character === quote) {
        quote = "";
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ",") {
      const part = cleanFamilyName(text.slice(start, index));
      if (part) return part;
      start = index + 1;
    }
  }
  return cleanFamilyName(text.slice(start));
}

function readComputedStyle(element) {
  const computed = {};
  const style = getComputedStyle(element);
  for (const [key, property] of COMPUTED_PROPERTIES) {
    let value = "";
    try {
      value = style.getPropertyValue(property);
    } catch {
      value = "";
    }
    if (typeof value === "string" && value !== "") computed[key] = value;
  }
  return computed;
}

function resolveCssUrls(src, base) {
  const text = typeof src === "string" ? src : "";
  if (!text) return "";
  return text.replace(/url\(\s*(?:(["'])(.*?)\1|([^)]*))\s*\)/gi, (match, _quote, quoted, bare) => {
    const raw = String(quoted !== undefined ? quoted : bare || "").trim();
    if (!raw) return match;
    try {
      return `url("${new URL(raw, base || document.baseURI).href}")`;
    } catch {
      return match;
    }
  });
}

function faceDescriptor(face) {
  let style = cleanDescriptor(face.style).toLowerCase() || "normal";
  let weight = cleanDescriptor(face.weight).toLowerCase() || "normal";
  if (weight === "normal") weight = "400";
  if (weight === "bold") weight = "700";
  const stretch = cleanDescriptor(face.stretch).toLowerCase() || "normal";
  const range = cleanDescriptor(face.unicodeRange).replace(/\s+/g, "").toLowerCase();
  return {
    style,
    weight,
    stretch,
    range,
    base: [normalizeFamily(face.family), style, weight, stretch].join("\u0000"),
    key: [normalizeFamily(face.family), style, weight, stretch, range].join("\u0000"),
  };
}

function isFontFaceRule(rule) {
  try {
    if (typeof CSSFontFaceRule !== "undefined" && rule instanceof CSSFontFaceRule) return true;
  } catch {
    // Fall through to the numeric rule type.
  }
  try {
    return Boolean(rule && rule.type === 5 && rule.style && typeof rule.style.getPropertyValue === "function");
  } catch {
    return false;
  }
}

function findFaceRecord(records, info) {
  const descriptor = faceDescriptor(info);
  const exact = records.get(descriptor.key);
  if (exact) return exact;
  for (const [key, existing] of records) {
    if (!key.startsWith(`${descriptor.base}\u0000`)) continue;
    const existingRange = faceDescriptor(existing).range;
    if (!existingRange || !descriptor.range || existingRange === descriptor.range) return existing;
  }
  return null;
}

function collectFontFaces() {
  const wanted = normalizeFamily(SAMPLE_FONT_FAMILY);
  const records = new Map();
  let fontSet = null;
  try {
    fontSet = document.fonts || null;
  } catch {
    fontSet = null;
  }
  const addFontFace = (face) => {
    if (!face) return;
    let rawFamily = "";
    try {
      rawFamily = face.family;
    } catch {
      rawFamily = "";
    }
    const family = cleanFamilyName(rawFamily);
    if (!family || normalizeFamily(family) !== wanted) return;
    const info = {
      family,
      style: cleanDescriptor(face.style) || "normal",
      weight: cleanDescriptor(face.weight) || "normal",
      stretch: cleanDescriptor(face.stretch) || "normal",
    };
    const unicodeRange = cleanDescriptor(face.unicodeRange);
    if (unicodeRange) info.unicodeRange = unicodeRange;
    const display = cleanDescriptor(face.display);
    if (display) info.display = display;
    const featureSettings = cleanDescriptor(face.featureSettings);
    if (featureSettings) info.featureSettings = featureSettings;
    const variationSettings = cleanDescriptor(face.variationSettings);
    if (variationSettings) info.variationSettings = variationSettings;
    let status = "";
    try {
      status = cleanDescriptor(face.status);
    } catch {
      status = "";
    }
    if (status) info.status = status;
    records.set(faceDescriptor(info).key, info);
  };
  if (fontSet) {
    try {
      if (typeof fontSet.forEach === "function") fontSet.forEach(addFontFace);
      else if (typeof fontSet[Symbol.iterator] === "function") {
        for (const face of fontSet) addFontFace(face);
      }
    } catch {
      // Leave the declared descriptors empty when FontFaceSet cannot be iterated.
    }
  }
  try {
    for (const sheet of Array.from(document.styleSheets || [])) {
      let rules = null;
      try {
        rules = sheet.cssRules;
      } catch {
        rules = null;
      }
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        if (!isFontFaceRule(rule)) continue;
        const style = rule.style;
        if (!style || typeof style.getPropertyValue !== "function") continue;
        const family = cleanFamilyName(style.getPropertyValue("font-family"));
        if (!family || normalizeFamily(family) !== wanted) continue;
        const info = {
          family,
          style: cleanDescriptor(style.getPropertyValue("font-style")) || "normal",
          weight: cleanDescriptor(style.getPropertyValue("font-weight")) || "normal",
          stretch: cleanDescriptor(style.getPropertyValue("font-stretch")) || "normal",
        };
        const unicodeRange = cleanDescriptor(style.getPropertyValue("unicode-range"));
        if (unicodeRange) info.unicodeRange = unicodeRange;
        const display = cleanDescriptor(style.getPropertyValue("font-display"));
        if (display) info.display = display;
        const featureSettings = cleanDescriptor(style.getPropertyValue("font-feature-settings"));
        if (featureSettings) info.featureSettings = featureSettings;
        const variationSettings = cleanDescriptor(style.getPropertyValue("font-variation-settings"));
        if (variationSettings) info.variationSettings = variationSettings;
        const rawSrc = cleanDescriptor(style.getPropertyValue("src"));
        if (rawSrc) info.src = resolveCssUrls(rawSrc, sheet.href || document.baseURI || "");
        if (typeof sheet.href === "string" && sheet.href) info.sheet = sheet.href;
        const existing = findFaceRecord(records, info);
        if (!existing) {
          records.set(faceDescriptor(info).key, info);
          continue;
        }
        for (const field of ["src", "sheet", "unicodeRange", "display", "featureSettings", "variationSettings", "status"]) {
          if (existing[field] === undefined && info[field] !== undefined) existing[field] = info[field];
        }
      }
    }
  } catch {
    // Cross-origin or unreadable stylesheets are skipped; faces still come from document.fonts.
  }
  return [...records.values()];
}

function resolveRendered(computed, faces, sampleText) {
  const first = firstFamily(computed.fontFamily) || SAMPLE_FONT_FAMILY;
  const rendered = { family: first, method: "font-face", generic: "monospace" };
  let fontSet = null;
  try {
    fontSet = document.fonts || null;
  } catch {
    fontSet = null;
  }
  if (!fontSet || typeof fontSet.check !== "function") {
    rendered.note = "FontFaceSet is unavailable; the rendered family is inferred from the declared stack.";
    return rendered;
  }
  const styleWord = /^(italic|oblique)/i.test(computed.fontStyle || "") ? "italic " : "";
  const weightValue = computed.fontWeight || "";
  const weightWord = /^\d+(?:\.\d+)?$/.test(weightValue) ? `${weightValue} ` : "";
  const sizeWord = /^\d+(?:\.\d+)?px$/i.test(computed.fontSize || "") ? computed.fontSize : "16px";
  const probeText = String(sampleText || "").replace(/\s+/g, "") || " ";
  let checked;
  try {
    checked = fontSet.check(`${styleWord}${weightWord}${sizeWord} "${SAMPLE_FONT_FAMILY}"`, probeText);
  } catch {
    checked = undefined;
  }
  const loaded = faces.some((face) => (
    normalizeFamily(face.family) === normalizeFamily(SAMPLE_FONT_FAMILY)
    && face.status === "loaded"
  ));
  if (checked === true || loaded) return rendered;
  rendered.note = "The bundled font face did not report as loaded, so the browser may fall back to ui-monospace or monospace.";
  return rendered;
}

async function ensureFontLoaded(spec, sampleText) {
  let fontSet = null;
  try {
    fontSet = document.fonts || null;
  } catch {
    fontSet = null;
  }
  if (!fontSet) return;
  const probeText = String(sampleText || "").replace(/\s+/g, "") || " ";
  try {
    if (typeof fontSet.load === "function") await fontSet.load(spec, probeText);
  } catch {
    // Fall through to fonts.ready; computed style still reports the fallback stack.
  }
  try {
    if (fontSet.ready && typeof fontSet.ready.then === "function") await fontSet.ready;
  } catch {
    // A failed ready promise must not stop the report.
  }
}

function effectiveFontSize() {
  const value = Number.parseFloat(fontSizeInput.value);
  if (!Number.isFinite(value)) return 16;
  return Math.min(96, Math.max(8, value));
}

function applySampleStyle() {
  const weight = fontWeightSelect.value || "600";
  const style = fontStyleSelect.value || "normal";
  const size = effectiveFontSize();
  const letterSpacing = fontLetterSpacingSelect.value || "normal";
  fontSample.style.fontWeight = weight;
  fontSample.style.fontStyle = style;
  fontSample.style.fontSize = `${size}px`;
  fontSample.style.letterSpacing = letterSpacing;
  fontSample.textContent = fontTextInput.value;
  return { weight, style, size, letterSpacing };
}

function fontSummaryField(label, rawValue, name, options) {
  const value = typeof rawValue === "string" ? rawValue : String(rawValue ?? "");
  const empty = value === "";
  const tag = value.includes("\n") || value.length > 120 ? "pre" : "code";
  const valueElement = node(document, tag, {
    className: `value${empty ? " is-empty" : ""}`,
    text: empty ? "Not applicable" : value,
    attributes: empty ? { "data-empty": "true" } : {},
  });
  return node(document, "div", { className: "field", attributes: { "data-field": name } },
    node(document, "dt", { text: label }),
    node(document, "dd", {}, valueElement, copyButton(value, label, options)));
}

async function updateFont() {
  const revision = ++fontRevision;
  const applied = applySampleStyle();
  const sampleText = fontTextInput.value;
  const styleWord = applied.style === "italic" ? "italic " : "";
  const spec = `${styleWord}${applied.weight} ${applied.size}px "${SAMPLE_FONT_FAMILY}"`;
  await ensureFontLoaded(spec, sampleText);
  if (revision !== fontRevision) return;
  try {
    const computed = readComputedStyle(fontSample);
    const faces = collectFontFaces();
    const rendered = resolveRendered(computed, faces, sampleText);
    const parent = fontSample.parentElement;
    const parentFontSizePx = parent
      ? Number.parseFloat(getComputedStyle(parent).fontSize) || 16
      : 16;
    const run = {
      chars: sampleText.length,
      sample: sampleText,
      element: { description: "span.sample-text" },
      parentFontSizePx,
      computed,
      rendered,
      faces,
    };
    const rootStyle = getComputedStyle(document.documentElement);
    const context = {
      rootFontSizePx: Number.parseFloat(rootStyle.fontSize) || 16,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
    const rows = core.formatFontAll(run, context);
    const options = renderOptions(fontOpenFamilies);
    fontSummary.replaceChildren(
      fontSummaryField("Font family", computed.fontFamily ?? "", "font-family", options),
      fontSummaryField("Font size", computed.fontSize ?? "", "font-size", options),
      fontSummaryField("Font weight", computed.fontWeight ?? "", "font-weight", options),
      fontSummaryField("Font style", computed.fontStyle ?? "", "font-style", options),
      fontSummaryField("Text color", computed.color ?? "", "color", options),
    );
    fontResult.replaceChildren(renderFamilies(rows, options, "font-run-1"));
    fontResult.setAttribute("data-state", "ok");
    fontResult.setAttribute("data-row-count", String(rows.length));
    fontSection.setAttribute("data-state", "ok");
    fontSection.setAttribute("data-ready", "true");
    fontMeta.textContent = `${sampleText.length} character${sampleText.length === 1 ? "" : "s"} · rendered ${rendered.family || "unknown"} (${rendered.method})${rendered.note ? ` · ${rendered.note}` : ""}`;
    markReadyIfComplete();
  } catch (error) {
    if (revision !== fontRevision) return;
    const options = renderOptions(fontOpenFamilies);
    fontResult.replaceChildren(renderResult({ kind: "error", tool: "font", message: messageOf(error) }, core, options));
    fontResult.setAttribute("data-state", "error");
    fontResult.removeAttribute("data-row-count");
    fontSection.setAttribute("data-state", "error");
    fontSection.setAttribute("data-ready", "true");
    fontMeta.textContent = "";
    markReadyIfComplete();
  }
}

fontForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void updateFont();
});
fontTextInput.addEventListener("input", () => { void updateFont(); });
fontWeightSelect.addEventListener("change", () => { void updateFont(); });
fontStyleSelect.addEventListener("change", () => { void updateFont(); });
fontSizeInput.addEventListener("input", () => { void updateFont(); });
fontSizeInput.addEventListener("change", () => {
  fontSizeInput.value = String(effectiveFontSize());
  void updateFont();
});
fontLetterSpacingSelect.addEventListener("change", () => { void updateFont(); });

function initFont() {
  if (fontSizeInput.value === "") fontSizeInput.value = "16";
  fontSample.textContent = fontTextInput.value;
  applySampleStyle();
  void updateFont();
}

updateColor();
initPixel();
initFont();
