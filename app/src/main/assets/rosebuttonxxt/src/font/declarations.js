// Group 1 — the declared font: computed longhands, the `font` shorthand, size units, weight,
// line-height and letter-spacing, and the block / inline / custom-property / CSSOM forms.
import { isDefaultStretch, keywordForSize, parseLength, percent, stretchKeyword } from "./size.js";
import { declaration, formatNumber, formatPx, htmlAttr, jsString, oneLine } from "./values.js";

/** Every font-related computed property, in canonical declaration order. */
export const LONGHANDS = Object.freeze([
  { key: "fontFamily", prop: "font-family" },
  { key: "fontSize", prop: "font-size" },
  { key: "fontWeight", prop: "font-weight" },
  { key: "fontStyle", prop: "font-style" },
  { key: "fontStretch", prop: "font-stretch" },
  { key: "fontVariantCaps", prop: "font-variant-caps" },
  { key: "fontVariantLigatures", prop: "font-variant-ligatures" },
  { key: "fontVariantNumeric", prop: "font-variant-numeric" },
  { key: "fontVariantEastAsian", prop: "font-variant-east-asian" },
  { key: "fontVariantAlternates", prop: "font-variant-alternates" },
  { key: "fontVariantPosition", prop: "font-variant-position" },
  { key: "fontKerning", prop: "font-kerning" },
  { key: "fontOpticalSizing", prop: "font-optical-sizing" },
  { key: "fontSizeAdjust", prop: "font-size-adjust" },
  { key: "fontSynthesis", prop: "font-synthesis" },
  { key: "fontFeatureSettings", prop: "font-feature-settings" },
  { key: "fontVariationSettings", prop: "font-variation-settings" },
  { key: "lineHeight", prop: "line-height" },
  { key: "letterSpacing", prop: "letter-spacing" },
  { key: "wordSpacing", prop: "word-spacing" },
]);

/** The font-size unit alternatives, in registry order. */
export const SIZE_UNITS = Object.freeze([
  { id: "px", label: "px", unit: "px" },
  { id: "pt", label: "pt", unit: "pt" },
  { id: "pc", label: "pc", unit: "pc" },
  { id: "in", label: "in", unit: "in" },
  { id: "cm", label: "cm", unit: "cm" },
  { id: "mm", label: "mm", unit: "mm" },
  { id: "q", label: "Q", unit: "q" },
  { id: "rem", label: "rem", unit: "rem" },
  { id: "em", label: "em", unit: "em" },
  { id: "percent", label: "%", unit: "percent" },
  { id: "vw", label: "vw", unit: "vw" },
  { id: "vh", label: "vh", unit: "vh" },
  { id: "keyword", label: "absolute-size keyword", unit: "keyword" },
]);

/** Common weight names, by numeric weight. */
const WEIGHT_NAMES = Object.freeze(new Map([
  [100, "Thin"], [200, "Extra Light"], [300, "Light"], [400, "Regular"],
  [500, "Medium"], [600, "Semi Bold"], [700, "Bold"], [800, "Extra Bold"],
  [900, "Black"], [950, "Extra Black"],
]));

const FONT_STYLE = /^(?:normal|italic|oblique(?:\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:deg|grad|rad|turn))?)$/i;
const SYNTHESIS_DEFAULT = new Set(["weight", "style", "small-caps", "position"]);

/** The value of one longhand; the family is re-serialized, the rest are computed strings. */
export function longhandValue(model, key) {
  if (key === "fontFamily") return model.familyText;
  return model.computed[key];
}

/** `font-family: …;` etc., or "" when the run has no value for the property. */
export function longhandText(model, key) {
  const property = LONGHANDS.find((entry) => entry.key === key);
  return property === undefined ? "" : declaration(property.prop, longhandValue(model, key));
}

/** Every non-empty longhand declaration, in canonical order. */
export function declarationList(model) {
  const list = [];
  for (const { key, prop } of LONGHANDS) {
    const value = longhandValue(model, key);
    if (value !== "") list.push({ key, prop, value });
  }
  return list;
}

