// Group 6 — derived facts, format-only: WCAG 2 relative luminance, contrast against black and
// white, nearest CSS named color. Computed on the displayed (gamut-mapped) sRGB color.
import { colorsNamed, differenceEuclidean, nearest, wcagLuminance } from "./vendor/culori.mjs";
import { displayRgb } from "./convert.js";
import { num } from "./format.js";

const FAMILY = "Derived";
const FAMILY_ID = "derived";
const NAMES = Object.keys(colorsNamed);
/** Nearest by Euclidean distance in OKLab (perceptual); ties keep alphabetical order. */
const nearestName = nearest(NAMES, differenceEuclidean("oklab"));

/** A WCAG 2 contrast ratio, truncated to two decimals (never rounded up to a threshold). */
function ratio(lighter, darker) {
  return `${num(Math.floor(((lighter + 0.05) / (darker + 0.05)) * 100 + 1e-9) / 100, 2)}:1`;
}

/** WCAG 2 relative luminance of the displayed color composited over black or white. */
function luminanceOver(color, background) {
  const a = color.alpha ?? 0;
  const [r, g, b] = displayRgb(color).map((v) => a * v + (1 - a) * background);
  return wcagLuminance({ mode: "rgb", r, g, b });
}

export const derivedEntries = [
  { id: "luminance", label: "Relative luminance (WCAG 2; opaque colors only)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => (color.alpha === 1 ? num(luminanceOver(color, 0)) : "") },
  { id: "contrast-black", label: "Contrast against black (WCAG 2; translucent colors composited over black)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => ratio(luminanceOver(color, 0), 0) },
  { id: "contrast-white", label: "Contrast against white (WCAG 2; translucent colors composited over white)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => ratio(1, luminanceOver(color, 1)) },
  { id: "nearest-name", label: "Nearest CSS named color (OKLab distance)", family: FAMILY, familyId: FAMILY_ID, gamut: "rgb",
    format: (color) => {
      const [r, g, b] = displayRgb(color);
      return nearestName({ mode: "rgb", r, g, b }, 1)[0];
    } },
];
