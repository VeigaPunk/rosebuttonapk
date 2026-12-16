// Group 2 — how the browser sources, loads and draws the font: @font-face (and local()),
// preload, the FontFace API, canvas, SVG presentation attributes and the legacy <font>.
import { legacySizeFor, parseLength, stretchKeyword } from "./size.js";
import {
  GENERIC_FAMILIES, cssFamily, cssString, formatPx, htmlAttr, jsString, localsFromSrc, oneLine,
  urlsFromSrc,
} from "./values.js";

const FONT_STYLE = /^(?:normal|italic|oblique(?:\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:deg|grad|rad|turn))?)$/i;

/** Extension → preload MIME type. */
const FONT_TYPES = Object.freeze({
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  ttc: "font/collection",
  eot: "application/vnd.ms-fontobject",
});

/** The family a face describes; the rendered family is the fallback the contract implies. */
function faceFamily(face, model) {
  return face.family !== "" ? face.family : model.rendered.family;
}

/** The style/weight/stretch/… descriptors shared by both @font-face forms. */
function faceDescriptorLines(face, family, withRange) {
  const lines = [`font-family: ${cssFamily(family)};`];
  if (face.style !== "") lines.push(`font-style: ${face.style};`);
  if (face.weight !== "") lines.push(`font-weight: ${face.weight};`);
  if (face.stretch !== "") lines.push(`font-stretch: ${face.stretch};`);
  if (withRange && face.unicodeRange !== "") lines.push(`unicode-range: ${face.unicodeRange};`);
  if (withRange && face.display !== "") lines.push(`font-display: ${face.display};`);
  if (face.featureSettings !== "") lines.push(`font-feature-settings: ${face.featureSettings};`);
  if (face.variationSettings !== "") lines.push(`font-variation-settings: ${face.variationSettings};`);
  return lines;
}

function ruleText(lines) {
  return `@font-face {\n${lines.map((line) => `  ${line}`).join("\n")}\n}`;
}

/** Every face rebuilt as @font-face; src is included only when the face reports one. */
export function fontFaceText(model) {
  const rules = [];
  let missingSrc = false;
  for (const face of model.faces) {
    const family = faceFamily(face, model);
    if (family === "") continue;
    const lines = faceDescriptorLines(face, family, true);
    if (face.src !== "") lines.push(`src: ${face.src};`);
    else missingSrc = true;
    rules.push(ruleText(lines));
  }
  if (rules.length === 0) return "";
  return {
    text: rules.join("\n\n"),
    note: missingSrc ? "One or more faces have no readable src." : undefined,
  };
}

/** The same faces as local()-only @font-face rules: the names the face reports, else the
 *  family name itself. */
export function localFaceText(model) {
  const rules = [];
  for (const face of model.faces) {
    const family = faceFamily(face, model);
    if (family === "") continue;
    const names = localsFromSrc(face.src);
    const sources = names.length > 0 ? names : [family];
    const lines = faceDescriptorLines(face, family, false);
    lines.push(`src: ${sources.map((name) => `local(${cssString(name)})`).join(", ")};`);
    rules.push(ruleText(lines));
  }
  if (rules.length === 0) return "";
  return {
    text: rules.join("\n\n"),
    note: "Local font names differ by platform; local() must match the name the font is installed under.",
  };
}

function fontType(url) {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  const dot = path.lastIndexOf(".");
  if (dot < 0) return "";
  return FONT_TYPES[path.slice(dot + 1)] ?? "";
}

/** `<link rel="preload" as="font">` for every URL a face reports. */
export function preloadText(model) {
  const seen = new Set();
  const links = [];
  for (const face of model.faces) {
    for (const url of urlsFromSrc(face.src)) {
      if (url === "" || seen.has(url) || /^data:/i.test(url)) continue;
      seen.add(url);
      const type = fontType(url);
      links.push(`<link rel="preload" href="${htmlAttr(url)}" as="font"${type === "" ? "" : ` type="${type}"`} crossorigin>`);
    }
  }
  return links.join("\n");
}

function isGenericFamily(name) {
  return GENERIC_FAMILIES.has(name.trim().toLowerCase());
}

