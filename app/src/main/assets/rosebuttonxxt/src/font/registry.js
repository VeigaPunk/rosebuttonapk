// The font report's registry: one stable id per row, in the order the panel shows them.
// Families follow the ways a browser lets a font be defined (docs/CONTRACT.md).

import {
  LONGHANDS, SIZE_UNITS, blockText, cssomText, customText, followupDeclarations,
  inlineStyleText, letterSpacingText, lineHeightText, longhandText, shorthandValue, sizeText,
  weightText,
} from "./declarations.js";
import {
  canvasFontKerningText, canvasFontStretchText, canvasFontVariantCapsText, canvasFontText,
  canvasLetterSpacingText, fontFaceAddText, fontFaceConstructorText, fontFaceLoadText,
  fontFaceText, legacyFontText, localFaceText, preloadText, svgText,
} from "./sources.js";
import {
  genericText, methodText, noteText, renderedFamilyText, stackPositionText, stackText,
} from "./derived.js";

/** Display labels, grouped by the definition path (familyId). */
const FAMILY = Object.freeze({
  longhands: "CSS longhands",
  shorthand: "Font shorthand",
  size: "Font size",
  weight: "Font weight",
  lineHeight: "Line height",
  letterSpacing: "Letter spacing",
  block: "Declaration block",
  inline: "Inline style",
  custom: "Custom properties",
  face: "@font-face",
  preload: "Font preload",
  cssom: "CSSOM",
  faceApi: "FontFace API",
  canvas: "Canvas",
  svg: "SVG",
  legacy: "Legacy <font>",
  derived: "Derived facts",
});

/** @typedef {"css-longhands"|"css-shorthand"|"css-size"|"css-weight"|"css-line-height"|"css-letter-spacing"|"css-block"|"css-inline"|"css-custom"|"font-face"|"font-preload"|"cssom"|"font-face-api"|"canvas"|"svg"|"legacy"|"derived"} FamilyId */

/** @typedef {object} Entry
 * @property {string} id
 * @property {string} label
 * @property {string} family
 * @property {FamilyId} familyId
 * @property {(model: object) => string | { text: string, note?: string }} format */

const longhandEntries = LONGHANDS.map(({ key, prop }) => ({
  id: `longhand-${prop}`,
  label: prop,
  family: FAMILY.longhands,
  familyId: "css-longhands",
  format: (model) => longhandText(model, key),
}));

const sizeEntries = SIZE_UNITS.map(({ id, label, unit }) => ({
  id: `size-${id}`,
  label,
  family: FAMILY.size,
  familyId: "css-size",
  format: (model) => sizeText(model, unit),
}));

const lineHeightEntries = [
  { id: "line-height-normal", label: "normal", format: (model) => lineHeightText(model, "normal") },
  { id: "line-height-unitless", label: "unitless", format: (model) => lineHeightText(model, "unitless") },
  { id: "line-height-px", label: "px", format: (model) => lineHeightText(model, "px") },
  { id: "line-height-percent", label: "%", format: (model) => lineHeightText(model, "percent") },
].map((entry) => ({ ...entry, family: FAMILY.lineHeight, familyId: "css-line-height" }));

const letterSpacingEntries = [
  { id: "letter-spacing-px", label: "px", format: (model) => letterSpacingText(model, "px") },
  { id: "letter-spacing-em", label: "em", format: (model) => letterSpacingText(model, "em") },
  { id: "letter-spacing-normal", label: "normal", format: (model) => letterSpacingText(model, "normal") },
].map((entry) => ({ ...entry, family: FAMILY.letterSpacing, familyId: "css-letter-spacing" }));

