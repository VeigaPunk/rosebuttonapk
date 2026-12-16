// Group 3 — what the run says about the family the browser actually uses: the rendered
// family, how it was determined, the generic keyword, and the declaration stack.

import { cssFamily, oneLine } from "./values.js";

const METHODS = Object.freeze({
  "font-face": "@font-face",
  local: "Local font",
  generic: "Generic family",
  unknown: "Unknown",
});

/** The family the browser uses, serialized as CSS. */
export function renderedFamilyText(model) {
  return cssFamily(model.rendered.family);
}

/** How the rendered family was determined, in user words. */
export function methodText(model) {
  const method = oneLine(model.rendered.method, 64).toLowerCase();
  if (method === "") return "";
  return METHODS[method] ?? oneLine(model.rendered.method, 64);
}

/** The generic keyword when the match is a generic family. */
export function genericText(model) {
  let generic = model.rendered.generic;
  if (generic === "" && model.rendered.method.toLowerCase() === "generic") generic = model.rendered.family;
  return generic === "" ? "" : cssFamily(generic);
}

/** The rendered family's 1-based position in the declared stack. */
export function stackPositionText(model) {
  const family = model.rendered.family.trim().toLowerCase();
  if (family === "") return "";
  const index = model.stackFamilies.findIndex((name) => name.trim().toLowerCase() === family);
  return index < 0 ? "" : `${index + 1} of ${model.stackFamilies.length}`;
}

/** Every family in the declared stack, numbered. */
export function stackText(model) {
  return model.stackFamilies.map((name, index) => `${index + 1}. ${cssFamily(name)}`).join("\n");
}

/** The run's own note about what could not be determined. */
export function noteText(model) {
  return oneLine(model.rendered.note);
}
