// Public surface of the font core (docs/CONTRACT.md): a FontRun plus the page's root font
// size and viewport → every way the browser lets that font be defined. Pure and DOM-free;
// no import of this module touches a document, a canvas or the FontFace API.
import { fontRegistry, formatModel } from "./registry.js";
import {
  parseFontSize, parseLetterSpacing, parseLineHeight, parseWeight,
} from "./size.js";
import {
  MAX_FACES, SRC_LIMIT, cleanValue, cssFamilyStack, isObject, oneLine, positiveNumber,
  splitFamilies, text,
} from "./values.js";

export { fontRegistry };

/**
 * The `getComputedStyle` values the report reads. A property the browser lacks is absent.
 * @typedef {object} FontComputed
 * @property {string} [fontFamily]
 * @property {string} [fontSize]
 * @property {string} [fontWeight]
 * @property {string} [fontStyle]
 * @property {string} [fontStretch]
 * @property {string} [fontVariantCaps]
 * @property {string} [fontVariantLigatures]
 * @property {string} [fontVariantNumeric]
 * @property {string} [fontVariantEastAsian]
 * @property {string} [fontVariantAlternates]
 * @property {string} [fontVariantPosition]
 * @property {string} [fontKerning]
 * @property {string} [fontOpticalSizing]
 * @property {string} [fontSizeAdjust]
 * @property {string} [fontSynthesis]
 * @property {string} [fontFeatureSettings]
 * @property {string} [fontVariationSettings]
 * @property {string} [lineHeight]
 * @property {string} [letterSpacing]
 * @property {string} [wordSpacing]
 * @property {string} [textTransform]
 * @property {string} [color]
 */

/**
 * One @font-face record for the rendered family.
 * @typedef {object} FontFaceInfo
 * @property {string} family
 * @property {string} style
 * @property {string} weight
 * @property {string} stretch
 * @property {string} [unicodeRange]
 * @property {string} [display]
 * @property {string} [featureSettings]
 * @property {string} [variationSettings]
 * @property {string} [status]
 * @property {string} [src] the src descriptor, URLs resolved absolute
 * @property {string} [sheet]
 */

/**
 * The run of selected text and what the browser says about it.
 * @typedef {object} FontRun
 * @property {number} [chars]
 * @property {string} [sample]
 * @property {{ description?: string }} [element]
 * @property {number} [parentFontSizePx]
 * @property {FontComputed} [computed]
 * @property {{ family?: string | null, method?: string, generic?: string, note?: string }} [rendered]
 * @property {FontFaceInfo[]} [faces]
 */

/**
 * The page facts the unit conversions need.
 * @typedef {object} FontContext
 * @property {number} [rootFontSizePx] the root element's font size in px
 * @property {{ width?: number, height?: number }} [viewport] the layout viewport in CSS px
 */

/**
 * One output row. `text` is "" when this definition path has no value for the run.
 * @typedef {object} FontRow
 * @property {string} id stable registry id
 * @property {string} label
 * @property {string} family display label of the family
 * @property {string} familyId stable family id
 * @property {string} text
 * @property {string} [note] what could not be determined, in user words
 */

const COMPUTED_KEYS = Object.freeze([
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch",
  "fontVariantCaps", "fontVariantLigatures", "fontVariantNumeric", "fontVariantEastAsian",
  "fontVariantAlternates", "fontVariantPosition", "fontKerning", "fontOpticalSizing",
  "fontSizeAdjust", "fontSynthesis", "fontFeatureSettings", "fontVariationSettings",
  "lineHeight", "letterSpacing", "wordSpacing", "textTransform", "color",
]);

/** The shape every formatter reads; built once per call, never throws. */
function emptyComputed() {
  const computed = {};
  for (const key of COMPUTED_KEYS) computed[key] = "";
  return computed;
}

function emptyModel() {
  return {
    computed: emptyComputed(),
    parentFontSizePx: null,
    rootFontSizePx: null,
    viewportWidth: null,
    viewportHeight: null,
    fontSizePx: null,
    stackFamilies: [],
    familyText: "",
    rendered: { family: "", method: "", generic: "", note: "" },
    faces: [],
    description: "",
    weight: null,
    lineHeight: { normal: false, ratio: null, px: null },
    letterSpacing: { normal: false, px: null },
  };
}

/** Read a property that may be missing, of any type, or absent entirely. */
function read(object, key) {
  try {
    return object[key];
  } catch {
    return undefined;
  }
}