/** True when a computed font-variant-* value is the initial normal. */
function isDefaultVariant(value) {
  return value === "" || value.trim().toLowerCase() === "normal";
}

/** True when a computed font-synthesis keeps both weight and style synthesis, the two every
 *  engine enables initially; Chrome also reports small-caps, Firefox may not. */
function isDefaultSynthesis(value) {
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.includes("weight")
    && tokens.includes("style")
    && tokens.every((token) => SYNTHESIS_DEFAULT.has(token));
}

/** A word-spacing equal to normal or zero adds nothing beyond the initial. */
function isDefaultWordSpacing(model) {
  const raw = model.computed.wordSpacing;
  if (raw === "" || raw.trim().toLowerCase() === "normal") return true;
  const parsed = parseLength(raw, {
    referencePx: model.fontSizePx,
    rootFontSizePx: model.rootFontSizePx,
    viewportWidth: model.viewportWidth,
    viewportHeight: model.viewportHeight,
  });
  return parsed !== null && parsed.px !== null && Math.abs(parsed.px) < 1e-9;
}

/** The font-size token used inside a shorthand: the used px when known. */
function shorthandSize(model) {
  return model.fontSizePx === null ? "" : formatPx(model.fontSizePx);
}

/** The `font` shorthand value, without the property name and semicolon. The shorthand can
 *  carry only style, variant-caps, weight, stretch, size/line-height and family; everything
 *  else is left to the follow-up row. */
export function shorthandValue(model) {
  const { computed } = model;
  const size = shorthandSize(model);
  if (size === "" || model.familyText === "") return "";
  const parts = [];

  const style = computed.fontStyle.trim();
  if (style !== "" && style.toLowerCase() !== "normal" && FONT_STYLE.test(style)) parts.push(style);

  if (computed.fontVariantCaps.trim().toLowerCase() === "small-caps") parts.push("small-caps");

  if (model.weight !== null && model.weight !== 400) parts.push(formatNumber(model.weight));

  const stretch = stretchKeyword(computed.fontStretch);
  if (stretch !== "" && stretch !== "normal") parts.push(stretch);

  const lineHeight = model.lineHeight.px;
  parts.push(lineHeight !== null && !model.lineHeight.normal ? `${size} / ${formatPx(lineHeight)}` : size);
  parts.push(model.familyText);
  return parts.join(" ");
}

