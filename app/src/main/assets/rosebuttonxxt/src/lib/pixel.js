// Screenshot pixel mapping and decoding for the picker (docs/CONTRACT.md).
//
// `mapScreenshotPoint` is pure and runs under Node. `decodeCapturedPng` uses browser-only
// globals (`createImageBitmap`, `OffscreenCanvas`; a DOM canvas is the fallback). Nothing here
// fetches: the screenshot arrives as a data URL and is decoded from its bytes.

/** The only data URL shape `tabs.captureVisibleTab` produces. */
const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/i;
const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** `visualViewport.scale` is 1 unless the user pinch-zoomed; anything else cannot be mapped. */
const PINCH_TOLERANCE = 1e-3;
/**
 * A screenshot may differ from viewport × dpr by one rounded CSS pixel (innerWidth and
 * innerHeight are integers, so that is `dpr` device px) and one rounded bitmap pixel.
 */
const ROUNDING_DEVICE_PX = 1;
const ROUNDING_SLACK = 1e-9;

const CANNOT_DECODE = "Cannot decode the screenshot: ";
const OUTSIDE_VIEWPORT = "Cannot determine: the point is outside the captured viewport.";

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ width: number, height: number }} Size
 * @typedef {{ ok: true, device: Point, scale: number } | { ok: false, message: string }} Mapping
 */

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function failure(message) {
  return { ok: false, message };
}

function pinchZoomMessage(visualScale) {
  const level = isFiniteNumber(visualScale)
    ? `is active (${visualScale.toFixed(2)}×)`
    : "could not be read";
  return `Cannot determine: pinch zoom ${level}, so screenshot pixels do not map to page coordinates. Reset pinch zoom and pick again.`;
}

function screenshotMismatchMessage(viewport, bitmap, dpr) {
  return `Cannot determine: the screenshot is ${bitmap.width}×${bitmap.height} device px but the viewport is ${viewport.width}×${viewport.height} CSS px at ${dpr}×, so screenshot pixels do not map to page coordinates.`;
}

/**
 * A pointer sits on a whole device pixel, so the CSS coordinate the page reports is
 * `k / dpr` for an integer k, i.e. exactly on the lower edge of pixel k. `dpr` reaches the
 * page as a single-precision number (1.1 is 1.100000023841858, 0.9 is 0.8999999761581421),
 * so the product back can land a hair under k. This much of a device pixel is forgiven,
 * which is far more than the float error at any viewport size and far less than a pixel.
 */
const DEVICE_EDGE_SLACK = 1e-3;

/** The screenshot pixel containing the CSS coordinate; never -0 for the top and left edges. */
function deviceCoordinate(cssPx, scale) {
  const value = Math.floor(cssPx * scale + DEVICE_EDGE_SLACK);
  return value === 0 ? 0 : value;
}

/**
 * Maps a CSS-pixel click point to a pixel in the captured screenshot.
 *
 * The mapping is accepted only when the point is inside the viewport, the screenshot really is
 * the viewport at `dpr` (up to the rounding of one CSS px and one device px), and the horizontal
 * and vertical ratios agree. Anything else is an error result: a wrong pixel is worse than no
 * answer.
 *
 * @param {Point} point Click point in CSS px of the top-level layout viewport.
 * @param {Size} viewport Top-level `innerWidth` / `innerHeight`, CSS px.
 * @param {Size} bitmap Captured screenshot dimensions, device px.
 * @param {number} dpr `devicePixelRatio` of the page (it includes page zoom).
 * @param {number} [visualScale] `visualViewport.scale`; 1 when the property is absent.
 * @param {{ allowExtraHeight?: boolean }} [options] Fenix may return a taller bitmap than
 *   the layout viewport, with page (0,0) at the bitmap origin; nowhere else is a mismatch accepted.
 * @returns {Mapping}
 */
export function mapScreenshotPoint(point, viewport, bitmap, dpr, visualScale = 1, options = {}) {
  // Checked first: while the user is pinch-zoomed, no screenshot pixel corresponds to the CSS
  // point the page reported, whatever the rest of the numbers say.
  if (!isFiniteNumber(visualScale) || Math.abs(visualScale - 1) > PINCH_TOLERANCE) {
    return failure(pinchZoomMessage(visualScale));
  }
  if (
    !point || typeof point !== "object"
    || !isFiniteNumber(point.x) || !isFiniteNumber(point.y)
    || point.x < 0 || point.y < 0
  ) {
    return failure("Cannot determine: the click position is not valid.");
  }
  if (
    !viewport || typeof viewport !== "object"
    || !isFiniteNumber(viewport.width) || !isFiniteNumber(viewport.height)
    || viewport.width <= 0 || viewport.height <= 0
  ) {
    return failure("Cannot determine: the page viewport size is not valid.");
  }
  if (
    !bitmap || typeof bitmap !== "object"
    || !Number.isSafeInteger(bitmap.width) || !Number.isSafeInteger(bitmap.height)
    || bitmap.width <= 0 || bitmap.height <= 0
  ) {
    return failure("Cannot determine: the captured screenshot size is not valid.");
  }
  if (!isFiniteNumber(dpr) || dpr <= 0) {
    return failure("Cannot determine: the device pixel ratio is not valid.");
  }

  // The screenshot is the device-pixel raster of the viewport: both axes must derive the same
  // device-pixel ratio, and that ratio must be the page's dpr. The tolerance is the rounding of
  // innerWidth/innerHeight (one CSS px = dpr device px) plus one device pixel for the captured
  // bitmap, and nothing more.
  const extraHeight = options.allowExtraHeight === true
    ? Math.max(0, Math.round(bitmap.height - viewport.height * dpr))
    : 0;
  const scaleX = bitmap.width / viewport.width;
  const scaleY = (bitmap.height - extraHeight) / viewport.height;
  const roundingDevicePx = dpr + ROUNDING_DEVICE_PX;
  const roundingX = (roundingDevicePx + ROUNDING_SLACK) / viewport.width;
  const roundingY = (roundingDevicePx + ROUNDING_SLACK) / viewport.height;
  if (
    Math.abs(scaleX - scaleY) > roundingX + roundingY
    || Math.abs(scaleX - dpr) > roundingX
    || Math.abs(scaleY - dpr) > roundingY
  ) {
    return failure(screenshotMismatchMessage(viewport, bitmap, dpr));
  }

  // The viewport edges are half-open: the point at x === width is already outside.
  if (point.x >= viewport.width || point.y >= viewport.height) {
    return failure(OUTSIDE_VIEWPORT);
  }
  const device = {
    x: deviceCoordinate(point.x, dpr),
    y: deviceCoordinate(point.y, dpr),
  };
  if (device.x < 0 || device.y < 0 || device.x >= bitmap.width || device.y >= bitmap.height) {
    // A screenshot that is a rounded pixel short can leave the last CSS sliver uncaptured.
    return failure(OUTSIDE_VIEWPORT);
  }
  // dpr is the authoritative screenshot px per CSS px; the derived ratios above only prove the
  // bitmap fits it, and using it keeps the mapping and the reported scale identical.
  return { ok: true, device, scale: dpr };
}

