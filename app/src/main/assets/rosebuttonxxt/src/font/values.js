// Shared primitives for the font core: coercion, deterministic numbers, CSS family
// serialization and descriptor extraction. Pure: no DOM, and nothing here throws for the
// JSON shapes a caller can hand to formatFontAll.

/** Longest computed value the core looks at. A computed font value is a few hundred
 *  characters; the cap bounds the work a hostile run can cause. */
export const TEXT_LIMIT = 2048;

/** Longest `src` descriptor the core looks at. A data: URL is the only reason for more. */
export const SRC_LIMIT = 4096;

/** Most family entries read from a stack; more cannot be a real cascade. */
export const MAX_FAMILIES = 32;

/** Most @font-face records considered. */
export const MAX_FACES = 32;

/** CSS generic family keywords (CSS Fonts 4 §2.1). Kept unquoted when serialized. */
export const GENERIC_FAMILIES = Object.freeze(new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy",
  "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
  "math", "emoji", "fangsong",
]));

/** Names that are not family names when written unquoted. */
const RESERVED_FAMILIES = new Set([
  "inherit", "initial", "unset", "revert", "revert-layer", "default",
]);

export function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string, capped and made well-formed (lone surrogates become U+FFFD); every other type
 *  becomes "". JSON can carry an unpaired surrogate escape, but no browser or panel should
 *  have to display one. */
export function text(value, limit = TEXT_LIMIT) {
  if (typeof value !== "string") return "";
  const sliced = value.slice(0, limit);
  return typeof sliced.toWellFormed === "function" ? sliced.toWellFormed() : sliced;
}

/** A finite number, or null. */
export function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A finite number above 0, or null. */
export function positiveNumber(value) {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
}

/** Fixed-point text with trailing zeros removed; "" for a non-finite value. */
export function formatNumber(value, digits = 4) {
  const number = finiteNumber(value);
  if (number === null) return "";
  const rounded = number.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return rounded === "-0" ? "0" : rounded;
}

/** A length in px, e.g. "16px"; "" for a non-finite value. */
export function formatPx(value) {
  const number = formatNumber(value);
  return number === "" ? "" : `${number}px`;
}

/** A computed value kept as one line: C0/C1 controls become spaces, length capped. */
export function cleanValue(value, limit = TEXT_LIMIT) {
  return text(value, limit).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

/** User words: controls collapse to single spaces and the ends are trimmed. */
export function oneLine(value, limit = 512) {
  return text(value, limit)
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isNameStart(char) {
  if (char === "_") return true;
  const code = char.codePointAt(0);
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code >= 0x80;
}

function isNamePart(char) {
  if (isNameStart(char) || char === "-") return true;
  const code = char.codePointAt(0);
  return code >= 0x30 && code <= 0x39;
}

/** True for a single CSS identifier (no escapes; the decoded name is written as-is). */
function isIdentifier(part) {
  if (part === "") return false;
  let at = 0;
  if (part[0] === "-") {
    at = 1;
    if (part.length === 1) return false;
  }
  if (!isNameStart(part[at])) return false;
  for (const char of part.slice(at + 1)) {
    if (!isNamePart(char)) return false;
  }
  return true;
}

/** A CSS string literal with the mandatory escapes (CSS Syntax §4.3.5). */
export function cssString(value) {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0);
    if (char === '"' || char === "\\") {
      out += `\\${char}`;
    } else if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) {
      out += "\\fffd ";
    } else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      out += `\\${code.toString(16)} `;
    } else {
      out += char;
    }
  }
  return `${out}"`;
}

/** One family name as CSS: generic keywords bare, plain identifiers as written, the rest
 *  quoted and escaped. */
export function cssFamily(name) {
  // Internal spaces and escapes are part of the name; only the ends are trimmed.
  const value = text(name).trim();
  if (value === "") return "";
  const lower = value.toLowerCase();
  if (GENERIC_FAMILIES.has(lower)) return lower;
  if (RESERVED_FAMILIES.has(lower)) return cssString(value);
  if (isIdentifier(value)) return value;
  return cssString(value);
}

