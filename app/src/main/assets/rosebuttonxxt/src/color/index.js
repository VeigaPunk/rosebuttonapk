// Public surface of the color core: text → Color (parseColor), pixel → Color (fromRgba8),
// Color → every registered notation (formatAll). Pure and DOM-free.
import { isInGamut, NonFiniteColor, withColorMemo } from "./convert.js";
import { cssEntries } from "./css.js";
import { derivedEntries } from "./derived.js";
import { numericEntries } from "./numeric.js";
import { fromBytes } from "./parse.js";
import { platformEntries } from "./platform.js";
import { srgbEntries } from "./srgb.js";
import { terminalEntries } from "./terminal.js";

const ENTRIES = [
  ...srgbEntries, ...cssEntries, ...numericEntries, ...terminalEntries, ...platformEntries, ...derivedEntries,
];

/** Every notation, in display order. Entries without `parse` are format-only. */
export const registry = Object.freeze(
  ENTRIES.map(({ gamut: _gamut, exact: _exact, ...notation }) => Object.freeze(notation)),
);

/** One 8-bit channel: rounded and clamped to 0–255; a non-finite value is 0. */
function byte(value) {
  return Number.isFinite(value) ? Math.min(255, Math.max(0, Math.round(value))) : 0;
}

/** A Color from 8-bit sRGB pixel values; alpha defaults to opaque. */
export function fromRgba8(r, g, b, a = 255) {
  return fromBytes(byte(r), byte(g), byte(b), byte(a));
}

/** The row's text; "" when the color has no finite value in the row's space. */
function text(format, color) {
  try {
    return format(color);
  } catch (error) {
    if (error instanceof NonFiniteColor) return "";
    throw error;
  }
}

/** One row per registry entry, in registry order. */
export function formatAll(color) {
  return withColorMemo(color, () => {
    const srgb = isInGamut(color, "rgb");
    return ENTRIES.map(({ id, label, family, familyId, format, gamut, exact }) => {
      const written = text(format, color);
      return {
        id, label, family, familyId, text: written, inGamut: isInGamut(color, gamut),
        mapped: exact !== true && !srgb && written !== "",
      };
    });
  });
}

/** Entries that accept text, in registry order (format-only rows are skipped while parsing). */
const PARSE_ENTRIES = ENTRIES.filter((entry) => entry.parse !== undefined);

/** Longest input any notation is tried on. A color is a few dozen characters; the cap bounds
 *  the work a pasted block of text can cause. */
const MAX_INPUT = 1024;

/** First notation (registry order) that accepts the trimmed text. Never throws. */
export function parseColor(text) {
  if (text.length > MAX_INPUT) {
    return { ok: false, error: { kind: "unrecognized", message: `The text is longer than ${MAX_INPUT} characters; no notation is that long.` } };
  }
  const value = text.trim();
  if (value === "") return { ok: false, error: { kind: "empty", message: "Enter a color." } };
  for (const { id, parse } of PARSE_ENTRIES) {
    const color = parse(value);
    if (color !== undefined) return { ok: true, color, notation: id };
  }
  // Messages quote at most 40 characters, so a pasted block does not become the message.
  const quoted = `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;
  return /^(#|[a-z][\w-]*\()/i.test(value)
    ? { ok: false, error: { kind: "invalid", message: `${quoted} looks like a color but its values are malformed or out of range.` } }
    : { ok: false, error: { kind: "unrecognized", message: `No registered notation matches ${quoted}.` } };
}
