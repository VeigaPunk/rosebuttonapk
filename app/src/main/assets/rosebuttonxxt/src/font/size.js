// Length and metric parsing for the font core. Computed styles arrive in px, but hostile or
// hand-written runs can carry any CSS unit; these helpers resolve the units the report
// supports and return null rather than guessing.

import { formatNumber, text } from "./values.js";

/** CSS absolute sizes at the default medium of 16px (CSS Fonts 4 §2.2). */
export const ABSOLUTE_SIZES = Object.freeze([
  { keyword: "xx-small", px: 9 },
  { keyword: "x-small", px: 10 },
  { keyword: "small", px: 13 },
  { keyword: "medium", px: 16 },
  { keyword: "large", px: 18 },
  { keyword: "x-large", px: 24 },
  { keyword: "xx-large", px: 32 },
  { keyword: "xxx-large", px: 48 },
]);

/** HTML `<font size>` 1–7 at the default medium of 16px, as Chromium and Gecko resolve it. */
export const LEGACY_SIZES = Object.freeze([10, 13, 16, 18, 24, 32, 48]);

/** Percentage values of the CSS font-stretch keywords (CSS Fonts 4 §2.3). */
const STRETCH_KEYWORDS = Object.freeze({
  "ultra-condensed": 50,
  "extra-condensed": 62.5,
  condensed: 75,
  "semi-condensed": 87.5,
  normal: 100,
  "semi-expanded": 112.5,
  expanded: 125,
  "extra-expanded": 150,
  "ultra-expanded": 200,
});

const LENGTH = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/i;

/**
 * A length or number parsed from a CSS token.
 * @typedef {object} ParsedLength
 * @property {string} unit lowercase unit; "" for a unitless number, "%" for a percentage
 * @property {number} number the numeric value as written
 * @property {number|null} px the resolved length in px, when the unit and references allow
 */

/**
 * Parse one CSS length token and resolve it against the run's references.
 * @param {string} value
 * @param {object} refs
 * @param {number|null} [refs.referencePx] reference for em/% (the parent font size for
 *   font-size, the used font size for line-height and letter-spacing)
 * @param {number|null} [refs.rootFontSizePx]
 * @param {number|null} [refs.viewportWidth]
 * @param {number|null} [refs.viewportHeight]
 * @returns {ParsedLength|null}
 */
export function parseLength(value, refs = {}) {
  const raw = text(value, 512).trim();
  const match = LENGTH.exec(raw);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return null;
  const unit = match[2].toLowerCase();
  const reference = typeof refs.referencePx === "number" && Number.isFinite(refs.referencePx) ? refs.referencePx : null;
  const root = typeof refs.rootFontSizePx === "number" && Number.isFinite(refs.rootFontSizePx) ? refs.rootFontSizePx : null;
  const width = typeof refs.viewportWidth === "number" && Number.isFinite(refs.viewportWidth) ? refs.viewportWidth : null;
  const height = typeof refs.viewportHeight === "number" && Number.isFinite(refs.viewportHeight) ? refs.viewportHeight : null;

  let px = null;
  switch (unit) {
    case "":
      px = null;
      break;
    case "px":
      px = number;
      break;
    case "pt":
      px = number * (96 / 72);
      break;
    case "pc":
      px = number * 16;
      break;
    case "in":
      px = number * 96;
      break;
    case "cm":
      px = number * (96 / 2.54);
      break;
    case "mm":
      px = number * (96 / 25.4);
      break;
    case "q":
      px = number * (96 / 101.6);
      break;
    case "rem":
      px = root !== null && root > 0 ? number * root : null;
      break;
    case "em":
      px = reference !== null && reference > 0 ? number * reference : null;
      break;
    case "%":
      px = reference !== null && reference > 0 ? (number / 100) * reference : null;
      break;
    case "vw":
      px = width !== null && width > 0 ? (number / 100) * width : null;
      break;
    case "vh":
      px = height !== null && height > 0 ? (number / 100) * height : null;
      break;
    default:
      return null;
  }
  if (px !== null && !Number.isFinite(px)) return null;
  return { unit, number, px };
}

/** A computed font-size resolved to used px. em/% use the parent font size. */
export function parseFontSize(value, refs = {}) {
  const raw = text(value, 512).trim().toLowerCase();
  if (raw === "") return null;
  for (const size of ABSOLUTE_SIZES) {
    if (raw === size.keyword) return size.px;
  }
  const parsed = parseLength(raw, refs);
  if (parsed === null || parsed.unit === "") return null;
  if (parsed.px === null || parsed.px < 0) return null;
  return parsed.px;
}