/** A family stack as CSS, comma separated. */
export function cssFamilyStack(families) {
  return families.map(cssFamily).filter((name) => name !== "").join(", ");
}

/** Decode CSS escapes in one name or string body. */
function decodeEscapes(value) {
  let out = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = value[index + 1];
    if (next === undefined) break;
    if (next === "\n") {
      index += 1;
      continue;
    }
    const hex = /^[0-9a-f]{1,6}/i.exec(value.slice(index + 1));
    if (hex) {
      let code = Number.parseInt(hex[0], 16);
      index += hex[0].length;
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) code = 0xfffd;
      out += String.fromCodePoint(code);
      const after = value[index + 1];
      if (after === " " || after === "\t" || after === "\n" || after === "\r" || after === "\f") index += 1;
      continue;
    }
    out += next;
    index += 1;
  }
  return out;
}

/** One stack entry: trim, drop matching quotes, decode escapes. */
function familyName(entry) {
  const value = entry.trim();
  const first = value[0];
  if ((first === '"' || first === "'") && value.length >= 2) {
    let body = value.slice(1);
    if (body.endsWith(first)) body = body.slice(0, -1);
    return decodeEscapes(body);
  }
  return decodeEscapes(value).trim();
}

/** Split a computed `font-family` into decoded family names, comma by comma, honoring
 *  quotes. At most MAX_FAMILIES entries; reads at most 2048 characters. */
export function splitFamilies(value) {
  const source = text(value);
  const families = [];
  let start = 0;
  let quote = "";
  for (let index = 0; index < source.length && families.length < MAX_FAMILIES; index += 1) {
    const char = source[index];
    if (quote !== "") {
      if (char === "\\") index += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ",") {
      const name = familyName(source.slice(start, index));
      if (name !== "") families.push(name);
      start = index + 1;
    }
  }
  if (families.length < MAX_FAMILIES) {
    const name = familyName(source.slice(start));
    if (name !== "") families.push(name);
  }
  return families;
}

/** Escape a value for an HTML double-quoted attribute. */
export function htmlAttr(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A JS string literal. */
export function jsString(value) {
  return JSON.stringify(value);
}

/** `prop: value;`, or "" when the value is empty. */
export function declaration(property, value) {
  return value === "" ? "" : `${property}: ${value};`;
}

/** Arguments of `name(...)` in a `src` descriptor, in order, deduplicated. Handles quoted
 *  and unquoted forms and caps the work. */
function descriptorArguments(source, name) {
  const value = text(source, SRC_LIMIT);
  const lower = value.toLowerCase();
  const needle = `${name}(`;
  const found = [];
  let at = 0;
  while (found.length < 64) {
    const open = lower.indexOf(needle, at);
    if (open < 0) break;
    let index = open + needle.length;
    while (index < value.length && /\s/.test(value[index])) index += 1;
    let argument = "";
    let quote = "";
    if (value[index] === '"' || value[index] === "'") {
      quote = value[index];
      index += 1;
      let body = "";
      while (index < value.length) {
        const char = value[index];
        if (char === "\\") {
          if (index + 1 < value.length) {
            body += char + value[index + 1];
            index += 2;
            continue;
          }
          body += char;
          index += 1;
          continue;
        }
        if (char === quote) {
          index += 1;
          break;
        }
        body += char;
        index += 1;
      }
      argument = decodeEscapes(body);
    } else {
      let body = "";
      while (index < value.length && value[index] !== ")") {
        body += value[index];
        index += 1;
      }
      argument = decodeEscapes(body.trim());
    }
    while (index < value.length && /\s/.test(value[index])) index += 1;
    if (value[index] === ")" && argument !== "") found.push(argument);
    at = open + needle.length;
  }
  return [...new Set(found)];
}

/** The url() values of a src descriptor, decoded. */
export function urlsFromSrc(source) {
  return descriptorArguments(source, "url");
}

/** The local() names of a src descriptor, decoded. */
export function localsFromSrc(source) {
  return descriptorArguments(source, "local");
}