/** Every registry entry, in display order. */
const ENTRIES = Object.freeze([
  ...longhandEntries,
  {
    id: "font-shorthand",
    label: "font shorthand",
    family: FAMILY.shorthand,
    familyId: "css-shorthand",
    format: (model) => {
      const value = shorthandValue(model);
      return value === "" ? "" : `font: ${value};`;
    },
  },
  {
    id: "font-shorthand-followups",
    label: "Longhands the shorthand cannot carry",
    family: FAMILY.shorthand,
    familyId: "css-shorthand",
    format: (model) => followupDeclarations(model).join("\n"),
  },
  ...sizeEntries,
  {
    id: "weight-number",
    label: "number",
    family: FAMILY.weight,
    familyId: "css-weight",
    format: (model) => weightText(model, "number"),
  },
  {
    id: "weight-keyword",
    label: "keyword",
    family: FAMILY.weight,
    familyId: "css-weight",
    format: (model) => weightText(model, "keyword"),
  },
  {
    id: "weight-name",
    label: "common name",
    family: FAMILY.weight,
    familyId: "css-weight",
    format: (model) => weightText(model, "name"),
  },
  ...lineHeightEntries,
  ...letterSpacingEntries,
  {
    id: "declaration-block",
    label: "Full declaration block",
    family: FAMILY.block,
    familyId: "css-block",
    format: (model) => blockText(model),
  },
  {
    id: "inline-style",
    label: "style attribute",
    family: FAMILY.inline,
    familyId: "css-inline",
    format: (model) => inlineStyleText(model),
  },
  {
    id: "custom-longhands",
    label: "Custom properties",
    family: FAMILY.custom,
    familyId: "css-custom",
    format: (model) => customText(model, "longhands"),
  },
  {
    id: "custom-font",
    label: "--font shorthand",
    family: FAMILY.custom,
    familyId: "css-custom",
    format: (model) => customText(model, "font"),
  },
  {
    id: "font-face-rule",
    label: "Rebuilt @font-face",
    family: FAMILY.face,
    familyId: "font-face",
    format: (model) => fontFaceText(model),
  },
  {
    id: "font-face-local",
    label: "local() form",
    family: FAMILY.face,
    familyId: "font-face",
    format: (model) => localFaceText(model),
  },
  {
    id: "preload-link",
    label: "Preload link",
    family: FAMILY.preload,
    familyId: "font-preload",
    format: (model) => preloadText(model),
  },
  {
    id: "cssom-longhands",
    label: "element.style longhands",
    family: FAMILY.cssom,
    familyId: "cssom",
    format: (model) => cssomText(model, "longhands"),
  },
  {
    id: "cssom-font",
    label: "element.style.font",
    family: FAMILY.cssom,
    familyId: "cssom",
    format: (model) => cssomText(model, "font"),
  },
  {
    id: "font-face-constructor",
    label: "FontFace constructor",
    family: FAMILY.faceApi,
    familyId: "font-face-api",
    format: (model) => fontFaceConstructorText(model),
  },
  {
    id: "font-face-add",
    label: "document.fonts.add",
    family: FAMILY.faceApi,
    familyId: "font-face-api",
    format: (model) => fontFaceAddText(model),
  },
  {
    id: "font-face-load",
    label: "document.fonts.load",
    family: FAMILY.faceApi,
    familyId: "font-face-api",
    format: (model) => fontFaceLoadText(model),
  },
  {
    id: "canvas-font",
    label: "ctx.font",
    family: FAMILY.canvas,
    familyId: "canvas",
    format: (model) => canvasFontText(model),
  },
  {
    id: "canvas-letter-spacing",
    label: "ctx.letterSpacing",
    family: FAMILY.canvas,
    familyId: "canvas",
    format: (model) => canvasLetterSpacingText(model),
  },
  {
    id: "canvas-font-kerning",
    label: "ctx.fontKerning",
    family: FAMILY.canvas,
    familyId: "canvas",
    format: (model) => canvasFontKerningText(model),
  },
  {
    id: "canvas-font-stretch",
    label: "ctx.fontStretch",
    family: FAMILY.canvas,
    familyId: "canvas",
    format: (model) => canvasFontStretchText(model),
  },
  {
    id: "canvas-font-variant-caps",
    label: "ctx.fontVariantCaps",
    family: FAMILY.canvas,
    familyId: "canvas",
    format: (model) => canvasFontVariantCapsText(model),
  },
  {
    id: "svg-presentation-attributes",
    label: "Presentation attributes",
    family: FAMILY.svg,
    familyId: "svg",
    format: (model) => svgText(model),
  },
  {
    id: "legacy-font",
    label: "Nearest size",
    family: FAMILY.legacy,
    familyId: "legacy",
    format: (model) => legacyFontText(model),
  },
  {
    id: "derived-rendered-family",
    label: "Rendered family",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => renderedFamilyText(model),
  },
  {
    id: "derived-method",
    label: "Determination method",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => methodText(model),
  },
  {
    id: "derived-generic",
    label: "Generic family",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => genericText(model),
  },
  {
    id: "derived-stack-position",
    label: "Position in the stack",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => stackPositionText(model),
  },
  {
    id: "derived-stack",
    label: "Family stack",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => stackText(model),
  },
  {
    id: "derived-note",
    label: "Note",
    family: FAMILY.derived,
    familyId: "derived",
    format: (model) => noteText(model),
  },
].map((entry) => Object.freeze(entry)));

/** The public registry: ids, labels and families only, in output order. */
export const fontRegistry = Object.freeze(ENTRIES.map(({ format: _format, ...entry }) => Object.freeze(entry)));

/** Format every row. Kept here so the registry and the output cannot drift apart. */
export function formatModel(model) {
  return ENTRIES.map(({ id, label, family, familyId, format }) => {
    let text = "";
    let note;
    try {
      const result = format(model);
      if (typeof result === "string") {
        text = result;
      } else if (result !== null && typeof result === "object") {
        text = typeof result.text === "string" ? result.text : "";
        note = typeof result.note === "string" && result.note !== "" ? result.note : undefined;
      }
    } catch {
      text = "";
    }
    return note === undefined
      ? { id, label, family, familyId, text }
      : { id, label, family, familyId, text, note };
  });
}
