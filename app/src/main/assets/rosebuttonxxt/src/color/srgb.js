// Group 1 — CSS sRGB: hex, rgb() modern and legacy, the CSS named colors, hsl(), hwb().
// Parsing is Culori's CSS Color 4 parser; each entry only checks that the text is its form.
import { colorsNamed } from "./vendor/culori.mjs";
import { coords, displayRgb, parseCss, rgb8 } from "./convert.js";
import { alpha8, byte, cssAlpha, hex6, num, pct } from "./format.js";

const FAMILY = "CSS sRGB";
const FAMILY_ID = "css-srgb";

/** Culori CSS parse, accepted only when the text has the notation's own shape and space. */
function cssOf(text, shape, space) {
  if (!shape.test(text)) return undefined;
  const color = parseCss(text);
  return color?.space === space ? color : undefined;
}

/** rgb()/rgba(): channels are clamped at parsed-value time (CSS Color 4 §5.1). */
function rgbClamped(text, shape) {
  const color = cssOf(text, shape, "rgb");
  return color && { ...color, coordinates: color.coordinates.map((v) => (v === null ? null : Math.min(1, Math.max(0, v)))) };
}

/** hsl(): only negative saturation is clamped at parsed-value time (CSS Color 4 §7). */
function hslClamped(text) {
  const color = cssOf(text, /^hsla?\(/i, "hsl");
  if (color === undefined) return undefined;
  const [h, s, l] = color.coordinates;
  return { ...color, coordinates: [h ?? null, s === null || s === undefined ? null : Math.max(0, s), l ?? null] };
}

/** Nearest 12-bit color (each channel a doubled hex digit). */
function short(color, withAlpha) {
  const digits = [...rgb8(color), ...(withAlpha ? [alpha8(color)] : [])];
  return `#${digits.map((v) => Math.round(v / 17).toString(16)).join("")}`;
}

/** Exact CSS name for the 8-bit color, first in alphabetical order; "" when none. */
const NAME_BY_VALUE = new Map();
for (const [name, value] of Object.entries(colorsNamed)) if (!NAME_BY_VALUE.has(value)) NAME_BY_VALUE.set(value, name);

/** Modern CSS syntax in a cylindrical sRGB space, from the gamut-mapped color. */
function cylindrical(fn, color) {
  const [h, x, y] = coords({ space: "rgb", coordinates: displayRgb(color), alpha: 1 }, fn);
  return `${fn}(${num(h, 2)} ${pct(x, 2)} ${pct(y, 2)}${cssAlpha(color)})`;
}

export const srgbEntries = [
  { id: "hex3", label: "#RGB (nearest 12-bit)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^#[0-9a-f]{3}$/i, "rgb"),
    format: (color) => short(color, false) },
  { id: "hex4", label: "#RGBA (nearest 16-bit)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^#[0-9a-f]{4}$/i, "rgb"),
    format: (color) => short(color, true) },
  { id: "hex6", label: "#RRGGBB", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^#[0-9a-f]{6}$/i, "rgb"),
    format: (color) => `#${hex6(color)}` },
  { id: "hex8", label: "#RRGGBBAA", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^#[0-9a-f]{8}$/i, "rgb"),
    format: (color) => `#${hex6(color)}${byte(alpha8(color))}` },
  { id: "rgb", label: "rgb() modern", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => rgbClamped(text, /^rgba?\([^,]*\)$/i),
    format: (color) => `rgb(${rgb8(color).join(" ")}${cssAlpha(color)})` },
  { id: "rgb-legacy", label: "rgb() / rgba() legacy", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => rgbClamped(text, /^rgba?\([^,]*,[^,]*,[^,]*(,[^,]*)?\)$/i),
    format: (color) => color.alpha === 1
      ? `rgb(${rgb8(color).join(", ")})`
      : `rgba(${rgb8(color).join(", ")}, ${num(color.alpha ?? 0)})` },
  { id: "named", label: "CSS named color (exact match)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^[a-z]+$/i, "rgb"),
    format: (color) => {
      const [r, g, b] = rgb8(color);
      return color.alpha === 1 ? NAME_BY_VALUE.get((r << 16) | (g << 8) | b) ?? "" : "";
    } },
  { id: "hsl", label: "hsl()", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: hslClamped,
    format: (color) => cylindrical("hsl", color) },
  { id: "hwb", label: "hwb()", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => cssOf(text, /^hwb\(/i, "hwb"),
    format: (color) => cylindrical("hwb", color) },
];