/** The family the FontFace snippets target: the rendered family when it is a real font, else
 *  the first real face family. A generic-only stack has nothing to load. */
function loadFamily(model) {
  if (model.rendered.method === "generic") return "";
  const rendered = model.rendered.family;
  if (rendered !== "" && !isGenericFamily(rendered)) return rendered;
  for (const face of model.faces) {
    const family = face.family;
    if (family !== "" && !isGenericFamily(family)) return family;
  }
  return "";
}

/** The source argument for `new FontFace`: one URL, one local(), else local(family). */
function fontFaceSource(face, family) {
  const urls = urlsFromSrc(face.src);
  if (urls.length > 0) return `url(${cssString(urls[0])})`;
  const locals = localsFromSrc(face.src);
  if (locals.length > 0) return `local(${cssString(locals[0])})`;
  return `local(${cssString(family)})`;
}

function descriptorJson(face) {
  const fields = [
    ["style", "style"], ["weight", "weight"], ["stretch", "stretch"],
    ["unicodeRange", "unicodeRange"], ["display", "display"],
    ["featureSettings", "featureSettings"], ["variationSettings", "variationSettings"],
  ];
  const entries = [];
  for (const [field, key] of fields) {
    const value = face[field];
    if (value !== "") entries.push(`${key}: ${jsString(value)}`);
  }
  return entries.length === 0 ? "" : `{ ${entries.join(", ")} }`;
}

/** The faces used by both FontFace rows, capped so a hostile list stays small. */
function constructorFaces(model, family) {
  const faces = model.faces
    .slice(0, 8)
    .map((face) => ({ ...face, family: faceFamily(face, model) }))
    .filter((face) => face.family !== "" && !isGenericFamily(face.family));
  if (faces.length === 0) {
    faces.push({
      family, src: "", style: "", weight: "", stretch: "", unicodeRange: "",
      display: "", featureSettings: "", variationSettings: "",
    });
  }
  return faces;
}

/** `new FontFace(...)` statements for the run's faces. */
export function fontFaceConstructorText(model) {
  const family = loadFamily(model);
  if (family === "") return "";
  const faces = constructorFaces(model, family);
  return faces.map((face, index) => {
    const name = faces.length > 1 ? `face${index + 1}` : "face";
    const descriptors = descriptorJson(face);
    const source = fontFaceSource(face, face.family);
    return `const ${name} = new FontFace(${jsString(face.family)}, ${jsString(source)}${descriptors === "" ? "" : `, ${descriptors}`});`;
  }).join("\n");
}

/** `document.fonts.add(...)` lines matching the constructor row's variable names. */
export function fontFaceAddText(model) {
  const constructor = fontFaceConstructorText(model);
  if (constructor === "") return "";
  const count = constructor.split("\n").length;
  if (count === 1) return "document.fonts.add(face);";
  return Array.from({ length: count }, (_, index) => `document.fonts.add(face${index + 1});`).join("\n");
}

/** `document.fonts.load("style weight size family")` for the rendered family. */
export function fontFaceLoadText(model) {
  const family = loadFamily(model);
  if (family === "" || model.fontSizePx === null) return "";
  const parts = [];
  const style = model.computed.fontStyle.trim();
  if (style !== "" && style.toLowerCase() !== "normal" && FONT_STYLE.test(style)) parts.push(style);
  if (model.computed.fontVariantCaps.trim().toLowerCase() === "small-caps") parts.push("small-caps");
  if (model.weight !== null && model.weight !== 400) parts.push(String(model.weight));
  const stretch = stretchKeyword(model.computed.fontStretch);
  if (stretch !== "" && stretch !== "normal") parts.push(stretch);
  parts.push(formatPx(model.fontSizePx));
  parts.push(cssFamily(family));
  return `await document.fonts.load(${jsString(parts.join(" "))});`;
}