/** The absolute-size keyword a px size matches exactly, or "". */
export function keywordForSize(px) {
  if (typeof px !== "number" || !Number.isFinite(px)) return "";
  const match = ABSOLUTE_SIZES.find((size) => Math.abs(size.px - px) < 1e-6);
  return match === undefined ? "" : match.keyword;
}

/** The legacy `<font size>` 1–7 nearest to a px size, plus that size's px. */
export function legacySizeFor(px) {
  if (typeof px !== "number" || !Number.isFinite(px)) return null;
  let best = 0;
  for (let index = 1; index < LEGACY_SIZES.length; index += 1) {
    if (Math.abs(LEGACY_SIZES[index] - px) < Math.abs(LEGACY_SIZES[best] - px)) best = index;
  }
  return { size: best + 1, px: LEGACY_SIZES[best] };
}

/** The CSS font-stretch keyword a computed stretch value denotes, or "". */
export function stretchKeyword(value) {
  const raw = text(value, 128).trim().toLowerCase();
  if (raw === "") return "";
  if (Object.hasOwn(STRETCH_KEYWORDS, raw)) return raw;
  const percent = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%$/.exec(raw);
  if (percent === null) return "";
  const number = Number(percent[1]);
  for (const [keyword, percentage] of Object.entries(STRETCH_KEYWORDS)) {
    if (Math.abs(number - percentage) < 0.01) return keyword;
  }
  return "";
}

/** True when a computed stretch is the initial value (normal or 100%). */
export function isDefaultStretch(value) {
  const keyword = stretchKeyword(value);
  if (keyword !== "") return keyword === "normal";
  return text(value, 128).trim() === "";
}

/** A computed font-weight as 1–1000, or null. normal/bold are 400/700. */
export function parseWeight(value) {
  const raw = text(value, 128).trim().toLowerCase();
  if (raw === "normal") return 400;
  if (raw === "bold") return 700;
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isFinite(number) && number >= 1 && number <= 1000 ? number : null;
}

/**
 * A used line-height.
 * @typedef {object} LineHeight
 * @property {boolean} normal whether the computed value is the keyword normal
 * @property {number|null} ratio multiplier of the element's font size
 * @property {number|null} px used line height in px
 */

/** Resolve a computed line-height against the used font size. */
export function parseLineHeight(value, refs = {}) {
  const result = { normal: false, ratio: null, px: null };
  const raw = text(value, 512).trim();
  if (raw === "") return result;
  if (raw.toLowerCase() === "normal") {
    result.normal = true;
    return result;
  }
  const fontSize = typeof refs.fontSizePx === "number" && Number.isFinite(refs.fontSizePx) ? refs.fontSizePx : null;
  const parsed = parseLength(raw, { ...refs, referencePx: fontSize });
  if (parsed === null) return result;
  if (parsed.unit === "") {
    if (parsed.number < 0) return result;
    result.ratio = parsed.number;
    if (fontSize !== null && fontSize > 0) result.px = parsed.number * fontSize;
    return result;
  }
  if (parsed.px === null || parsed.px < 0) return result;
  result.px = parsed.px;
  if (fontSize !== null && fontSize > 0) result.ratio = parsed.px / fontSize;
  return result;
}

/**
 * A used letter-spacing.
 * @typedef {object} LetterSpacing
 * @property {boolean} normal whether the computed value is the keyword normal
 * @property {number|null} px signed letter spacing in px
 */

/** Resolve a computed letter-spacing. Percentages and unitless numbers are not lengths. */
export function parseLetterSpacing(value, refs = {}) {
  const result = { normal: false, px: null };
  const raw = text(value, 512).trim();
  if (raw === "") return result;
  if (raw.toLowerCase() === "normal") {
    result.normal = true;
    return result;
  }
  const parsed = parseLength(raw, refs);
  if (parsed === null || parsed.unit === "" || parsed.unit === "%" || parsed.px === null) return result;
  result.px = parsed.px;
  return result;
}

/** A ratio as a percentage token, e.g. 1.5 → "150%". */
export function percent(ratio) {
  const value = formatNumber(ratio * 100);
  return value === "" ? "" : `${value}%`;
}
