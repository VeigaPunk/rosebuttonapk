// Host-side shared protocol helpers: canonical guard serialization, guard record building,
// timed-block fingerprints and pixel sampler helpers. Imported by both the parent driver and the
// isolated worker; the worker never receives parent goldens. Node ESM (node:crypto + node:util).

import { createHash } from "node:crypto";
import { types as nodeUtilTypes } from "node:util";

// Capture isProxy at module load; candidate code must not be able to neuter proxy detection
// by mutating node:util's types object after import.
const utilTypes = Object.freeze({ isProxy: nodeUtilTypes.isProxy });

const nativeCreateHash = createHash;
const probe = nativeCreateHash("sha256");
const nativeUpdate = probe.update;
const nativeDigest = probe.digest;
const nativeReflectApply = Reflect.apply;

export const ROW_KEYS = ["family", "familyId", "id", "inGamut", "label", "mapped", "text"];
export const EXPECTED_ROW_COUNT = 43;
export const PIXEL_MAX_PIXELS = 33_554_432;
export const EXPECTED_NOTATIONS = Object.freeze([
  "ansi-truecolor",
  "cmyk",
  "color-a98-rgb",
  "color-display-p3",
  "color-prophoto-rgb",
  "color-rec2020",
  "color-srgb",
  "color-srgb-linear",
  "color-xyz-d50",
  "color-xyz-d65",
  "compose",
  "glsl-vec3",
  "glsl-vec4",
  "hex-0x",
  "hex3",
  "hex4",
  "hex6",
  "hex8",
  "hsl",
  "hsv",
  "hwb",
  "lab",
  "lch",
  "named",
  "nvim-guifg",
  "nvim-set-hl",
  "okhsl",
  "okhsv",
  "oklab",
  "oklch",
  "rgb",
  "rgb-legacy",
  "swiftui",
  "tmux-colour",
  "tmux-rgb",
  "tuple-8bit",
  "tuple-float",
]);

export function checkNotationCoverage(records) {
  const seen = new Set();
  for (const record of records) {
    if (record && record.kind === "parse" && record.parsed && record.parsed.ok === true && typeof record.parsed.notation === "string") {
      seen.add(record.parsed.notation);
    }
  }
  const expected = new Set(EXPECTED_NOTATIONS);
  const missing = EXPECTED_NOTATIONS.filter((notation) => !seen.has(notation));
  const extra = [...seen].filter((notation) => !expected.has(notation));
  return { ok: missing.length === 0 && extra.length === 0, count: seen.size, missing, extra };
}