function normalizeComputed(source) {
  const computed = {};
  for (const key of COMPUTED_KEYS) {
    computed[key] = cleanValue(read(source, key));
  }
  return computed;
}

function normalizeFace(face) {
  return {
    family: cleanValue(text(read(face, "family"), 512)).trim(),
    style: cleanValue(text(read(face, "style"), 128)).trim(),
    weight: cleanValue(text(read(face, "weight"), 128)).trim(),
    stretch: cleanValue(text(read(face, "stretch"), 128)).trim(),
    unicodeRange: cleanValue(text(read(face, "unicodeRange"), 512)).trim(),
    display: cleanValue(text(read(face, "display"), 128)).trim(),
    featureSettings: cleanValue(text(read(face, "featureSettings"), 512)).trim(),
    variationSettings: cleanValue(text(read(face, "variationSettings"), 512)).trim(),
    src: cleanValue(text(read(face, "src"), SRC_LIMIT)).trim(),
  };
}

function normalize(run, context) {
  const source = isObject(run) ? run : {};
  const settings = isObject(context) ? context : {};

  const computedSource = read(source, "computed");
  const computed = normalizeComputed(isObject(computedSource) ? computedSource : {});
  const parentFontSizePx = positiveNumber(read(source, "parentFontSizePx"));
  const rootFontSizePx = positiveNumber(read(settings, "rootFontSizePx"));
  const viewportSource = read(settings, "viewport");
  const viewport = isObject(viewportSource) ? viewportSource : {};
  const viewportWidth = positiveNumber(read(viewport, "width"));
  const viewportHeight = positiveNumber(read(viewport, "height"));

  const fontSizePx = parseFontSize(computed.fontSize, {
    referencePx: parentFontSizePx, rootFontSizePx, viewportWidth, viewportHeight,
  });
  const stackFamilies = splitFamilies(computed.fontFamily);

  const renderedRecord = read(source, "rendered");
  const renderedSource = isObject(renderedRecord) ? renderedRecord : {};
  const rendered = {
    family: text(read(renderedSource, "family"), 2048).trim(),
    method: oneLine(read(renderedSource, "method"), 64).toLowerCase(),
    generic: cleanValue(text(read(renderedSource, "generic"), 512)).trim(),
    note: oneLine(read(renderedSource, "note"), 1024),
  };

  const faces = [];
  const faceSource = read(source, "faces");
  if (Array.isArray(faceSource)) {
    for (const face of faceSource.slice(0, MAX_FACES)) {
      if (isObject(face)) faces.push(normalizeFace(face));
    }
  }

  const elementSource = read(source, "element");
  const element = isObject(elementSource) ? elementSource : {};

  const lineHeightRefs = { fontSizePx, rootFontSizePx, viewportWidth, viewportHeight };
  const letterSpacingRefs = { referencePx: fontSizePx, rootFontSizePx, viewportWidth, viewportHeight };

  return {
    computed,
    parentFontSizePx,
    rootFontSizePx,
    viewportWidth,
    viewportHeight,
    fontSizePx,
    stackFamilies,
    familyText: cssFamilyStack(stackFamilies),
    rendered,
    faces,
    description: oneLine(read(element, "description"), 200),
    weight: parseWeight(computed.fontWeight),
    lineHeight: parseLineHeight(computed.lineHeight, lineHeightRefs),
    letterSpacing: parseLetterSpacing(computed.letterSpacing, letterSpacingRefs),
  };
}

/** An all-empty row set, for the impossible case where normalization itself throws. */
function emptyRows() {
  return fontRegistry.map(({ id, label, family, familyId }) => ({ id, label, family, familyId, text: "" }));
}

/**
 * Every way the run's font can be defined: CSS longhands and shorthand, size units, weight,
 * line-height and letter-spacing, declaration/inline/custom-property forms, @font-face and
 * local(), preload, CSSOM, the FontFace API, canvas, SVG, legacy <font>, and derived facts.
 * One row per fontRegistry entry, in registry order; `text` is "" when the path has no value.
 * @param {FontRun} run
 * @param {FontContext} [context]
 * @returns {FontRow[]} never throws, for any JSON input
 */
export function formatFontAll(run, context) {
  let model;
  try {
    model = normalize(run, context);
  } catch {
    model = emptyModel();
  }
  try {
    return formatModel(model);
  } catch {
    return emptyRows();
  }
}
