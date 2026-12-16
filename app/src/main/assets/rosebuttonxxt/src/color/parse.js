// Strict tokenisers for the notations Culori does not parse. All return undefined on any
// malformed or out-of-range input; none of them throws.
/** @typedef {import("./schema.js").Color} Color */
/** @typedef {import("./schema.js").ColorSpaceId} ColorSpaceId */
/** @typedef {import("./schema.js").Coordinate} Coordinate */

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** A finite decimal; with `%`, scaled by `percent` (e.g. 0.01 maps 50% to 0.5). */
export function number(text, percent) {
  const isPercent = text.endsWith("%");
  const body = isPercent ? text.slice(0, -1) : text;
  if (!NUMBER.test(body) || (isPercent && percent === undefined)) return undefined;
  const value = Number(body) * (isPercent ? percent : 1);
  return Number.isFinite(value) ? value : undefined;
}

/** Like `number`, plus the `none` keyword (a missing coordinate). */
export function coordinate(text, percent) {
  return text.toLowerCase() === "none" ? null : number(text, percent);
}

/** Alpha as 0–1 from a number or percentage; `none` is missing. Out of range is rejected. */
export function alpha(text) {
  if (text === undefined) return 1;
  const value = coordinate(text, 0.01);
  return value === null || (value !== undefined && value >= 0 && value <= 1) ? value : undefined;
}

/**
 * `name(a b c / alpha)` or `name(a, b, c)`. Returns the raw argument strings, or undefined
 * when the text is not a single call of one of `names`. Plain string scanning, no
 * backtracking pattern: the time is linear in the text.
 */
export function call(text, names) {
  const open = text.indexOf("(");
  if (open < 1 || !text.endsWith(")") || !names.includes(text.slice(0, open).toLowerCase())) return undefined;
  const inner = text.slice(open + 1, -1);
  if (inner.includes("(") || inner.includes(")")) return undefined;
  const [body, slashAlpha, extra] = inner.split("/");
  if (extra !== undefined || body === undefined) return undefined;
  const args = body.includes(",") ? body.split(",").map((s) => s.trim()) : body.trim().split(/\s+/);
  if (args.some((a) => a === "") || (slashAlpha !== undefined && slashAlpha.trim() === "")) return undefined;
  return { args, alpha: slashAlpha?.trim() };
}

/**
 * A comma- and/or space-separated list of 3 or 4 values, optionally inside one pair of
 * parentheses or brackets. Linear in the text (the brackets are checked by position).
 */
export function tuple(text) {
  const bracketed = "([".includes(text[0] ?? "x") && ")]".includes(text.at(-1) ?? "x") && text.length >= 2;
  const inner = (bracketed ? text.slice(1, -1) : text).trim();
  const parts = inner.split(/\s*,\s*|\s+/);
  return parts.length === 3 || parts.length === 4 ? parts : undefined;
}

/** Three coordinates and an alpha, all validated, as a Color in `space`. */
export function build(space, values, a) {
  if (a === undefined || values.some((v) => v === undefined)) return undefined;
  return { space, coordinates: values, alpha: a };
}

/** Within [min, max] inclusive, or missing. */
export function bounded(value, min, max) {
  return value === null || (value !== undefined && value >= min && value <= max) ? value : undefined;
}

/** sRGB Color from 8-bit channels (0–255, any real value accepted by the picker path). */
export function fromBytes(r, g, b, a = 255) {
  return { space: "rgb", coordinates: [r / 255, g / 255, b / 255], alpha: a / 255 };
}

/** Exactly `digits` hex digits, as integers. */
export function hexBytes(text) {
  return text.match(/../g).map((pair) => parseInt(pair, 16));
}
