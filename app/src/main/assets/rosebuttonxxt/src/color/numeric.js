// Group 3 — numeric forms: 0xRRGGBB, 8-bit and 0–1 float tuples, HSV, OKHSL, OKHSV and naive
// CMYK. All are sRGB-bounded and format the gamut-mapped color. HSV/OKHSL/OKHSV math is
// Culori's; CMYK is the naive device formula (no ICC profile), labelled as such.
import { coords, displayRgb, rgb8 } from "./convert.js";
import { alpha8, cssAlpha, hex6, num, pct } from "./format.js";
import { alpha, build, bounded, call, coordinate, fromBytes, hexBytes, number, tuple } from "./parse.js";

const FAMILY = "Numeric";
const FAMILY_ID = "numeric";

/** Hue in degrees: a number, optionally with `deg`; `none` is missing. */
function hue(text) {
  return coordinate(text.replace(/deg$/i, ""));
}

/** `name(h s% x%)`, h in degrees, the rest percentages; Culori converts. */
function cylinder(space, label, digits) {
  const id = space;
  const read = (h, s, x) => ({ space, coordinates: [h, s, x], alpha: 1 });
  return {
    id, label, family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const parsed = call(text, [id]);
      if (parsed === undefined || parsed.args.length !== 3) return undefined;
      // Percentages are required and non-negative but not capped at 100%: Ottosson's
      // approximate gamut puts real sRGB colors past it.
      const percent = (value) => (value.endsWith("%") ? bounded(coordinate(value, 0.01), 0, Infinity) : undefined);
      const [h, s, x] = parsed.args;
      return build(space, [hue(h), percent(s), percent(x)], alpha(parsed.alpha));
    },
    format: (color) => {
      const target = rgb8(color);
      const [h, s, x] = coords({ space: "rgb", coordinates: displayRgb(color), alpha: 1 }, space);
      const [sText, xText] = [num(s * 100, digits), num(x * 100, digits)];
      const step = 10 ** -digits;
      const rounded = Number(num(h, digits));
      // OKHSL/OKHSV are discontinuous at blue: choose the nearest printed hue that reads
      // back as the same 8-bit color, trying one printed step in either direction.
      const hText = [rounded, rounded + step, rounded - step].map((v) => num(v, digits)).find((candidate) => {
        const back = rgb8(read(Number(candidate), Number(sText) / 100, Number(xText) / 100));
        return back.every((v, i) => v === target[i]);
      }) ?? num(h, digits);
      return `${id}(${hText} ${sText}% ${xText}%${cssAlpha(color)})`;
    },
  };
}

export const numericEntries = [
  { id: "hex-0x", label: "0xRRGGBB", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      if (!/^0x[0-9a-f]{6}$/i.test(text)) return undefined;
      const [r, g, b] = hexBytes(text.slice(2));
      return fromBytes(r, g, b);
    },
    format: (color) => `0x${hex6(color)}` },
  { id: "tuple-8bit", label: "8-bit tuple (R, G, B 0–255[, A]: A ≤ 1 is 0–1 alpha, an integer 2–255 is 8-bit alpha)",
    family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const parts = tuple(text);
      if (parts === undefined || !parts.slice(0, 3).every((p) => /^\d{1,3}$/.test(p))) return undefined;
      const [r, g, b] = parts.slice(0, 3).map(Number);
      if (Math.max(r, g, b) > 255) return undefined;
      if (parts[3] === undefined) return fromBytes(r, g, b);
      const a = number(parts[3]);
      if (a !== undefined && a >= 0 && a <= 1) return { space: "rgb", coordinates: [r / 255, g / 255, b / 255], alpha: a };
      return a !== undefined && Number.isInteger(a) && a >= 2 && a <= 255 ? fromBytes(r, g, b, a) : undefined;
    },
    format: (color) => [...rgb8(color), ...(color.alpha === 1 ? [] : [num(color.alpha ?? 0)])].join(", ") },
  { id: "tuple-float", label: "float tuple (R, G, B[, A] 0–1)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const parts = tuple(text);
      if (parts === undefined || !parts.every((p) => p.includes("."))) return undefined;
      const values = parts.map((p) => bounded(number(p), 0, 1));
      if (values.some((v) => v === undefined)) return undefined;
      const [r, g, b, a = 1] = values;
      return { space: "rgb", coordinates: [r, g, b], alpha: a };
    },
    format: (color) => [...displayRgb(color), ...(color.alpha === 1 ? [] : [color.alpha ?? 0])].map((v) => v.toFixed(4)).join(", ") },
  cylinder("hsv", "HSV (HSB)", 2),
  cylinder("okhsl", "OKHSL", 4),
  cylinder("okhsv", "OKHSV", 4),
  { id: "cmyk", label: "CMYK (naive, device-dependent)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    parse: (text) => {
      const parsed = call(text, ["cmyk", "device-cmyk"]);
      if (parsed === undefined || parsed.args.length !== 4) return undefined;
      return build("cmyk", parsed.args.map((a) => bounded(coordinate(a, 0.01), 0, 1)), alpha(parsed.alpha));
    },
    format: (color) => {
      const [r, g, b] = displayRgb(color);
      const k = 1 - Math.max(r, g, b);
      const cmy = k === 1 ? [0, 0, 0] : [r, g, b].map((v) => (1 - v - k) / (1 - k));
      return `cmyk(${[...cmy, k].map((v) => pct(v, 2)).join(" ")}${cssAlpha(color)})`;
    } },
];