/** Decode the base64 body of a PNG data URL into bytes after checking it really is a PNG. */
function readPngDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") {
    throw new Error(`${CANNOT_DECODE}expected a PNG data URL.`);
  }
  const match = PNG_DATA_URL.exec(dataUrl);
  if (!match) {
    throw new Error(`${CANNOT_DECODE}expected a PNG data URL.`);
  }
  let binary;
  try {
    binary = atob(match[1]);
  } catch {
    throw new Error(`${CANNOT_DECODE}the image data is not valid base64.`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  if (
    bytes.length < PNG_SIGNATURE.length
    || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)
  ) {
    throw new Error(`${CANNOT_DECODE}the image data is not a PNG.`);
  }
  return bytes;
}

/**
 * Reads the decoded bitmap into RGBA bytes. OffscreenCanvas is the fast path; a DOM canvas is
 * used where it does not exist or gives no 2D context.
 */
function readPixels(bitmap, width, height) {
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
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      throw new Error(`${CANNOT_DECODE}this browser cannot read image pixels.`);
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      context = canvas.getContext("2d", { willReadFrequently: true });
    } catch {
      context = null;
    }
    if (!context) {
      throw new Error(`${CANNOT_DECODE}this browser cannot read image pixels.`);
    }
  }
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, width, height);
  if (!image || image.data.length !== width * height * 4) {
    throw new Error(`${CANNOT_DECODE}the image pixels could not be read.`);
  }
  return image.data;
}

/**
 * Decodes a `data:image/png;base64,` screenshot without a network request and returns its RGBA
 * pixels in row-major order.
 *
 * @param {string} dataUrl The screenshot data URL.
 * @returns {Promise<{ width: number, height: number, data: Uint8ClampedArray }>}
 */
export async function decodeCapturedPng(dataUrl) {
  const bytes = readPngDataUrl(dataUrl);
  if (typeof createImageBitmap !== "function") {
    throw new Error(`${CANNOT_DECODE}this browser cannot decode images.`);
  }
  let bitmap;
  try {
    // From bytes, not a URL: the page's CSP and any network state are irrelevant.
    bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
  } catch {
    throw new Error(`${CANNOT_DECODE}the PNG could not be read.`);
  }
  try {
    const width = bitmap?.width;
    const height = bitmap?.height;
    if (
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0
    ) {
      throw new Error(`${CANNOT_DECODE}the decoded image has no pixels.`);
    }
    return { width, height, data: readPixels(bitmap, width, height) };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(CANNOT_DECODE)) throw error;
    throw new Error(`${CANNOT_DECODE}the image pixels could not be read.`);
  } finally {
    if (typeof bitmap?.close === "function") bitmap.close();
  }
}

/**
 * Decodes a screenshot and samples the pixel a pick points at.
 *
 * @param {string} dataUrl The screenshot data URL produced by the background.
 * @param {{ point: Point, viewport: Size, dpr: number, visualScale?: number }} pick
 *   The `rbx:pick` pixel fields, in CSS px.
 * @param {{ allowExtraHeight?: boolean }} [options] capture-layout allowances
 * @returns {Promise<{ rgba: [number, number, number, number], point: Point,
 *   device: Point, scale: number }>}
 */
export async function sampleCapturedPixel(dataUrl, pick, options = {}) {
  const shot = await decodeCapturedPng(dataUrl);
  const mapping = mapScreenshotPoint(
    pick?.point,
    pick?.viewport,
    shot,
    pick?.dpr,
    pick?.visualScale,
    options,
  );
  if (!mapping.ok) throw new Error(mapping.message);
  const { x, y } = mapping.device;
  const offset = (y * shot.width + x) * 4;
  return {
    rgba: [shot.data[offset], shot.data[offset + 1], shot.data[offset + 2], shot.data[offset + 3]],
    point: { x: pick.point.x, y: pick.point.y },
    device: mapping.device,
    scale: mapping.scale,
  };
}
