// Group 5 — platform code: Android #AARRGGBB, Jetpack Compose Color(0xAARRGGBB), SwiftUI
// Color(red:green:blue:opacity:), GLSL vec3/vec4. All sRGB-encoded and gamut-mapped.
import { displayRgb } from "./convert.js";
import { alpha8, byte, hex6, num } from "./format.js";
import { bounded, fromBytes, hexBytes, number } from "./parse.js";

const FAMILY = "Platform code";
const FAMILY_ID = "platform";
const UNIT = String.raw`([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)`;
const SWIFTUI = new RegExp(String.raw`^Color\(\s*(?:\.sRGB\s*,\s*)?red:\s*${UNIT}\s*,\s*green:\s*${UNIT}\s*,\s*blue:\s*${UNIT}\s*(?:,\s*opacity:\s*${UNIT}\s*)?\)$`);
const GLSL = new RegExp(String.raw`^vec([34])\(\s*${UNIT}\s*,\s*${UNIT}\s*,\s*${UNIT}\s*(?:,\s*${UNIT}\s*)?\)$`);

/** 0–1 values (alpha last, default 1) as an sRGB Color; undefined when out of range. */
function unitColor(values) {
  const [r, g, b, a] = values.map((v) => (v === undefined ? undefined : bounded(number(v), 0, 1)));
  if (r == null || g == null || b == null || (values[3] !== undefined && a == null)) return undefined;
  return { space: "rgb", coordinates: [r, g, b], alpha: a ?? 1 };
}

/** A GLSL float literal: always has a decimal point. */
function float(value) {
  const text = num(value);
  return text.includes(".") ? text : `${text}.0`;
}

function argb(color) {
  return `${byte(alpha8(color))}${hex6(color)}`.toUpperCase();
}

export const platformEntries = [
  { id: "android-argb", label: "Android #AARRGGBB (format-only: same shape as CSS #RRGGBBAA)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => `#${argb(color)}` },
  { id: "compose", label: "Jetpack Compose Color(0xAARRGGBB)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = /^Color\(\s*0x([0-9a-f]{8})\s*\)$/i.exec(text);
      if (match === null) return undefined;
      const [a, r, g, b] = hexBytes(match[1]);
      return fromBytes(r, g, b, a);
    },
    format: (color) => `Color(0x${argb(color)})` },
  { id: "swiftui", label: "SwiftUI Color(red:green:blue:opacity:)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = SWIFTUI.exec(text);
      return match === null ? undefined : unitColor(match.slice(1));
    },
    format: (color) => {
      const [r, g, b] = displayRgb(color).map((v) => num(v));
      return `Color(red: ${r}, green: ${g}, blue: ${b}, opacity: ${num(color.alpha ?? 0)})`;
    } },
  { id: "glsl-vec3", label: "GLSL vec3 (sRGB-encoded)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = GLSL.exec(text);
      return match === null || match[1] !== "3" || match[5] !== undefined ? undefined : unitColor(match.slice(2, 5));
    },
    format: (color) => `vec3(${displayRgb(color).map(float).join(", ")})` },
  { id: "glsl-vec4", label: "GLSL vec4 (sRGB-encoded, alpha last)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const match = GLSL.exec(text);
      return match === null || match[1] !== "4" || match[5] === undefined ? undefined : unitColor(match.slice(2, 6));
    },
    format: (color) => `vec4(${[...displayRgb(color), color.alpha ?? 0].map(float).join(", ")})` },
];
