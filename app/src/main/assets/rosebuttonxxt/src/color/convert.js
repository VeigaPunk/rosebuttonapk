// Conversion layer: every color-space matrix and transfer function is Culori's. The exact
// Culori 4.0.2 ES module is vendored locally so the extension has no package dependency.
import {
  converter, differenceEuclidean, modeA98, modeHsl, modeHsv, modeHwb, modeLab, modeLch,
  modeLrgb, modeOkhsl, modeOkhsv, modeOklab, modeOklch, modeP3, modeProphoto, modeRec2020,
  modeRgb, modeXyz50, modeXyz65, parse, toGamut, useMode,
} from "./vendor/culori.mjs";
/** @typedef {import("./schema.js").Color} Color */
/** @typedef {import("./schema.js").ColorSpaceId} ColorSpaceId */
/** @typedef {Exclude<ColorSpaceId, "cmyk">} CuloriSpace */
/** @typedef {"rgb"|"p3"|"a98"|"prophoto"|"rec2020"|null} Gamut */
/** @typedef {import("./schema.js").Notation & {gamut: Gamut, exact?: boolean}} Entry */

for (const mode of [
  modeRgb, modeLrgb, modeHsl, modeHsv, modeHwb, modeLab, modeLch, modeOklab, modeOklch,
  modeOkhsl, modeOkhsv, modeP3, modeA98, modeProphoto, modeRec2020, modeXyz50, modeXyz65,
]) useMode(mode);

const CHANNELS = {
  rgb: ["r", "g", "b"], lrgb: ["r", "g", "b"], p3: ["r", "g", "b"],
  a98: ["r", "g", "b"], prophoto: ["r", "g", "b"], rec2020: ["r", "g", "b"],
  hsl: ["h", "s", "l"], hsv: ["h", "s", "v"], hwb: ["h", "w", "b"],
  okhsl: ["h", "s", "l"], okhsv: ["h", "s", "v"],
  lab: ["l", "a", "b"], lch: ["l", "c", "h"], oklab: ["l", "a", "b"], oklch: ["l", "c", "h"],
  xyz50: ["x", "y", "z"], xyz65: ["x", "y", "z"], cmyk: ["c", "m", "y", "k"],
};

/** Naive device CMYK ↔ sRGB, the one conversion Culori has no mode for. */
function cmykToRgb(color) {
  const [c, m, y, k] = color.coordinates.map((v) => v ?? 0);
  return { space: "rgb", coordinates: [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)], alpha: color.alpha };
}

/**
 * Our JSON value → Culori object for conversion. A missing coordinate (`none`) is rendered as
 * zero (CSS Color 4 §4.4); Culori would instead read a missing hue as achromatic.
 */
function native(color) {
  const source = color.space === "cmyk" ? cmykToRgb(color) : color;
  const result = { mode: source.space };
  CHANNELS[source.space].forEach((key, i) => { result[key] = source.coordinates[i] ?? 0; });
  result.alpha = source.alpha ?? 0;
  return result;
}

/** Culori object → our JSON value. Alpha is reported as given; absent alpha means opaque. */
function fromCulori(value, alphaNone = false) {
  const space = value.mode;
  const keys = CHANNELS[space];
  if (keys === undefined) return undefined;
  const values = [...keys.map((key) => value[key]), value.alpha];
  if (values.some((v) => v !== undefined && !(typeof v === "number" && Number.isFinite(v)))) return undefined;
  const coordinates = keys.map((key) => value[key] ?? null);
  return { space, coordinates, alpha: alphaNone ? null : value.alpha ?? 1 };
}

/**
 * Culori's CSS Color 4 parser over the registered modes. CSS keywords are ASCII
 * case-insensitive; Culori's tokenizer is not, so the text is lowercased first.
 */