export function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  if (utilTypes.isProxy(value)) return false;
  if (Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export function canonicalJSON(value, seen = new Set()) {
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "boolean") return value ? "true" : "false";
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new Error(`non-finite number ${String(value)}`);
    if (Object.is(value, -0)) throw new Error("negative zero is not allowed in guarded output");
    return JSON.stringify(value);
  }
  if (kind === "string") return JSON.stringify(value);
  if (kind === "undefined") throw new Error("undefined is not allowed in guarded output");
  if (kind !== "object") throw new Error(`non-plain value of type ${kind}`);
  if (utilTypes.isProxy(value)) throw new Error("proxy objects are not allowed in guarded output");
  if (seen.has(value)) throw new Error("cyclic value in guarded output");
  if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("symbol keys are not allowed");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error("array subclass is not allowed");
      const names = Object.getOwnPropertyNames(value);
      for (const key of names) {
        if (key === "length") continue;
        if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) throw new Error(`unexpected array property ${key}`);
      }
      if (names.length !== value.length + 1) throw new Error("sparse array is not allowed");
      const parts = [];
      for (let index = 0; index < value.length; index += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, String(index));
        if (!desc || !("value" in desc)) throw new Error("accessor or hole in array");
        parts.push(canonicalJSON(desc.value, seen));
      }
      return `[${parts.join(",")}]`;
    }
    if (!isPlainObject(value)) throw new Error("non-plain object in guarded output");
    const names = Object.getOwnPropertyNames(value).sort();
    const parts = [];
    for (const name of names) {
      const desc = Object.getOwnPropertyDescriptor(value, name);
      if (!desc || !("value" in desc) || !desc.enumerable) throw new Error(`accessor, non-enumerable or missing property ${name}`);
      parts.push(`${JSON.stringify(name)}:${canonicalJSON(desc.value, seen)}`);
    }
    return `{${parts.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

export function sha256Hex(text) {
  const hash = nativeCreateHash("sha256");
  nativeReflectApply(nativeUpdate, hash, [String(text), "utf8"]);
  return nativeReflectApply(nativeDigest, hash, ["hex"]);
}

export function requireColorApi(color, label = "color") {
  if (!color || typeof color !== "object") throw new Error(`${label} must be an object`);
  for (const name of ["parseColor", "formatAll", "fromRgba8"]) {
    if (typeof color[name] !== "function") throw new Error(`${label}.${name} must be a function`);
  }
}

export function rejectAsync(value, where) {
  if (value && (typeof value === "object" || typeof value === "function") && typeof value.then === "function") {
    throw new Error(`${where} returned a Promise; candidate functions must be synchronous`);
  }
  return value;
}

export function canonicalArgs(args) {
  return args.map((value) => {
    if (typeof value === "number") {
      if (Number.isNaN(value)) return "NaN";
      if (value === Infinity) return "Inf";
      if (value === -Infinity) return "-Inf";
      if (Object.is(value, -0)) return "-0";
      return value;
    }
    return String(value);
  });
}

export function cloneColor(color) {
  return {
    space: color.space,
    coordinates: Array.isArray(color.coordinates) ? color.coordinates.slice() : color.coordinates,
    alpha: color.alpha,
  };
}

function validateColorValue(color, where, errors) {
  if (utilTypes.isProxy(color)) { errors.push(`${where}: color must not be a Proxy`); return; }
  if (!isPlainObject(color)) { errors.push(`${where}: color must be a plain object`); return; }
  const keys = Object.keys(color).sort();
  if (keys.join(",") !== "alpha,coordinates,space") { errors.push(`${where}: color keys must be space,coordinates,alpha`); return; }
  if (typeof color.space !== "string") errors.push(`${where}: color.space must be a string`);
  if (utilTypes.isProxy(color.coordinates)) {
    errors.push(`${where}: color.coordinates must not be a Proxy`);
  } else if (!Array.isArray(color.coordinates) || (color.coordinates.length !== 3 && color.coordinates.length !== 4)) {
    errors.push(`${where}: color.coordinates must have 3 or 4 entries`);
  } else {
    for (let i = 0; i < color.coordinates.length; i += 1) {
      const value = color.coordinates[i];
      if (value !== null && !isFiniteNumber(value)) errors.push(`${where}: coordinate ${i} must be finite or null`);
      if (isFiniteNumber(value) && Object.is(value, -0)) errors.push(`${where}: coordinate ${i} is negative zero`);
    }
  }
  if (color.alpha !== null && !isFiniteNumber(color.alpha)) errors.push(`${where}: alpha must be finite or null`);
  if (isFiniteNumber(color.alpha) && Object.is(color.alpha, -0)) errors.push(`${where}: alpha is negative zero`);
}

function validateParseResult(parsed, where, errors) {
  if (utilTypes.isProxy(parsed)) { errors.push(`${where}: parse result must not be a Proxy`); return false; }
  if (!isPlainObject(parsed)) { errors.push(`${where}: parse result must be a plain object`); return false; }
  if (parsed.ok === true) {
    const keys = Object.keys(parsed).sort().join(",");
    if (keys !== "color,notation,ok") { errors.push(`${where}: parse result keys must be ok,color,notation`); return false; }
    if (typeof parsed.notation !== "string") errors.push(`${where}: notation must be a string`);
    validateColorValue(parsed.color, where, errors);
    if (utilTypes.isProxy(parsed.color)) return false;
    if (isPlainObject(parsed.color) && utilTypes.isProxy(parsed.color.coordinates)) return false;
    return true;
  }
  if (parsed.ok === false) {
    const keys = Object.keys(parsed).sort().join(",");
    if (keys !== "error,ok") { errors.push(`${where}: error parse result keys must be ok,error`); return false; }
    if (utilTypes.isProxy(parsed.error)) { errors.push(`${where}: error must not be a Proxy`); return false; }
    if (!isPlainObject(parsed.error)) { errors.push(`${where}: error must be a plain object`); return false; }
    const ekeys = Object.keys(parsed.error).sort().join(",");
    if (ekeys !== "kind,message") { errors.push(`${where}: error keys must be kind,message`); return false; }
    if (!["empty", "invalid", "unrecognized"].includes(parsed.error.kind)) errors.push(`${where}: error.kind is not empty|invalid|unrecognized`);
    if (typeof parsed.error.message !== "string") errors.push(`${where}: error.message must be a string`);
    return false;
  }
  errors.push(`${where}: parse.ok must be true or false`);
  return false;
}

function validateFormatRows(rows, where, errors) {
  if (utilTypes.isProxy(rows)) { errors.push(`${where}: formatAll rows must not be a Proxy`); return; }
  if (!Array.isArray(rows)) { errors.push(`${where}: formatAll must return an array`); return; }
  if (rows.length !== EXPECTED_ROW_COUNT) {
    errors.push(`${where}: formatAll must return ${EXPECTED_ROW_COUNT} rows, got ${rows.length}`);
    return;
  }
  const ids = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (utilTypes.isProxy(row)) { errors.push(`${where}: row ${i} must not be a Proxy`); continue; }
    if (!isPlainObject(row)) { errors.push(`${where}: row ${i} must be a plain object`); continue; }
    const keys = Object.keys(row).sort();
    if (keys.join(",") !== ROW_KEYS.join(",")) { errors.push(`${where}: row ${i} must have exactly 7 fields`); continue; }
    if (typeof row.id !== "string" || typeof row.label !== "string" || typeof row.family !== "string" ||
        typeof row.familyId !== "string" || typeof row.text !== "string") {
      errors.push(`${where}: row ${i} string field has wrong type`);
    }
    if (typeof row.inGamut !== "boolean" || typeof row.mapped !== "boolean") errors.push(`${where}: row ${i} boolean field has wrong type`);
    if (typeof row.id === "string") {
      if (ids.has(row.id)) errors.push(`${where}: duplicate row id ${row.id}`);
      ids.add(row.id);
    }
  }
}

/**
 * Run a full color guard pass over the corpus and return canonical-serializable records.
 * `refs` keeps references to returned rows/parsed results/colors so the worker can mutate them
 * and verify a second pass is still pristine (mutation safety).
 */
export function runColorGuardPass(impl, corpus) {
  const errors = [];
  const records = [];
  const refs = { rows: [], parsed: [], colors: [] };
  for (let index = 0; index < corpus.texts.length; index += 1) {
    const text = corpus.texts[index];
    const where = `parse[${index}]`;
    let parsed;
    try { parsed = rejectAsync(impl.parseColor(text), "parseColor"); } catch (error) {
      errors.push(`${where}: parseColor threw: ${error?.message ?? error}`);
      records.push({ kind: "parse", text, parsed: null, rows: null });
      continue;
    }
    const ok = validateParseResult(parsed, where, errors);
    let rows = null;
    if (ok) {
      const inputColor = cloneColor(parsed.color);
      let before = null;
      try { before = canonicalJSON(inputColor); } catch (error) { errors.push(`${where}: input color is invalid: ${error?.message ?? error}`); }
      try { rows = rejectAsync(impl.formatAll(inputColor), "formatAll"); } catch (error) {
        errors.push(`${where}: formatAll threw: ${error?.message ?? error}`);
        records.push({ kind: "parse", text, parsed, rows: null });
        continue;
      }
      if (before !== null) {
        try {
          if (canonicalJSON(inputColor) !== before) errors.push(`${where}: formatAll mutated its input color`);
        } catch (error) { errors.push(`${where}: input color became invalid: ${error?.message ?? error}`); }
      }
      validateFormatRows(rows, where, errors);
      refs.parsed.push(parsed);
      if (!utilTypes.isProxy(rows) && Array.isArray(rows)) {
        refs.rows.push(rows);
        for (const row of rows) if (!utilTypes.isProxy(row) && row && typeof row === "object") refs.colors.push(row);
      }
    } else if (!utilTypes.isProxy(parsed) && parsed && !utilTypes.isProxy(parsed.error) && parsed.error && typeof parsed.error === "object") {
      refs.parsed.push(parsed);
    }
    records.push({ kind: "parse", text, parsed, rows });
  }
  for (let index = 0; index < corpus.rgba8.length; index += 1) {
    const args = corpus.rgba8[index];
    const where = `rgba8[${index}]`;
    let colorResult;
    try { colorResult = rejectAsync(impl.fromRgba8(...args), "fromRgba8"); } catch (error) {
      errors.push(`${where}: fromRgba8 threw: ${error?.message ?? error}`);
      records.push({ kind: "rgba8", args: canonicalArgs(args), color: null, rows: null });
      continue;
    }
    const wrapped = { ok: true, color: colorResult, notation: "rgba8" };
    validateParseResult(wrapped, where, errors);
    let rows = null;
    const inputColor = cloneColor(colorResult);
    let before = null;
    try { before = canonicalJSON(inputColor); } catch (error) { errors.push(`${where}: color is invalid: ${error?.message ?? error}`); }
    try { rows = rejectAsync(impl.formatAll(inputColor), "formatAll"); } catch (error) {
      errors.push(`${where}: formatAll threw: ${error?.message ?? error}`);
      records.push({ kind: "rgba8", args: canonicalArgs(args), color: colorResult, rows: null });
      continue;
    }
    if (before !== null) {
      try {
        if (canonicalJSON(inputColor) !== before) errors.push(`${where}: formatAll mutated its input color`);
      } catch (error) { errors.push(`${where}: input color became invalid: ${error?.message ?? error}`); }
    }
    validateFormatRows(rows, where, errors);
    refs.parsed.push(wrapped);
    if (!utilTypes.isProxy(rows) && Array.isArray(rows)) {
      refs.rows.push(rows);
      for (const row of rows) if (!utilTypes.isProxy(row) && row && typeof row === "object") refs.colors.push(row);
    }
    records.push({ kind: "rgba8", args: canonicalArgs(args), color: colorResult, rows });
  }
  return { records, errors, refs };
}

export function mutateGuardRefs(refs) {
  for (const row of refs.colors) {
    if ("text" in row) row.text = "TAMPERED";
  }
  for (const rows of refs.rows) {
    if (rows[0] && typeof rows[0] === "object") rows[0].text = "TAMPERED";
    try { rows.push({ id: "extra" }); } catch {}
  }
  for (const parsed of refs.parsed) {
    if (parsed && parsed.ok === true && parsed.color) {
      if (Array.isArray(parsed.color.coordinates)) {
        parsed.color.coordinates[0] = isFiniteNumber(parsed.color.coordinates[0]) ? parsed.color.coordinates[0] + 0.5 : 0.5;
      }
      parsed.notation = "TAMPERED";
    } else if (parsed && parsed.ok === false && parsed.error) {
      parsed.error.message = "TAMPERED";
    }
  }
}

export function digestColorRecords(records) {
  return sha256Hex(canonicalJSON(records));
}

function mixWord(state, word) {
  state.h1 = Math.imul(state.h1 ^ word, 0x01000193) >>> 0;
  state.h2 = (Math.imul(state.h2 ^ word, 0x85ebca6b) + 0xc2b2ae35) >>> 0;
}

function hashText(text) {
  let hash = 0x811c9dc5;
  hash = Math.imul(hash ^ text.length, 0x01000193) >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash;
}

function mixString(state, value) {
  const text = typeof value === "string" ? value : String(value);
  mixWord(state, (0x53540000 ^ hashText(text)) >>> 0);
}

function mixBool(state, value) {
  mixWord(state, value ? 0x424f31 : 0x424f30);
}

function valueKeyPart(value) {
  if (value === null) return "n";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Inf";
    if (value === -Infinity) return "-Inf";
    return String(value);
  }
  return `${typeof value}:${String(value)}`;
}

export function colorValueKey(color) {
  if (!isPlainObject(color) || !Array.isArray(color.coordinates)) return null;
  const coords = color.coordinates;
  const length = coords.length;
  if (length !== 3 && length !== 4) return null;
  let key = `${color.space}`;
  for (let i = 0; i < length; i += 1) key += `|${valueKeyPart(coords[i])}`;
  return `${key}|${valueKeyPart(color.alpha)}`;
}

function cloneParseResult(result) {
  if (!isPlainObject(result)) return result;
  if (result.ok === true && isPlainObject(result.color)) {
    return {
      ok: true,
      color: {
        space: result.color.space,
        coordinates: Array.isArray(result.color.coordinates) ? result.color.coordinates.slice() : result.color.coordinates,
        alpha: result.color.alpha,
      },
      notation: result.notation,
    };
  }
  if (result.ok === false && isPlainObject(result.error)) {
    return { ok: false, error: { kind: result.error.kind, message: result.error.message } };
  }
  return result;
}

function cloneRows(rows) {
  if (!Array.isArray(rows)) return rows;
  const out = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    out[i] = r && typeof r === "object"
      ? { id: r.id, label: r.label, family: r.family, familyId: r.familyId, text: r.text, inGamut: r.inGamut, mapped: r.mapped }
      : r;
  }
  return out;
}

export function createColorMemo(base, limit = 256) {
  requireColorApi(base, "base color");
  const parseCache = new Map();
  const formatCache = new Map();
  function setBounded(map, key, value) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
  }
  return {
    parseColor(text) {
      if (typeof text !== "string") return base.parseColor(text);
      const cached = parseCache.get(text);
      if (cached !== undefined) return cloneParseResult(cached.value);
      const result = base.parseColor(text);
      setBounded(parseCache, text, { value: cloneParseResult(result) });
      return result;
    },
    formatAll(color) {
      const key = colorValueKey(color);
      if (key === null) return base.formatAll(color);
      const cached = formatCache.get(key);
      if (cached !== undefined) return cloneRows(cached.rows);
      const rows = base.formatAll(color);
      setBounded(formatCache, key, { rows: cloneRows(rows) });
      return rows;
    },
    fromRgba8(...args) {
      return base.fromRgba8(...args);
    },
  };
}

// ---------------------------------------------------------------- timed block fingerprints

function fingerprintHex(state) {
  return state.h1.toString(16).padStart(8, "0") + state.h2.toString(16).padStart(8, "0");
}

function coordToken(value) {
  if (value === null) return "n";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Inf";
    if (value === -Infinity) return "-Inf";
    return String(value);
  }
  return `${typeof value}:${String(value)}`;
}

function foldColorParse(state, parsed, rows) {
  if (parsed && parsed.ok === true) {
    mixWord(state, 0x4f4b31);
    mixString(state, parsed.notation);
    mixString(state, parsed.color.space);
    const coords = parsed.color.coordinates;
    for (let i = 0; i < coords.length; i += 1) mixString(state, coordToken(coords[i]));
    mixString(state, coordToken(parsed.color.alpha));
    if (Array.isArray(rows)) {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        mixString(state, row.id);
        mixString(state, row.label);
        mixString(state, row.family);
        mixString(state, row.familyId);
        mixString(state, row.text);
        mixBool(state, row.inGamut);
        mixBool(state, row.mapped);
      }
    }
  } else {
    mixWord(state, 0x4f4b30);
    mixString(state, parsed?.error?.kind ?? "missing");
    mixString(state, parsed?.error?.message ?? "missing");
  }
}

export function runColorBlock(impl, items, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const text = items[i % items.length];
    const parsed = rejectAsync(impl.parseColor(text), "parseColor");
    let rows = null;
    if (parsed && parsed.ok === true) rows = rejectAsync(impl.formatAll(parsed.color), "formatAll");
    foldColorParse(state, parsed, rows);
  }
  return fingerprintHex(state);
}

// ---------------------------------------------------------------- pixel helpers

const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i += 1) table[alphabet.charCodeAt(i)] = i;
  return table;
})();

export function decodeBase64Strict(text) {
  if (typeof text !== "string") throw new Error("encoded pixel buffer must be a base64 string");
  if (text.length === 0) return new Uint8Array(0);
  if (text.length % 4 !== 0) throw new Error("base64 pixel buffer has invalid length");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const byteLength = (text.length / 4) * 3 - padding;
  if (byteLength > PIXEL_MAX_PIXELS * 4) throw new Error("pixel buffer exceeds the size cap");
  const out = new Uint8Array(byteLength);
  let written = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i), c1 = text.charCodeAt(i + 1);
    const c2 = text.charCodeAt(i + 2), c3 = text.charCodeAt(i + 3);
    const last = i + 4 === text.length;
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) throw new Error("base64 pixel buffer has invalid characters");
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new Error("base64 pixel buffer has invalid characters");
    let v2, v3;
    if (c2 === 61) {
      if (!last || c3 !== 61 || padding !== 2) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = 0; v3 = 0;
    } else if (c3 === 61) {
      if (!last || padding !== 1) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2];
      if (v2 < 0) throw new Error("base64 pixel buffer has invalid characters");
      v3 = 0;
    } else {
      if (padding !== 0 && last) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2]; v3 = B64_LOOKUP[c3];
      if (v2 < 0 || v3 < 0) throw new Error("base64 pixel buffer has invalid characters");
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[written++] = (triple >>> 16) & 0xff;
    if (written < byteLength) out[written++] = (triple >>> 8) & 0xff;
    if (written < byteLength) out[written++] = triple & 0xff;
  }
  if (written !== byteLength) throw new Error("base64 pixel buffer decoded to the wrong size");
  return out;
}

export function samplePixel(bytes, width, height, x, y) {
  if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) || Object.is(x, -0) || Object.is(y, -0)) {
    return { ok: false, error: { kind: "invalid_coordinate", message: "Pixel coordinates must be whole numbers." } };
  }
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return { ok: false, error: { kind: "out_of_bounds", message: `Pixel (${x}, ${y}) is outside the ${width}×${height} image.` } };
  }
  const offset = (y * width + x) * 4;
  return { ok: true, x, y, rgba: [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]] };
}

export function createBaselinePixelSampler(fixture) {
  return {
    sample(x, y) {
      const bytes = decodeBase64Strict(fixture.encodedRgba);
      if (bytes.length !== fixture.width * fixture.height * 4) throw new Error("pixel buffer length does not match dimensions");
      return samplePixel(bytes, fixture.width, fixture.height, x, y);
    },
  };
}

export function createCachedPixelSampler(fixture) {
  let cached = null;
  return {
    sample(x, y) {
      if (cached === null) {
        cached = decodeBase64Strict(fixture.encodedRgba);
        if (cached.length !== fixture.width * fixture.height * 4) throw new Error("pixel buffer length does not match dimensions");
      }
      return samplePixel(cached, fixture.width, fixture.height, x, y);
    },
  };
}

/**
 * Lazy base64-quantum pixel sampler. Validates the fixture length once, then decodes only the
 * 4-character base64 quanta covering each requested pixel and caches the four RGBA bytes per
 * coordinate (returning a fresh array so caller mutation cannot poison the cache). Raw rgba
 * fixtures take a direct-index fast path. Coordinate/bounds errors match samplePixel exactly.
 */
export function createSlicePixelSampler(fixture) {
  if (!fixture || typeof fixture !== "object") throw new Error("pixel fixture must be an object");
  const width = fixture.width;
  const height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("pixel buffer length does not match dimensions");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new Error("pixel buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = typeof fixture.encodedRgba === "string";
  const hasRaw = fixture.rgba !== undefined && fixture.rgba !== null;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) {
      throw new Error("pixel buffer length does not match dimensions");
    }
  } else if (hasRaw) {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new Error("pixel buffer length does not match dimensions");
  } else {
    throw new Error("encoded pixel buffer must be a base64 string");
  }
  const padding = byteLength % 3 === 1 ? 2 : byteLength % 3 === 2 ? 1 : 0;
  const lastQuadBase = text === null ? -1 : text.length - 4;
  function decodeQuad(base) {
    const c0 = text.charCodeAt(base), c1 = text.charCodeAt(base + 1);
    const c2 = text.charCodeAt(base + 2), c3 = text.charCodeAt(base + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      throw new Error("base64 pixel buffer has invalid characters");
    }
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new Error("base64 pixel buffer has invalid characters");
    let v2, v3;
    if (c2 === 61) {
      if (base !== lastQuadBase || padding !== 2 || c3 !== 61) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = 0; v3 = 0;
    } else if (c3 === 61) {
      if (base !== lastQuadBase || padding !== 1) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2];
      if (v2 < 0) throw new Error("base64 pixel buffer has invalid characters");
      v3 = 0;
    } else {
      if (base === lastQuadBase && padding !== 0) throw new Error("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2]; v3 = B64_LOOKUP[c3];
      if (v2 < 0 || v3 < 0) throw new Error("base64 pixel buffer has invalid characters");
    }
    return (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
  }
  const cache = new Map();
  return {
    sample(x, y) {
      if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) || Object.is(x, -0) || Object.is(y, -0)) {
        return { ok: false, error: { kind: "invalid_coordinate", message: "Pixel coordinates must be whole numbers." } };
      }
      if (x < 0 || y < 0 || x >= width || y >= height) {
        return { ok: false, error: { kind: "out_of_bounds", message: `Pixel (${x}, ${y}) is outside the ${width}×${height} image.` } };
      }
      const key = y * width + x;
      let rgba = cache.get(key);
      if (rgba === undefined) {
        const offset = key * 4;
        if (raw !== null) {
          rgba = [raw[offset], raw[offset + 1], raw[offset + 2], raw[offset + 3]];
        } else {
          const quantum = Math.floor(offset / 3);
          const base = quantum * 4;
          const t0 = decodeQuad(base);
          const rem = offset - quantum * 3;
          if (rem === 0) {
            const t1 = decodeQuad(base + 4);
            rgba = [(t0 >>> 16) & 255, (t0 >>> 8) & 255, t0 & 255, (t1 >>> 16) & 255];
          } else if (rem === 1) {
            const t1 = decodeQuad(base + 4);
            rgba = [(t0 >>> 8) & 255, t0 & 255, (t1 >>> 16) & 255, (t1 >>> 8) & 255];
          } else {
            const t1 = decodeQuad(base + 4);
            rgba = [t0 & 255, (t1 >>> 16) & 255, (t1 >>> 8) & 255, t1 & 255];
          }
        }
        cache.set(key, rgba);
      }
      return { ok: true, x, y, rgba: rgba.slice() };
    },
  };
}

/**
 * Direct-sextet pixel sampler. Validates the fixture length once, decodes only the two base64
 * quanta covering each requested pixel through the shared 128-entry sextet table, and caches
 * packed RGBA words in a fixed 1024-slot direct-mapped table (no Map, no per-entry array, no
 * full-buffer decode). Every sample returns a fresh result object with a fresh rgba array;
 * coordinate/bounds errors and base64 validation errors match createSlicePixelSampler exactly.
 */
export function createSextetPixelSampler(fixture) {
  if (!fixture || typeof fixture !== "object") throw new Error("pixel fixture must be an object");
  const width = fixture.width;
  const height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("pixel buffer length does not match dimensions");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new Error("pixel buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = typeof fixture.encodedRgba === "string";
  const hasRaw = fixture.rgba !== undefined && fixture.rgba !== null;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) {
      throw new Error("pixel buffer length does not match dimensions");
    }
  } else if (hasRaw) {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new Error("pixel buffer length does not match dimensions");
  } else {
    throw new Error("encoded pixel buffer must be a base64 string");
  }
  const padding = byteLength % 3 === 1 ? 2 : byteLength % 3 === 2 ? 1 : 0;
  const lastQuadBase = text === null ? -1 : text.length - 4;
  function decodeQuad(base) {
    const c0 = text.charCodeAt(base), c1 = text.charCodeAt(base + 1);
    const c2 = text.charCodeAt(base + 2), c3 = text.charCodeAt(base + 3);
    if ((c0 | c1 | c2 | c3) > 127) throw new Error("base64 pixel buffer has invalid characters");
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new Error("base64 pixel buffer has invalid characters");
    if (base === lastQuadBase) {
      if (c2 === 61) {
        if (padding !== 2 || c3 !== 61) throw new Error("base64 pixel buffer has misplaced padding");
        return (v0 << 18) | (v1 << 12);
      }
      if (c3 === 61) {
        if (padding !== 1) throw new Error("base64 pixel buffer has misplaced padding");
        const v2 = B64_LOOKUP[c2];
        if (v2 < 0) throw new Error("base64 pixel buffer has invalid characters");
        return (v0 << 18) | (v1 << 12) | (v2 << 6);
      }
      if (padding !== 0) throw new Error("base64 pixel buffer has misplaced padding");
      const v2 = B64_LOOKUP[c2], v3 = B64_LOOKUP[c3];
      if ((v2 | v3) < 0) throw new Error("base64 pixel buffer has invalid characters");
      return (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    }
    if (c2 === 61 || c3 === 61) throw new Error("base64 pixel buffer has misplaced padding");
    const v2 = B64_LOOKUP[c2], v3 = B64_LOOKUP[c3];
    if ((v2 | v3) < 0) throw new Error("base64 pixel buffer has invalid characters");
    return (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
  }
  const HASH_MASK = 1023;
  const keys = new Int32Array(1024).fill(-1);
  const vals = new Uint32Array(1024);
  return {
    sample(x, y) {
      if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) || Object.is(x, -0) || Object.is(y, -0)) {
        return { ok: false, error: { kind: "invalid_coordinate", message: "Pixel coordinates must be whole numbers." } };
      }
      if (
        (x & 0x1ffffff) === x && x < width && (x !== 0 || 1 / x > 0) &&
        (y & 0x1ffffff) === y && y < height && (y !== 0 || 1 / y > 0)
      ) {
        const key = y * width + x;
        const slot = ((x * 31) ^ (y * 17)) & HASH_MASK;
        if (keys[slot] === key) {
          const packed = vals[slot];
          return { ok: true, x, y, rgba: [(packed >>> 24) & 255, (packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255] };
        }
        const offset = key * 4;
        let r, g, b, a;
        if (raw !== null) {
          r = raw[offset]; g = raw[offset + 1]; b = raw[offset + 2]; a = raw[offset + 3];
        } else {
          const quantum = Math.floor(offset / 3);
          const base = quantum * 4;
          const t0 = decodeQuad(base);
          const t1 = decodeQuad(base + 4);
          const rem = offset - quantum * 3;
          if (rem === 0) {
            r = (t0 >>> 16) & 255; g = (t0 >>> 8) & 255; b = t0 & 255; a = (t1 >>> 16) & 255;
          } else if (rem === 1) {
            r = (t0 >>> 8) & 255; g = t0 & 255; b = (t1 >>> 16) & 255; a = (t1 >>> 8) & 255;
          } else {
            r = t0 & 255; g = (t1 >>> 16) & 255; b = (t1 >>> 8) & 255; a = t1 & 255;
          }
        }
        keys[slot] = key;
        vals[slot] = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
        return { ok: true, x, y, rgba: [r, g, b, a] };
      }
      return { ok: false, error: { kind: "out_of_bounds", message: `Pixel (${x}, ${y}) is outside the ${width}×${height} image.` } };
    },
  };
}

// ---------------------------------------------------------------- cover + palette helpers

export const COVER_GRID = 8;
export const PALETTE_K = 8;

function decodeRgbaSource(fixture) {
  let bytes;
  if (typeof fixture.encodedRgba === "string") {
    bytes = decodeBase64Strict(fixture.encodedRgba);
  } else {
    const raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length < 0) throw new Error("cover buffer must be encodedRgba or rgba");
    bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = raw[i];
  }
  if (bytes.length !== fixture.width * fixture.height * 4) {
    throw new Error("cover buffer length does not match width × height × 4");
  }
  return bytes;
}

export function computeCoverGridBytes(bytes, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < COVER_GRID || height < COVER_GRID) {
    throw new Error(`cover dimensions must be at least ${COVER_GRID}×${COVER_GRID}`);
  }
  const cells = [];
  for (let row = 0; row < COVER_GRID; row += 1) {
    const y0 = Math.floor((row * height) / COVER_GRID);
    const y1 = Math.floor(((row + 1) * height) / COVER_GRID);
    for (let col = 0; col < COVER_GRID; col += 1) {
      const x0 = Math.floor((col * width) / COVER_GRID);
      const x1 = Math.floor(((col + 1) * width) / COVER_GRID);
      let sr = 0, sg = 0, sb = 0, sa = 0, count = 0;
      for (let y = y0; y < y1; y += 1) {
        let offset = (y * width + x0) * 4;
        for (let x = x0; x < x1; x += 1) {
          sr += bytes[offset]; sg += bytes[offset + 1]; sb += bytes[offset + 2]; sa += bytes[offset + 3];
          offset += 4; count += 1;
        }
      }
      if (count === 0) throw new Error("cover grid cell has no pixels");
      cells.push({
        row, col,
        rgba: [Math.floor(sr / count), Math.floor(sg / count), Math.floor(sb / count), Math.floor(sa / count)],
      });
    }
  }
  return cells;
}

export function computePaletteBytes(bytes, width, height) {
  const total = width * height;
  const counts = new Map();
  for (let i = 0; i < total; i += 1) {
    const offset = i * 4;
    const key = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
    const current = counts.get(key);
    counts.set(key, current === undefined ? 1 : current + 1);
  }
  const entries = [];
  for (const [key, count] of counts) entries.push({ key, count });
  entries.sort((left, right) => right.count - left.count || left.key - right.key);
  return entries.slice(0, PALETTE_K).map(({ key, count }) => ({
    rgba: [(key >>> 24) & 255, (key >>> 16) & 255, (key >>> 8) & 255, key & 255],
    count,
  }));
}

function cloneCoverGrid(grid) {
  const out = new Array(grid.length);
  for (let i = 0; i < grid.length; i += 1) {
    const cell = grid[i];
    out[i] = { row: cell.row, col: cell.col, rgba: cell.rgba.slice() };
  }
  return out;
}

function clonePalette(entries) {
  const out = new Array(entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    out[i] = { rgba: entry.rgba.slice(), count: entry.count };
  }
  return out;
}

export function validateCoverGrid(grid, where, errors) {
  if (utilTypes.isProxy(grid)) { errors.push(`${where}: cover grid must not be a Proxy`); return false; }
  if (!Array.isArray(grid)) { errors.push(`${where}: cover grid must be an array`); return false; }
  if (grid.length !== COVER_GRID * COVER_GRID) {
    errors.push(`${where}: cover grid must have ${COVER_GRID * COVER_GRID} cells`);
    return false;
  }
  let ok = true;
  for (let i = 0; i < grid.length; i += 1) {
    const cell = grid[i];
    const row = Math.floor(i / COVER_GRID), col = i % COVER_GRID;
    if (utilTypes.isProxy(cell)) { errors.push(`${where}: cell ${i} must not be a Proxy`); ok = false; continue; }
    if (!isPlainObject(cell)) { errors.push(`${where}: cell ${i} must be a plain object`); ok = false; continue; }
    const keys = Object.keys(cell).sort().join(",");
    if (keys !== "col,rgba,row") { errors.push(`${where}: cell ${i} keys must be row,col,rgba`); ok = false; continue; }
    if (cell.row !== row || cell.col !== col) { errors.push(`${where}: cell ${i} has wrong row/col`); ok = false; }
    const rgba = cell.rgba;
    if (utilTypes.isProxy(rgba)) {
      errors.push(`${where}: cell ${i} rgba must not be a Proxy`); ok = false;
    } else if (!Array.isArray(rgba) || rgba.length !== 4 || rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      errors.push(`${where}: cell ${i} rgba must be 4 bytes`); ok = false;
    }
  }
  return ok;
}

export function validatePalette(entries, where, errors, maxPixels) {
  if (utilTypes.isProxy(entries)) { errors.push(`${where}: palette must not be a Proxy`); return false; }
  if (!Array.isArray(entries)) { errors.push(`${where}: palette must be an array`); return false; }
  if (entries.length < 1 || entries.length > PALETTE_K) {
    errors.push(`${where}: palette must have 1..${PALETTE_K} entries`);
    return false;
  }
  let ok = true;
  let previousCount = null, previousKey = null;
  let total = 0;
  const seen = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (utilTypes.isProxy(entry)) { errors.push(`${where}: palette[${i}] must not be a Proxy`); ok = false; continue; }
    if (!isPlainObject(entry)) { errors.push(`${where}: palette[${i}] must be a plain object`); ok = false; continue; }
    const keys = Object.keys(entry).sort().join(",");
    if (keys !== "count,rgba") { errors.push(`${where}: palette[${i}] keys must be count,rgba`); ok = false; continue; }
    const rgba = entry.rgba;
    if (utilTypes.isProxy(rgba)) {
      errors.push(`${where}: palette[${i}].rgba must not be a Proxy`); ok = false; continue;
    }
    if (!Array.isArray(rgba) || rgba.length !== 4 || rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      errors.push(`${where}: palette[${i}].rgba must be 4 bytes`); ok = false; continue;
    }
    if (!Number.isInteger(entry.count) || entry.count <= 0) {
      errors.push(`${where}: palette[${i}].count must be a positive integer`); ok = false; continue;
    }
    const key = ((rgba[0] << 24) | (rgba[1] << 16) | (rgba[2] << 8) | rgba[3]) >>> 0;
    if (seen.has(key)) { errors.push(`${where}: palette[${i}] duplicates rgba bytes`); ok = false; }
    seen.add(key);
    if (previousCount !== null) {
      if (entry.count > previousCount || (entry.count === previousCount && key <= previousKey)) {
        errors.push(`${where}: palette[${i}] is not ordered by count descending then rgba ascending`);
        ok = false;
      }
    }
    previousCount = entry.count;
    previousKey = key;
    total += entry.count;
  }
  if (maxPixels !== undefined && total > maxPixels) {
    errors.push(`${where}: palette counts exceed total pixels`); ok = false;
  }
  return ok;
}

export function createBaselineCoverGridSampler(fixture) {
  return {
    grid() {
      const bytes = decodeRgbaSource(fixture);
      return computeCoverGridBytes(bytes, fixture.width, fixture.height);
    },
  };
}

export function createCoverGridSampler(fixture) {
  const width = fixture.width, height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < COVER_GRID || height < COVER_GRID) {
    throw new Error(`cover dimensions must be at least ${COVER_GRID}×${COVER_GRID}`);
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new Error("cover buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = typeof fixture.encodedRgba === "string";
  const text = hasEncoded ? fixture.encodedRgba : null;
  const raw = hasEncoded ? null : fixture.rgba;
  if (hasEncoded) {
    if (text.length !== Math.ceil(byteLength / 3) * 4) throw new Error("cover buffer length does not match dimensions");
  } else {
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new Error("cover buffer length does not match dimensions");
  }
  let cached = null;
  return {
    grid() {
      if (cached === null) {
        let bytes;
        if (hasEncoded) {
          bytes = decodeBase64Strict(text);
        } else {
          bytes = new Uint8Array(byteLength);
          for (let i = 0; i < byteLength; i += 1) bytes[i] = raw[i];
        }
        if (bytes.length !== byteLength) throw new Error("cover buffer length does not match dimensions");
        cached = computeCoverGridBytes(bytes, width, height);
      }
      return cloneCoverGrid(cached);
    },
  };
}

export function createBaselinePaletteSampler(fixture) {
  return {
    palette() {
      const bytes = decodeRgbaSource(fixture);
      return computePaletteBytes(bytes, fixture.width, fixture.height);
    },
  };
}

export function createPaletteSampler(fixture) {
  const width = fixture.width, height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("cover dimensions must be positive integers");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new Error("cover buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = typeof fixture.encodedRgba === "string";
  const text = hasEncoded ? fixture.encodedRgba : null;
  const raw = hasEncoded ? null : fixture.rgba;
  if (hasEncoded) {
    if (text.length !== Math.ceil(byteLength / 3) * 4) throw new Error("cover buffer length does not match dimensions");
  } else {
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new Error("cover buffer length does not match dimensions");
  }
  let cached = null;
  return {
    palette() {
      if (cached === null) {
        let bytes;
        if (hasEncoded) {
          bytes = decodeBase64Strict(text);
        } else {
          bytes = new Uint8Array(byteLength);
          for (let i = 0; i < byteLength; i += 1) bytes[i] = raw[i];
        }
        if (bytes.length !== byteLength) throw new Error("cover buffer length does not match dimensions");
        cached = computePaletteBytes(bytes, width, height);
      }
      return clonePalette(cached);
    },
  };
}

export function runCoverBlock(sampler, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const grid = sampler.grid();
    if (!Array.isArray(grid)) { fpMix(state, 0x4552); continue; }
    fpMix(state, 0x4347);
    fpFoldField(state, grid.length);
    for (let j = 0; j < grid.length; j += 1) {
      const cell = grid[j];
      if (!cell || typeof cell !== "object") { fpMix(state, 0x4e55); continue; }
      fpFoldField(state, cell.row);
      fpFoldField(state, cell.col);
      const rgba = cell.rgba;
      if (Array.isArray(rgba)) {
        fpMix(state, 0x5241);
        fpFoldField(state, rgba[0]);
        fpFoldField(state, rgba[1]);
        fpFoldField(state, rgba[2]);
        fpFoldField(state, rgba[3]);
      } else {
        fpMix(state, 0x524f);
      }
    }
  }
  return fingerprintHex(state);
}

export function runPaletteBlock(sampler, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const entries = sampler.palette();
    if (!Array.isArray(entries)) { fpMix(state, 0x4552); continue; }
    fpMix(state, 0x5041);
    fpFoldField(state, entries.length);
    for (let j = 0; j < entries.length; j += 1) {
      const entry = entries[j];
      if (!entry || typeof entry !== "object") { fpMix(state, 0x4e55); continue; }
      fpFoldField(state, entry.count);
      const rgba = entry.rgba;
      if (Array.isArray(rgba)) {
        fpMix(state, 0x5241);
        fpFoldField(state, rgba[0]);
        fpFoldField(state, rgba[1]);
        fpFoldField(state, rgba[2]);
        fpFoldField(state, rgba[3]);
      } else {
        fpMix(state, 0x524f);
      }
    }
  }
  return fingerprintHex(state);
}

const FP_BUFFER = new ArrayBuffer(8);
const FP_FLOAT64 = new Float64Array(FP_BUFFER);
const FP_UINT32 = new Uint32Array(FP_BUFFER);

function fpMix(state, word) {
  state.h1 = Math.imul(state.h1 ^ word, 0x01000193) >>> 0;
  state.h2 = (state.h2 ^ (word + 0x9e3779b9 + (state.h2 << 6) + (state.h2 >>> 2))) >>> 0;
}

function fpFoldString(state, value) {
  fpMix(state, value.length);
  for (let i = 0; i < value.length; i += 1) fpMix(state, value.charCodeAt(i));
}

function fpFoldField(state, value) {
  const kind = typeof value;
  if (kind === "number") {
    if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 && !Object.is(value, -0)) {
      fpMix(state, 0x4e49);
      fpMix(state, value | 0);
    } else {
      fpMix(state, 0x4e46);
      FP_FLOAT64[0] = value;
      fpMix(state, FP_UINT32[0]);
      fpMix(state, FP_UINT32[1]);
    }
    return;
  }
  if (kind === "string") { fpMix(state, 0x5354); fpFoldString(state, value); return; }
  if (kind === "boolean") { fpMix(state, 0x424f); fpMix(state, value ? 1 : 0); return; }
  if (value === null) { fpMix(state, 0x4e55); return; }
  if (value === undefined) { fpMix(state, 0x554e); return; }
  fpMix(state, 0x4f54);
  fpFoldString(state, String(value));
}

function foldPixelSlow(state, result) {
  if (result.ok === true) {
    fpMix(state, 0x5032);
    fpFoldField(state, result.x);
    fpFoldField(state, result.y);
    const rgba = result.rgba;
    if (rgba !== null && typeof rgba === "object") {
      fpMix(state, 0x5241);
      fpFoldField(state, rgba[0]);
      fpFoldField(state, rgba[1]);
      fpFoldField(state, rgba[2]);
      fpFoldField(state, rgba[3]);
    } else {
      fpMix(state, 0x524f);
    }
  } else {
    fpMix(state, 0x5030);
    const error = result.error;
    if (error !== null && typeof error === "object") {
      fpFoldField(state, error.kind);
      fpFoldField(state, error.message);
    } else {
      fpMix(state, 0x4552);
    }
  }
}

export function runPixelBlock(sampler, points, operations) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const count = points.length;
  for (let i = 0; i < operations; i += 1) {
    const point = points[i % count];
    const result = sampler.sample(point.x, point.y);
    if (result.ok === true) {
      const x = result.x;
      const y = result.y;
      const rgba = result.rgba;
      if (
        rgba !== null && typeof rgba === "object" &&
        (x & 0x1ffffff) === x && !(x === 0 && 1 / x < 0) &&
        (y & 0x1ffffff) === y && !(y === 0 && 1 / y < 0)
      ) {
        const r = rgba[0], g = rgba[1], b = rgba[2], a = rgba[3];
        if ((r & 255) === r && (g & 255) === g && (b & 255) === b && (a & 255) === a) {
          const packed = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
          h1 = Math.imul(h1 ^ 0x5031, 0x01000193) >>> 0;
          h2 = (h2 ^ (0x5031 + 0x9e3779b9 + (h2 << 6) + (h2 >>> 2))) >>> 0;
          const xw = x >>> 0;
          h1 = Math.imul(h1 ^ xw, 0x01000193) >>> 0;
          h2 = (h2 ^ (xw + 0x9e3779b9 + (h2 << 6) + (h2 >>> 2))) >>> 0;
          const yw = y >>> 0;
          h1 = Math.imul(h1 ^ yw, 0x01000193) >>> 0;
          h2 = (h2 ^ (yw + 0x9e3779b9 + (h2 << 6) + (h2 >>> 2))) >>> 0;
          h1 = Math.imul(h1 ^ packed, 0x01000193) >>> 0;
          h2 = (h2 ^ (packed + 0x9e3779b9 + (h2 << 6) + (h2 >>> 2))) >>> 0;
          continue;
        }
      }
    }
    const state = { h1, h2 };
    foldPixelSlow(state, result);
    h1 = state.h1;
    h2 = state.h2;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