/** Declarations the `font` shorthand cannot carry (or resets), non-initial values only. */
export function followupDeclarations(model) {
  if (shorthandValue(model) === "") return [];
  const values = new Map();
  const { computed } = model;

  const caps = computed.fontVariantCaps.trim();
  if (caps !== "" && caps.toLowerCase() !== "normal" && caps.toLowerCase() !== "small-caps") {
    values.set("fontVariantCaps", caps);
  }
  if (model.weight === null && computed.fontWeight.trim() !== "") {
    values.set("fontWeight", computed.fontWeight);
  }
  if (computed.fontStyle.trim() !== "" && !FONT_STYLE.test(computed.fontStyle.trim())) {
    values.set("fontStyle", computed.fontStyle);
  }
  if (computed.fontStretch.trim() !== "" && stretchKeyword(computed.fontStretch) === "" && !isDefaultStretch(computed.fontStretch)) {
    values.set("fontStretch", computed.fontStretch);
  }

  if (!isDefaultVariant(computed.fontVariantLigatures)) values.set("fontVariantLigatures", computed.fontVariantLigatures);
  if (!isDefaultVariant(computed.fontVariantNumeric)) values.set("fontVariantNumeric", computed.fontVariantNumeric);
  if (!isDefaultVariant(computed.fontVariantEastAsian)) values.set("fontVariantEastAsian", computed.fontVariantEastAsian);
  if (!isDefaultVariant(computed.fontVariantAlternates)) values.set("fontVariantAlternates", computed.fontVariantAlternates);
  if (!isDefaultVariant(computed.fontVariantPosition)) values.set("fontVariantPosition", computed.fontVariantPosition);
  if (computed.fontKerning.trim() !== "" && computed.fontKerning.trim().toLowerCase() !== "auto") {
    values.set("fontKerning", computed.fontKerning);
  }
  if (computed.fontOpticalSizing.trim() !== "" && computed.fontOpticalSizing.trim().toLowerCase() !== "auto") {
    values.set("fontOpticalSizing", computed.fontOpticalSizing);
  }
  if (computed.fontSizeAdjust.trim() !== "" && computed.fontSizeAdjust.trim().toLowerCase() !== "none") {
    values.set("fontSizeAdjust", computed.fontSizeAdjust);
  }
  if (computed.fontSynthesis.trim() !== "" && !isDefaultSynthesis(computed.fontSynthesis)) {
    values.set("fontSynthesis", computed.fontSynthesis);
  }
  if (computed.fontFeatureSettings.trim() !== "" && computed.fontFeatureSettings.trim().toLowerCase() !== "normal") {
    values.set("fontFeatureSettings", computed.fontFeatureSettings);
  }
  if (computed.fontVariationSettings.trim() !== "" && computed.fontVariationSettings.trim().toLowerCase() !== "normal") {
    values.set("fontVariationSettings", computed.fontVariationSettings);
  }
  if (model.lineHeight.px === null && !model.lineHeight.normal && computed.lineHeight.trim() !== "") {
    values.set("lineHeight", computed.lineHeight);
  }
  const spacing = model.letterSpacing;
  if (spacing.normal === false && (spacing.px === null ? computed.letterSpacing.trim() !== "" : Math.abs(spacing.px) > 1e-9)) {
    values.set("letterSpacing", computed.letterSpacing);
  }
  if (!isDefaultWordSpacing(model)) values.set("wordSpacing", computed.wordSpacing);

  return LONGHANDS
    .filter(({ key }) => values.has(key))
    .map(({ key, prop }) => declaration(prop, values.get(key) ?? ""))
    .filter((line) => line !== "");
}

/** One font-size unit alternative. */
export function sizeText(model, unit) {
  const px = model.fontSizePx;
  if (px === null) return "";
  let value = "";
  switch (unit) {
    case "px":
      value = formatPx(px);
      break;
    case "pt":
      value = `${formatNumber(px * (72 / 96))}pt`;
      break;
    case "pc":
      value = `${formatNumber(px / 16)}pc`;
      break;
    case "in":
      value = `${formatNumber(px / 96)}in`;
      break;
    case "cm":
      value = `${formatNumber(px * (2.54 / 96))}cm`;
      break;
    case "mm":
      value = `${formatNumber(px * (25.4 / 96))}mm`;
      break;
    case "q":
      value = `${formatNumber(px * (101.6 / 96))}Q`;
      break;
    case "rem":
      value = model.rootFontSizePx === null ? "" : `${formatNumber(px / model.rootFontSizePx)}rem`;
      break;
    case "em": {
      if (model.parentFontSizePx === null) return "";
      value = `${formatNumber(px / model.parentFontSizePx)}em`;
      break;
    }
    case "percent": {
      if (model.parentFontSizePx === null) return "";
      value = `${formatNumber((px / model.parentFontSizePx) * 100)}%`;
      break;
    }
    case "vw":
      value = model.viewportWidth === null ? "" : `${formatNumber((px / model.viewportWidth) * 100)}vw`;
      break;
    case "vh":
      value = model.viewportHeight === null ? "" : `${formatNumber((px / model.viewportHeight) * 100)}vh`;
      break;
    case "keyword":
      value = keywordForSize(px);
      break;
    default:
      value = "";
  }
  return value === "" ? "" : declaration("font-size", value);
}