/** A canvas font shorthand: what ctx.font accepts, without line-height. */
export function canvasFontText(model) {
  if (model.fontSizePx === null || model.familyText === "") return "";
  const parts = [];
  const style = model.computed.fontStyle.trim();
  if (style !== "" && style.toLowerCase() !== "normal" && FONT_STYLE.test(style)) parts.push(style);
  if (model.computed.fontVariantCaps.trim().toLowerCase() === "small-caps") parts.push("small-caps");
  if (model.weight !== null && model.weight !== 400) parts.push(String(model.weight));
  // Chromium drops a stretch component from ctx.font; ctx.fontStretch is the effective path.
  parts.push(formatPx(model.fontSizePx));
  parts.push(model.familyText);
  return `ctx.font = ${jsString(parts.join(" "))};`;
}

/** ctx.letterSpacing in px; normal is the canvas default 0px. */
export function canvasLetterSpacingText(model) {
  if (model.letterSpacing.px !== null) return `ctx.letterSpacing = ${jsString(formatPx(model.letterSpacing.px))};`;
  if (model.letterSpacing.normal) return `ctx.letterSpacing = ${jsString("0px")};`;
  return "";
}

export function canvasFontKerningText(model) {
  const value = model.computed.fontKerning.trim();
  if (value === "") return "";
  return `ctx.fontKerning = ${jsString(value)};`;
}

export function canvasFontStretchText(model) {
  const value = model.computed.fontStretch.trim();
  if (value === "") return "";
  return `ctx.fontStretch = ${jsString(value)};`;
}

export function canvasFontVariantCapsText(model) {
  const value = model.computed.fontVariantCaps.trim();
  if (value === "") return "";
  return `ctx.fontVariantCaps = ${jsString(value)};`;
}

/** SVG presentation attributes. */
export function svgText(model) {
  const attrs = [];
  if (model.familyText !== "") attrs.push(`font-family="${htmlAttr(model.familyText)}"`);
  if (model.fontSizePx !== null) attrs.push(`font-size="${htmlAttr(formatPx(model.fontSizePx))}"`);
  if (model.computed.fontStyle.trim() !== "") attrs.push(`font-style="${htmlAttr(model.computed.fontStyle.trim())}"`);
  if (model.computed.fontWeight.trim() !== "") attrs.push(`font-weight="${htmlAttr(model.computed.fontWeight.trim())}"`);
  if (model.computed.fontStretch.trim() !== "") attrs.push(`font-stretch="${htmlAttr(model.computed.fontStretch.trim())}"`);
  if (model.computed.fontVariantCaps.trim().toLowerCase() === "small-caps") attrs.push('font-variant="small-caps"');
  if (model.letterSpacing.px !== null && Math.abs(model.letterSpacing.px) > 1e-9) {
    attrs.push(`letter-spacing="${htmlAttr(formatPx(model.letterSpacing.px))}"`);
  }
  const wordSpacing = model.computed.wordSpacing.trim();
  if (wordSpacing !== "" && wordSpacing.toLowerCase() !== "normal") {
    const parsed = parseLength(wordSpacing, {
      referencePx: model.fontSizePx,
      rootFontSizePx: model.rootFontSizePx,
      viewportWidth: model.viewportWidth,
      viewportHeight: model.viewportHeight,
    });
    if (parsed === null || parsed.px === null || Math.abs(parsed.px) > 1e-9) {
      attrs.push(`word-spacing="${htmlAttr(wordSpacing)}"`);
    }
  }
  if (attrs.length === 0) return "";
  return `<text ${attrs.join(" ")}>…</text>`;
}

/** The nearest legacy <font size="1">–<font size="7"> and the face attribute. */
export function legacyFontText(model) {
  const legacy = legacySizeFor(model.fontSizePx);
  const face = model.stackFamilies.map((name) => oneLine(name, 128)).join(", ");
  if (legacy === null && face === "") return "";
  const faceAttribute = face === "" ? "" : ` face="${htmlAttr(face)}"`;
  const sizeAttribute = legacy === null ? "" : ` size="${legacy.size}"`;
  const note = legacy === null
    ? undefined
    : `Legacy <font> has seven sizes; ${legacy.size} (${legacy.px}px) is the nearest.`;
  return { text: `<font${faceAttribute}${sizeAttribute}>…</font>`, note };
}