export function parseCss(text) {
  let parsed;
  try {
    parsed = parse(text.toLowerCase());
  } catch {
    // Culori 4.0.2 bug: its tokenizer's num() returns undefined for a number with an unknown
    // unit ("rgb(1px 2 3)", "hsl(0e)") and consumeCoords then reads `.type` of undefined.
    // Such text is not a valid color, which is what undefined means here.
    return undefined;
  }
  return parsed === undefined ? undefined : fromCulori(parsed, /\/\s*none\s*\)$/i.test(text));
}

/**
 * Thrown when a finite color has no finite value in another space: e.g. `lab(50 1e200 0)`,
 * whose XYZ overflows to Infinity. formatAll turns it into an empty row; nothing else catches it.
 */
export class NonFiniteColor extends Error {}

/** The color in `space`; already in it, the coordinates come back as given (`none` kept). */
export function colorIn(color, space) {
  if (color.space === space) return color;
  const converted = fromCulori(converter(space)(native(color)));
  if (converted === undefined) throw new NonFiniteColor(`no finite ${space} value`);
  return converted;
}

/** Coordinates in `space` with missing ones as 0 (CSS: missing components render as zero). */
export function coords(color, space) {
  return colorIn(color, space).coordinates.map((v) => v ?? 0);
}

/**
 * The CSS Color 4 gamut-mapping algorithm (§13.2, Culori `toGamut("rgb", "oklch")`): reduce
 * OKLCH chroma at fixed lightness and hue until the color is in sRGB or its channel clip is
 * within one JND (ΔE 0.02) of it. Lightness ≥ 1 maps to white and ≤ 0 to black.
 *
 * Culori's `clampChroma` is not used: its bisection assumes in-gamut chroma is an interval,
 * which fails along dark gamut edges (#0000c2 written as display-p3 and read back is
 * −7e-16 outside sRGB, and clampChroma cut its chroma from 0.255 to 0.216).
 */
const mapToSrgb = toGamut("rgb", "oklch");
/** deltaEOK: Euclidean distance in OKLab, the spec's color difference for gamut mapping. */
const deltaEOK = differenceEuclidean("oklab");
const JND = 0.02;

/** sRGB for display, with CSS Color 4 gamut mapping only when needed. */
export function displayRgb(color) {
  const source = native(color);
  let mapped;
  if (isInGamut(color, "rgb")) {
    mapped = converter("rgb")(source);
  } else {
    // Refuse non-finite OKLCH before bisection, which otherwise would never terminate.
    const { l, c } = converter("oklch")(source);
    if (!Number.isFinite(l) || !Number.isFinite(c)) throw new NonFiniteColor("no finite OKLCH value");
    // CSS Color 4 §13.2 returns a sufficiently close channel clip before chroma reduction.
    const raw = converter("rgb")(source);
    const clipped = { mode: "rgb", r: clamp01(raw.r), g: clamp01(raw.g), b: clamp01(raw.b) };
    const inLightRange = l > 0 && l < 1;
    mapped = inLightRange && deltaEOK(clipped, source) < JND ? clipped : mapToSrgb(source);
  }
  const rgb = [mapped.r ?? 0, mapped.g ?? 0, mapped.b ?? 0];
  if (!rgb.every(Number.isFinite)) throw new NonFiniteColor("no finite sRGB value");
  return rgb.map((v) => Math.min(1, Math.max(0, v)));
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value ?? 0));
}

/** 8-bit sRGB after gamut mapping. */
export function rgb8(color) {
  return displayRgb(color).map((v) => Math.round(v * 255));
}

/** Published matrices agree to about 1e-7; this covers their float noise, not real clipping. */
export const GAMUT_TOLERANCE = 1e-6;

export function isInGamut(color, gamut) {
  if (gamut === null) return true;
  const fields = converter(gamut)(native(color));
  return [fields.r, fields.g, fields.b].every((v) => v === undefined || (v >= -GAMUT_TOLERANCE && v <= 1 + GAMUT_TOLERANCE));
}