/** Weight as a number, as a CSS keyword, or as its common name. */
export function weightText(model, kind) {
  const weight = model.weight;
  if (weight === null) return "";
  if (kind === "number") return declaration("font-weight", formatNumber(weight));
  if (kind === "keyword") {
    if (weight === 400) return declaration("font-weight", "normal");
    if (weight === 700) return declaration("font-weight", "bold");
    return "";
  }
  if (kind === "name") return WEIGHT_NAMES.get(weight) ?? "";
  return "";
}

/** Line-height as normal, a unitless multiplier, px, or a percentage. */
export function lineHeightText(model, kind) {
  const lineHeight = model.lineHeight;
  if (kind === "normal") return lineHeight.normal ? declaration("line-height", "normal") : "";
  if (kind === "unitless") {
    return lineHeight.ratio === null ? "" : declaration("line-height", formatNumber(lineHeight.ratio));
  }
  if (kind === "px") return lineHeight.px === null ? "" : declaration("line-height", formatPx(lineHeight.px));
  if (kind === "percent") {
    return lineHeight.ratio === null ? "" : declaration("line-height", percent(lineHeight.ratio));
  }
  return "";
}

/** Letter-spacing as normal, px, or em (em of the used font size). */
export function letterSpacingText(model, kind) {
  const spacing = model.letterSpacing;
  if (kind === "normal") return spacing.normal ? declaration("letter-spacing", "normal") : "";
  if (kind === "px") return spacing.px === null ? "" : declaration("letter-spacing", formatPx(spacing.px));
  if (kind === "em") {
    if (spacing.px === null || model.fontSizePx === null || model.fontSizePx === 0) return "";
    return declaration("letter-spacing", `${formatNumber(spacing.px / model.fontSizePx)}em`);
  }
  return "";
}

/** A selector safe to paste: one line, no braces or semicolons. */
function selectorFor(model) {
  const selector = oneLine(model.description, 200).replace(/[{};]/g, " ").replace(/\s+/g, " ").trim();
  return selector === "" ? ".element" : selector;
}

/** A complete declaration block for the run's element. */
export function blockText(model) {
  const list = declarationList(model);
  if (list.length === 0) return "";
  const body = list.map(({ prop, value }) => `  ${prop}: ${value};`).join("\n");
  return `${selectorFor(model)} {\n${body}\n}`;
}

/** A style attribute that recreates the font: the shorthand plus what it cannot carry, or
 *  every longhand when no shorthand can be formed. */
export function inlineStyleText(model) {
  const shorthand = shorthandValue(model);
  let value = "";
  if (shorthand !== "") {
    value = [`font: ${shorthand};`, ...followupDeclarations(model)].join(" ");
  } else {
    value = declarationList(model).map(({ prop, value: longhand }) => declaration(prop, longhand)).join(" ");
  }
  return value === "" ? "" : `style="${htmlAttr(value)}"`;
}

const CUSTOM_KEYS = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "lineHeight", "letterSpacing"];

/** Custom properties mirroring the core longhands, or a --font shorthand. */
export function customText(model, kind) {
  if (kind === "font") {
    const shorthand = shorthandValue(model);
    return shorthand === "" ? "" : `--font: ${shorthand};`;
  }
  const lines = [];
  for (const key of CUSTOM_KEYS) {
    const entry = LONGHANDS.find((candidate) => candidate.key === key);
    const value = longhandValue(model, key);
    if (entry !== undefined && value !== "") lines.push(declaration(`--${entry.prop}`, value));
  }
  return lines.join("\n");
}

/** CSSOM assignments: element.style.<camelCase> = "…"; */
export function cssomText(model, kind) {
  if (kind === "font") {
    const shorthand = shorthandValue(model);
    return shorthand === "" ? "" : `element.style.font = ${jsString(shorthand)};`;
  }
  return declarationList(model)
    .map(({ key, value }) => `element.style.${key} = ${jsString(value)};`)
    .join("\n");
}
