// Bounded, guarded self-improvement engine for Rosebutton.
//
// Pure ESM, browser + Node compatible: no Node built-ins, no dynamic eval, no network, no DOM
// dependency. The engine evaluates frozen, prepackaged parser strategy variants against golden
// guards computed from the injected baseline color core, measures candidates with interleaved
// AB/BA timing, and keeps a candidate only when every guard passes and the improvement clears a
// noise margin. Guard, tamper, non-finite and negative-zero cases fail closed.

export const ENGINE_VERSION = "rosebutton.selfimprove.v1";
const SCHEMA = ENGINE_VERSION;
const MAX_ROUNDS = 4;
const MAX_EXTENDED_ROUNDS = 6;
const BASE_STRATEGY_COUNT = 4;
const COVER_GRID = 8;
const PALETTE_K = 8;
const MAX_HISTORY = 64;
const MAX_ITERATIONS = 256;
const DEFAULT_ITERATIONS = 16;
const NOISE_MARGIN = 0.05;
const CACHE_LIMIT = 256;
const EXPECTED_ROW_COUNT = 43;
const ROW_KEYS = ["family", "familyId", "id", "inGamut", "label", "mapped", "text"];
const PIXEL_MAX_PIXELS = 33_554_432;

const STRATEGIES = Object.freeze([
  Object.freeze({
    id: "color-memo-v1",
    target: "color",
    label: "Memoized color parse/format",
    description:
      "Value-keyed, single-call-safe cache over parseColor and formatAll that clones returned colors and 43 notation rows before handing them to callers.",
  }),
  Object.freeze({
    id: "pixel-cache-v1",
    target: "pixel",
    label: "Cached RGBA pixel sampling",
    description:
      "Decodes the image RGBA buffer once and samples bounds-checked whole-pixel coordinates, instead of re-decoding the encoded buffer for every sample.",
  }),
  Object.freeze({
    id: "pixel-slice-v1",
    target: "pixel",
    label: "Lazy base64 pixel slice",
    description:
      "Validates the buffer length once and decodes only the base64 quanta covering each requested pixel, caching the four RGBA bytes per coordinate.",
  }),
  Object.freeze({
    id: "pixel-sextet-v1",
    target: "pixel",
    label: "Direct-sextet pixel cache",
    description:
      "Validates the buffer length once, decodes only the two base64 quanta covering each requested pixel through a 128-entry sextet table, and caches packed RGBA words in a fixed 1024-slot direct-mapped table without a Map, per-entry array allocations or a full-buffer decode.",
  }),
  Object.freeze({
    id: "cover-grid-v1",
    target: "cover",
    label: "Memoized 8×8 cover grid",
    description:
      "Decodes the RGBA cover fixture once, computes the deterministic 8×8 integer cell-mean grid, caches its canonical JSON digest and returns fresh cell rows so caller mutation cannot poison the cache.",
  }),
  Object.freeze({
    id: "palette-extract-v1",
    target: "palette",
    label: "Memoized exact-byte top-8 palette",
    description:
      "Decodes the RGBA cover fixture once and extracts the deterministic exact-byte top-8 palette (count descending, packed RGBA ascending tie-break), returning fresh entries so caller mutation cannot poison the cache.",
  }),
]);

const DEFAULT_VALID_TEXTS = Object.freeze([
  "#000000",
  "#f0a",
  "#f0af",
  "#ff00aa",
  "#ff00aa88",
  "rgb(255 0 170)",
  "rgb(255, 0, 170, 0.5)",
  "tomato",
  "rebeccapurple",
  "hsl(330 100% 50%)",
  "hwb(330 0% 0%)",
  "lab(50 40 -20)",
  "lch(50 40 120)",
  "oklab(0.6 0.1 -0.05)",
  "oklch(0.6 0.12 300)",
  "color(srgb 1 0.5 0)",
  "color(srgb-linear 1 0.5 0)",
  "color(display-p3 1 0 0)",
  "color(a98-rgb 0.5 0.2 0.1)",
  "color(prophoto-rgb 0.4 0.3 0.2)",
  "color(rec2020 0.5 0.5 0.5)",
  "color(xyz-d50 0.3 0.4 0.5)",
  "color(xyz-d65 0.3 0.4 0.5)",
  "0xff00aa",
  "255, 128, 0",
  "0.1, 0.2, 0.3",
  "hsv(120 50% 80%)",
  "okhsl(120 50% 50%)",
  "okhsv(120 50% 50%)",
  "cmyk(0% 20% 40% 10%)",
  String.raw`\x1b[38;2;255;0;170m`,
  "colour123",
  "fg=#112233",
  "guifg=#112233",
  'vim.api.nvim_set_hl(0, "Color", { fg = "#112233" })',
  "Color(0xFF112233)",
  "Color(red: 0.2, green: 0.4, blue: 0.6, opacity: 1)",
  "vec3(0.2, 0.4, 0.6)",
  "vec4(0.2, 0.4, 0.6, 0.5)",
  "lab(50 1e200 0)",
]);

const DEFAULT_INVALID_TEXTS = Object.freeze([
  "",
  "   ",
  "notacolor",
  "#zzz",
  "rgb(999, 0, 0)",
  "rgb(1 2)",
  "color(unknown 1 2 3)",
  "rgba(0, 0, 0, 2)",
  "hsv(" + " ".repeat(100) + "x",
  "x".repeat(1025),
]);

// Mirrors the appended boundary cases in tools/selfimprove/fixtures/color-guard-corpus.json
// (kept in corpus order so the built-in corpus digest matches the committed host golden).
const DEFAULT_EXTRA_VALID_TEXTS = Object.freeze([
  "  #FF00AA  ",
  "RGB(255 0 170)",
  "rgba(255,0,170,.5)",
  "hsl(330deg 100% 50%)",
  "hsl(330 100% 50% / 50%)",
  "lab(50% 40 -20)",
  "oklch(60% 0.12 300deg)",
  "hwb(330 0% 0% / 0.5)",
  "color(srgb 100% 50% 0%)",
  "color(xyz 0.3 0.4 0.5)",
  "rgb(100% 0% 66.6667%)",
  "transparent",
  "hsv(120, 50%, 80%)",
  "cmyk(0.0 0.2 0.4 0.1)",
  "0XFF00AA",
  "lab(-10 -20 30)",
  "lch(50 40 120deg)",
  "color(display-p3 1 0 0 / 0.5)",
  "oklab(60% 0.1 -0.05)",
  "rgb(255 0 170 / 50%)",
  "Color(0xAA112233)",
  "fg=#AbCdEf",
]);

const DEFAULT_EXTRA_INVALID_TEXTS = Object.freeze([
  "0x7f00aa80",
  "vec3(20%, 40%, 60%)",
  "currentcolor",
  "ans" + "i \\x1b[38;2;1;2;3m",
  "rgb(255, 0, 170",
]);

const DEFAULT_RGBA8 = Object.freeze([
  Object.freeze([255, 0, 0, 255]),
  Object.freeze([0, 128, 255, 128]),
  Object.freeze([-20, 300, 12.5, NaN]),
  Object.freeze([0, 0, 0, 0]),
  Object.freeze([255, 255, 255, 1]),
]);

class EngineFailure extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EngineFailure";
    this.code = code;
  }
}

class GuardFailure extends Error {
  constructor(message) {
    super(message);
    this.name = "GuardFailure";
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const NATIVE_STRUCTURED_CLONE = typeof structuredClone === "function" ? structuredClone : null;

// Called only AFTER descriptor-safe structural validation has walked the value, so no getter
// can run before rejection. When the runtime lacks structuredClone (browser/WebView or Node),
// fail closed for object graphs instead of accepting unverifiable Proxy wrappers.
function isProxyLike(value) {
  if (value === null || typeof value !== "object") return false;
  if (NATIVE_STRUCTURED_CLONE === null) return true;
  try {
    NATIVE_STRUCTURED_CLONE(value);
    return false;
  } catch {
    return true;
  }
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

// ---------------------------------------------------------------- canonical JSON + SHA-256

function canonicalJSON(value) {
  const text = canonicalJSONValue(value, new Set());
  if (typeof value === "object" && value !== null && isProxyLike(value)) {
    throw new GuardFailure("Proxy objects are not allowed in guarded output");
  }
  return text;
}

function canonicalJSONValue(value, seen = new Set()) {
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "boolean") return value ? "true" : "false";
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new GuardFailure(`non-finite number ${String(value)}`);
    if (Object.is(value, -0)) throw new GuardFailure("negative zero is not allowed in guarded output");
    return JSON.stringify(value);
  }
  if (kind === "string") return JSON.stringify(value);
  if (kind === "undefined") throw new GuardFailure("undefined is not allowed in guarded output");
  if (kind !== "object") throw new GuardFailure(`non-plain value of type ${kind}`);
  if (seen.has(value)) throw new GuardFailure("cyclic value in guarded output");
  if (Object.getOwnPropertySymbols(value).length > 0) throw new GuardFailure("symbol keys are not allowed");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Array.prototype) throw new GuardFailure("array subclass is not allowed");
      const keys = Object.getOwnPropertyNames(value);
      for (const key of keys) {
        if (key === "length") continue;
        if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
          throw new GuardFailure(`unexpected array property ${key}`);
        }
      }
      if (keys.length !== value.length + 1) throw new GuardFailure("sparse array is not allowed");
      const parts = [];
      for (let index = 0; index < value.length; index += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, String(index));
        if (!desc || !("value" in desc)) throw new GuardFailure("accessor or hole in array");
        parts.push(canonicalJSONValue(desc.value, seen));
      }
      return `[${parts.join(",")}]`;
    }
    if (!isPlainObject(value)) throw new GuardFailure("non-plain object in guarded output");
    const names = Object.getOwnPropertyNames(value).sort();
    const parts = [];
    for (const name of names) {
      const desc = Object.getOwnPropertyDescriptor(value, name);
      if (!desc || !("value" in desc) || !desc.enumerable) {
        throw new GuardFailure(`accessor, non-enumerable or missing property ${name}`);
      }
      parts.push(`${JSON.stringify(name)}:${canonicalJSONValue(desc.value, seen)}`);
    }
    return `{${parts.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(text) {
  const bytes = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const low = text.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        index += 1;
      }
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return bytes;
}

function sha256Hex(text) {
  const data = utf8Bytes(String(text));
  const bitLength = data.length * 8;
  data.push(0x80);
  while (data.length % 64 !== 56) data.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  data.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
  data.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const words = new Uint32Array(64);
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      words[i] = ((data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((words[i - 15] >>> 7) | (words[i - 15] << 25)) ^ ((words[i - 15] >>> 18) | (words[i - 15] << 14)) ^ (words[i - 15] >>> 3);
      const s1 = ((words[i - 2] >>> 17) | (words[i - 2] << 15)) ^ ((words[i - 2] >>> 19) | (words[i - 2] << 13)) ^ (words[i - 2] >>> 10);
      words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + words[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return hash.map((word) => word.toString(16).padStart(8, "0")).join("");
}

const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i += 1) table[alphabet.charCodeAt(i)] = i;
  return table;
})();

function decodeBase64Strict(text) {
  if (typeof text !== "string") throw new GuardFailure("encoded pixel buffer must be a base64 string");
  if (text.length === 0) return new Uint8Array(0);
  if (text.length % 4 !== 0) throw new GuardFailure("base64 pixel buffer has invalid length");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const byteLength = (text.length / 4) * 3 - padding;
  if (byteLength > PIXEL_MAX_PIXELS * 4) throw new GuardFailure("pixel buffer exceeds the size cap");
  const out = new Uint8Array(byteLength);
  let written = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i), c1 = text.charCodeAt(i + 1);
    const c2 = text.charCodeAt(i + 2), c3 = text.charCodeAt(i + 3);
    const last = i + 4 === text.length;
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) throw new GuardFailure("base64 pixel buffer has invalid characters");
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
    let v2, v3;
    if (c2 === 61) {
      if (!last || c3 !== 61 || padding !== 2) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = 0; v3 = 0;
    } else if (c3 === 61) {
      if (!last || padding !== 1) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2];
      if (v2 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
      v3 = 0;
    } else {
      if (padding !== 0 && last) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2]; v3 = B64_LOOKUP[c3];
      if (v2 < 0 || v3 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[written++] = (triple >>> 16) & 0xff;
    if (written < byteLength) out[written++] = (triple >>> 8) & 0xff;
    if (written < byteLength) out[written++] = triple & 0xff;
  }
  if (written !== byteLength) throw new GuardFailure("base64 pixel buffer decoded to the wrong size");
  return out;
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

function fingerprintHex(state) {
  return state.h1.toString(16).padStart(8, "0") + state.h2.toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------- guards + corpus

function requireColorApi(color, label = "color") {
  if (!color || typeof color !== "object") throw new GuardFailure(`${label} must be an object`);
  for (const name of ["parseColor", "formatAll", "fromRgba8"]) {
    if (typeof color[name] !== "function") throw new GuardFailure(`${label}.${name} must be a function`);
  }
}

function validateColorValue(color, where, errors) {
  if (!isPlainObject(color)) { errors.push(`${where}: color must be a plain object`); return; }
  try { canonicalJSON(color); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return; }
  const keys = Object.keys(color).sort();
  if (keys.join(",") !== "alpha,coordinates,space") { errors.push(`${where}: color keys must be space,coordinates,alpha`); return; }
  if (typeof color.space !== "string") errors.push(`${where}: color.space must be a string`);
  if (!Array.isArray(color.coordinates) || (color.coordinates.length !== 3 && color.coordinates.length !== 4)) {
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
  if (!isPlainObject(parsed)) { errors.push(`${where}: parse result must be a plain object`); return false; }
  try { canonicalJSON(parsed); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return false; }
  if (parsed.ok === true) {
    const keys = Object.keys(parsed).sort().join(",");
    if (keys !== "color,notation,ok") { errors.push(`${where}: parse result keys must be ok,color,notation`); return false; }
    if (typeof parsed.notation !== "string") errors.push(`${where}: notation must be a string`);
    validateColorValue(parsed.color, where, errors);
    return true;
  }
  if (parsed.ok === false) {
    const keys = Object.keys(parsed).sort().join(",");
    if (keys !== "error,ok") { errors.push(`${where}: error parse result keys must be ok,error`); return false; }
    if (!isPlainObject(parsed.error)) { errors.push(`${where}: error must be a plain object`); return false; }
    const ekeys = Object.keys(parsed.error).sort().join(",");
    if (ekeys !== "kind,message") { errors.push(`${where}: error keys must be kind,message`); return false; }
    if (!["empty", "invalid", "unrecognized"].includes(parsed.error.kind)) {
      errors.push(`${where}: error.kind is not empty|invalid|unrecognized`);
    }
    if (typeof parsed.error.message !== "string") errors.push(`${where}: error.message must be a string`);
    return false;
  }
  errors.push(`${where}: parse.ok must be true or false`);
  return false;
}

function validateFormatRows(rows, where, errors) {
  if (!Array.isArray(rows)) { errors.push(`${where}: formatAll must return an array`); return; }
  try { canonicalJSON(rows); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return; }
  if (rows.length !== EXPECTED_ROW_COUNT) {
    errors.push(`${where}: formatAll must return ${EXPECTED_ROW_COUNT} rows, got ${rows.length}`);
    return;
  }
  const ids = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!isPlainObject(row)) { errors.push(`${where}: row ${i} must be a plain object`); continue; }
    const keys = Object.keys(row).sort();
    if (keys.join(",") !== ROW_KEYS.join(",")) {
      errors.push(`${where}: row ${i} must have exactly 7 fields`); continue;
    }
    if (typeof row.id !== "string" || typeof row.label !== "string" || typeof row.family !== "string" ||
        typeof row.familyId !== "string" || typeof row.text !== "string") {
      errors.push(`${where}: row ${i} string field has wrong type`);
    }
    if (typeof row.inGamut !== "boolean" || typeof row.mapped !== "boolean") {
      errors.push(`${where}: row ${i} boolean field has wrong type`);
    }
    if (typeof row.id === "string") {
      if (ids.has(row.id)) errors.push(`${where}: duplicate row id ${row.id}`);
      ids.add(row.id);
    }
  }
}

function cloneColor(color) {
  return {
    space: color.space,
    coordinates: Array.isArray(color.coordinates) ? color.coordinates.slice() : color.coordinates,
    alpha: color.alpha,
  };
}

function buildColorCorpus(fixtures) {
  let texts = [
    ...DEFAULT_VALID_TEXTS,
    ...DEFAULT_INVALID_TEXTS,
    ...DEFAULT_EXTRA_VALID_TEXTS,
    ...DEFAULT_EXTRA_INVALID_TEXTS,
  ];
  let rgba8 = DEFAULT_RGBA8.map((entry) => entry.slice());
  if (fixtures && fixtures.color !== undefined) {
    const source = fixtures.color;
    if (!isPlainObject(source)) throw new EngineFailure("E_FIXTURE", "fixtures.color must be an object");
    if (source.colors !== undefined && !Array.isArray(source.colors)) {
      throw new EngineFailure("E_FIXTURE", "fixtures.color.colors must be an array");
    }
    if (source.invalid !== undefined && !Array.isArray(source.invalid)) {
      throw new EngineFailure("E_FIXTURE", "fixtures.color.invalid must be an array");
    }
    const provided = [];
    for (const entry of source.colors ?? []) {
      if (typeof entry === "string") provided.push(entry);
      else if (isPlainObject(entry) && typeof entry.text === "string") provided.push(entry.text);
      else throw new EngineFailure("E_FIXTURE", "fixtures.color.colors entries must be strings or {text}");
    }
    for (const entry of source.invalid ?? []) {
      if (typeof entry !== "string") throw new EngineFailure("E_FIXTURE", "fixtures.color.invalid entries must be strings");
      provided.push(entry);
    }
    if (provided.length > 0) texts = provided;
    else if (source.colors !== undefined || source.invalid !== undefined) {
      throw new EngineFailure("E_FIXTURE", "fixtures.color must include at least one color text");
    }
    if (source.rgba8 !== undefined) {
      if (!Array.isArray(source.rgba8)) throw new EngineFailure("E_FIXTURE", "fixtures.color.rgba8 must be an array");
      rgba8 = source.rgba8.map((entry) => {
        const values = Array.isArray(entry) ? entry : isPlainObject(entry) ? entry.rgba : undefined;
        if (!Array.isArray(values) || values.length < 3 || values.length > 4 || values.some((v) => typeof v !== "number")) {
          throw new EngineFailure("E_FIXTURE", "fixtures.color.rgba8 entries must be 3 or 4 numbers");
        }
        return values.length === 4 ? values.slice() : [...values, 255];
      });
    }
  }
  if (texts.length === 0) throw new EngineFailure("E_FIXTURE", "color fixture has no inputs");
  return { texts, rgba8 };
}

function computeColorGolden(color, corpus) {
  requireColorApi(color, "baseline color");
  const errors = [];
  const records = [];
  for (let index = 0; index < corpus.texts.length; index += 1) {
    const text = corpus.texts[index];
    const where = `parse[${index}]`;
    let parsed;
    try { parsed = color.parseColor(text); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline parseColor threw on ${where}: ${error?.message ?? error}`);
    }
    const ok = validateParseResult(parsed, where, errors);
    let rows = null;
    if (ok) {
      try { rows = color.formatAll(cloneColor(parsed.color)); } catch (error) {
        throw new EngineFailure("E_BASELINE", `baseline formatAll threw on ${where}: ${error?.message ?? error}`);
      }
      validateFormatRows(rows, where, errors);
    }
    records.push({ kind: "parse", text, parsed, rows });
  }
  for (let index = 0; index < corpus.rgba8.length; index += 1) {
    const args = corpus.rgba8[index];
    const where = `rgba8[${index}]`;
    let parsedColor;
    try { parsedColor = color.fromRgba8(...args); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline fromRgba8 threw on ${where}: ${error?.message ?? error}`);
    }
    const wrapped = { ok: true, color: parsedColor, notation: "rgba8" };
    validateParseResult(wrapped, where, errors);
    let rows = null;
    if (errors.length === 0) {
      try { rows = color.formatAll(cloneColor(parsedColor)); } catch (error) {
        throw new EngineFailure("E_BASELINE", `baseline formatAll threw on ${where}: ${error?.message ?? error}`);
      }
      validateFormatRows(rows, where, errors);
    }
    records.push({ kind: "rgba8", args: canonicalArgs(args), color: parsedColor, rows });
  }
  let canonical = null;
  let digest = null;
  try {
    canonical = canonicalJSON(records);
    digest = sha256Hex(canonical);
  } catch (error) {
    errors.push(`baseline golden canonicalization failed: ${error?.message ?? error}`);
  }
  return { corpus, records, canonical, digest, errors };
}

function guardedColorCheck(base, candidate, corpus, golden) {
  const errors = [];
  const inputs = { texts: corpus.texts.slice(), rgba8: corpus.rgba8.map((entry) => entry.slice()) };
  try {
    requireColorApi(candidate, "candidate color");
  } catch (error) {
    return { pass: false, errors: [`${error?.message ?? error}`] };
  }
  const records = [];
  function runOne(kind, value, index) {
    const where = `${kind}[${index}]`;
    if (kind === "parse") {
      const text = value;
      let parsed;
      try { parsed = candidate.parseColor(text); } catch (error) {
        errors.push(`${where}: candidate parseColor threw: ${error?.message ?? error}`); return;
      }
      const ok = validateParseResult(parsed, where, errors);
      let rows = null;
      if (ok) {
        const inputColor = cloneColor(parsed.color);
        let before = null;
        try { before = canonicalJSON(inputColor); } catch (error) {
          errors.push(`${where}: input color is invalid: ${error?.message ?? error}`);
        }
        try { rows = candidate.formatAll(inputColor); } catch (error) {
          errors.push(`${where}: candidate formatAll threw: ${error?.message ?? error}`); return;
        }
        if (before !== null) {
          try {
            if (canonicalJSON(inputColor) !== before) errors.push(`${where}: formatAll mutated its input color`);
          } catch (error) { errors.push(`${where}: input color became invalid: ${error?.message ?? error}`); }
        }
        validateFormatRows(rows, where, errors);
      }
      records.push({ kind: "parse", text, parsed, rows });
    } else {
      const args = value;
      let colorResult;
      try { colorResult = candidate.fromRgba8(...args); } catch (error) {
        errors.push(`${where}: candidate fromRgba8 threw: ${error?.message ?? error}`); return;
      }
      const wrapped = { ok: true, color: colorResult, notation: "rgba8" };
      validateParseResult(wrapped, where, errors);
      let rows = null;
      if (errors.length === 0) {
        const inputColor = cloneColor(colorResult);
        let before = null;
        try { before = canonicalJSON(inputColor); } catch (error) {
          errors.push(`${where}: input color is invalid: ${error?.message ?? error}`);
        }
        try { rows = candidate.formatAll(inputColor); } catch (error) {
          errors.push(`${where}: candidate formatAll threw: ${error?.message ?? error}`); return;
        }
        if (before !== null) {
          try {
            if (canonicalJSON(inputColor) !== before) errors.push(`${where}: formatAll mutated its input color`);
          } catch (error) { errors.push(`${where}: input color became invalid: ${error?.message ?? error}`); }
        }
        validateFormatRows(rows, where, errors);
      }
      records.push({ kind: "rgba8", args: canonicalArgs(args), color: colorResult, rows });
    }
  }
  for (let index = 0; index < corpus.texts.length; index += 1) {
    runOne("parse", corpus.texts[index], index);
  }
  for (let index = 0; index < corpus.rgba8.length; index += 1) {
    runOne("rgba8", corpus.rgba8[index], index);
  }
  // Inputs must not have been mutated by the candidate.
  try {
    const inputCanonical = canonicalJSON({ texts: inputs.texts, rgba8: inputs.rgba8.map(canonicalArgs) });
    const expectedInputs = canonicalJSON({ texts: corpus.texts, rgba8: corpus.rgba8.map(canonicalArgs) });
    if (inputCanonical !== expectedInputs) errors.push("candidate mutated guard input fixtures");
  } catch (error) {
    errors.push(`guard input canonicalization failed: ${error?.message ?? error}`);
  }
  // First-pass result must match the baseline golden exactly.
  let canonical = null;
  try {
    canonical = canonicalJSON(records);
    if (golden && canonical !== golden.canonical) errors.push("candidate output does not match baseline golden");
  } catch (error) {
    errors.push(`candidate output canonicalization failed: ${error?.message ?? error}`);
  }
  // Mutation safety: mutating returned rows/colors and the input color must not poison later calls.
  try {
    const mutationErrors = [];
    const parsedForMutation = records.find((record) => record.kind === "parse" && record.parsed && record.parsed.ok === true);
    if (parsedForMutation) {
      const baseParsed = base.parseColor(parsedForMutation.text);
      const firstRows = parsedForMutation.rows;
      if (Array.isArray(firstRows) && firstRows[0]) {
        firstRows[0].text = "TAMPERED";
        try { firstRows.push({ id: "extra" }); } catch {}
      }
      const returnedParsed = parsedForMutation.parsed;
      if (returnedParsed && returnedParsed.ok === true && returnedParsed.color) {
        if (Array.isArray(returnedParsed.color.coordinates)) {
          const coord = returnedParsed.color.coordinates[0];
          returnedParsed.color.coordinates[0] = isFiniteNumber(coord) ? coord + 0.25 : 0.25;
        }
        returnedParsed.notation = "TAMPERED";
      } else if (returnedParsed && returnedParsed.ok === false && returnedParsed.error) {
        returnedParsed.error.message = "TAMPERED";
      }
      const again = candidate.parseColor(parsedForMutation.text);
      const againCanonical = canonicalJSON(again);
      const expectedParsedCanonical = canonicalJSON(baseParsed);
      if (againCanonical !== expectedParsedCanonical) mutationErrors.push("parseColor cache returned mutated or stale data");
      if (again && again.ok) {
        const fresh = cloneColor(baseParsed.color);
        const first = candidate.formatAll(fresh);
        if (Array.isArray(first) && first[0]) first[0].text = "MUTATED_CALLER";
        if (Array.isArray(first)) first.length = 0;
        const second = candidate.formatAll(fresh);
        const secondCanonical = canonicalJSON(second);
        const expectedRows = canonicalJSON(base.formatAll(cloneColor(baseParsed.color)));
        if (secondCanonical !== expectedRows) mutationErrors.push("formatAll cache is corrupted by caller mutation");
        const mutatedColor = cloneColor(baseParsed.color);
        if (Array.isArray(mutatedColor.coordinates)) {
          const firstCoord = mutatedColor.coordinates[0];
          mutatedColor.coordinates[0] = isFiniteNumber(firstCoord) ? firstCoord + 0.125 : 0.25;
        }
        mutatedColor.alpha = mutatedColor.alpha === 1 ? 0.75 : 1;
        const mutatedResult = candidate.formatAll(cloneColor(mutatedColor));
        const mutatedExpected = base.formatAll(cloneColor(mutatedColor));
        if (canonicalJSON(mutatedResult) !== canonicalJSON(mutatedExpected)) {
          mutationErrors.push("formatAll returned stale output after the input color changed");
        }
      }
    }
    for (const message of mutationErrors) errors.push(message);
  } catch (error) {
    errors.push(`mutation guard failed: ${error?.message ?? error}`);
  }
  return { pass: errors.length === 0, errors, digest: golden?.digest ?? null };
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

function coordinateKey(value) {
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

function canonicalArgs(args) {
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

function colorValueKey(color) {
  if (!isPlainObject(color) || !Array.isArray(color.coordinates)) return null;
  const coords = color.coordinates;
  if (coords.length !== 3 && coords.length !== 4) return null;
  let key = color.space;
  for (let i = 0; i < coords.length; i += 1) key += `|${coordinateKey(coords[i])}`;
  return `${key}|${coordinateKey(color.alpha)}`;
}

function createColorMemo(base) {
  requireColorApi(base, "base color");
  const parseCache = new Map();
  const formatCache = new Map();
  function setBounded(map, key, value) {
    map.set(key, value);
    if (map.size > CACHE_LIMIT) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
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

// ---------------------------------------------------------------- timed fingerprints

function foldColorParse(state, parsed, rows) {
  if (parsed && parsed.ok === true) {
    mixWord(state, 0x4f4b31);
    mixString(state, parsed.notation);
    mixString(state, parsed.color.space);
    const coords = parsed.color.coordinates;
    for (let i = 0; i < coords.length; i += 1) mixString(state, coordinateKey(coords[i]));
    mixString(state, coordinateKey(parsed.color.alpha));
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

function runColorBlock(impl, items, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const text = items[i % items.length];
    const parsed = impl.parseColor(text);
    let rows = null;
    if (parsed && parsed.ok === true) rows = impl.formatAll(parsed.color);
    foldColorParse(state, parsed, rows);
  }
  return fingerprintHex(state);
}

function selectColorWorkload(golden) {
  const okTexts = [];
  for (const record of golden.records) {
    if (record.kind === "parse" && record.parsed && record.parsed.ok === true) okTexts.push(record.text);
  }
  return okTexts.slice(0, 8);
}

// ---------------------------------------------------------------- pixel fixture + sampler

function normalizePixelFixture(fixtures) {
  if (!fixtures || fixtures.pixel === undefined) return null;
  const source = fixtures.pixel;
  if (!isPlainObject(source)) throw new EngineFailure("E_FIXTURE", "fixtures.pixel must be an object");
  const width = source.width, height = source.height;
  if (!Number.isInteger(width) || width <= 0 || width > 8192) throw new EngineFailure("E_FIXTURE", "fixtures.pixel.width must be a positive integer");
  if (!Number.isInteger(height) || height <= 0 || height > 8192) throw new EngineFailure("E_FIXTURE", "fixtures.pixel.height must be a positive integer");
  if (width * height > PIXEL_MAX_PIXELS) throw new EngineFailure("E_FIXTURE", "fixtures.pixel exceeds pixel cap");
  const hasEncoded = typeof source.encodedRgba === "string";
  const hasRaw = source.rgba !== undefined;
  if (!hasEncoded && !hasRaw) throw new EngineFailure("E_FIXTURE", "fixtures.pixel needs encodedRgba (base64 RGBA) or rgba");
  if (hasRaw) {
    const raw = source.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== width * height * 4) throw new EngineFailure("E_FIXTURE", "fixtures.pixel.rgba has the wrong length");
    for (let i = 0; i < length; i += 1) {
      if (!Number.isInteger(raw[i]) || raw[i] < 0 || raw[i] > 255) throw new EngineFailure("E_FIXTURE", "fixtures.pixel.rgba must contain bytes");
    }
  }
  let points = source.points;
  if (!Array.isArray(points) || points.length === 0) throw new EngineFailure("E_FIXTURE", "fixtures.pixel.points must be a non-empty array");
  points = points.map((point, index) => {
    if (!isPlainObject(point) || !Number.isInteger(point.x) || !Number.isInteger(point.y)) {
      throw new EngineFailure("E_FIXTURE", `fixtures.pixel.points[${index}] needs integer x,y`);
    }
    if (Object.is(point.x, -0) || Object.is(point.y, -0)) throw new EngineFailure("E_FIXTURE", `fixtures.pixel.points[${index}] uses negative zero`);
    if (!Array.isArray(point.rgba) || point.rgba.length !== 4 || point.rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      throw new EngineFailure("E_FIXTURE", `fixtures.pixel.points[${index}].rgba must be 4 bytes`);
    }
    return { x: point.x, y: point.y, rgba: point.rgba.slice() };
  });
  let invalid = source.invalid;
  if (invalid === undefined) {
    invalid = [
      { x: -1, y: 0, kind: "out_of_bounds" },
      { x: width, y: 0, kind: "out_of_bounds" },
      { x: 0, y: height, kind: "out_of_bounds" },
      { x: 0.5, y: 0, kind: "invalid_coordinate" },
      { x: 0, y: 0.5, kind: "invalid_coordinate" },
    ];
  } else {
    if (!Array.isArray(invalid) || invalid.length === 0) {
      throw new EngineFailure("E_FIXTURE", "fixtures.pixel.invalid must be a non-empty array of probes");
    }
    invalid = invalid.map((entry, index) => {
      if (!isPlainObject(entry)) throw new EngineFailure("E_FIXTURE", `fixtures.pixel.invalid[${index}] must be an object`);
      const kind = entry.kind !== undefined ? entry.kind : entry.expectedKind;
      if (kind !== undefined && kind !== "invalid_coordinate" && kind !== "out_of_bounds") {
        throw new EngineFailure("E_FIXTURE", `fixtures.pixel.invalid[${index}].kind is not invalid_coordinate|out_of_bounds`);
      }
      return { x: "x" in entry ? entry.x : undefined, y: "y" in entry ? entry.y : undefined, kind };
    });
  }
  return {
    width, height,
    encodedRgba: hasEncoded ? source.encodedRgba : null,
    rgba: hasRaw ? source.rgba : null,
    points, invalid,
  };
}

function decodePixelSource(fixture) {
  let bytes;
  if (fixture.encodedRgba !== null) {
    bytes = decodeBase64Strict(fixture.encodedRgba);
  } else {
    bytes = new Uint8Array(fixture.rgba.length);
    for (let i = 0; i < fixture.rgba.length; i += 1) bytes[i] = fixture.rgba[i];
  }
  if (bytes.length !== fixture.width * fixture.height * 4) {
    throw new GuardFailure("pixel buffer length does not match width × height × 4");
  }
  return bytes;
}

function samplePixel(bytes, width, height, x, y) {
  if (typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y) || Object.is(x, -0) || Object.is(y, -0)) {
    return { ok: false, error: { kind: "invalid_coordinate", message: "Pixel coordinates must be whole numbers." } };
  }
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return { ok: false, error: { kind: "out_of_bounds", message: `Pixel (${x}, ${y}) is outside the ${width}×${height} image.` } };
  }
  const offset = (y * width + x) * 4;
  return { ok: true, x, y, rgba: [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]] };
}

function pixelCoordToken(value) {
  if (value === undefined) return "missing";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Inf";
    if (value === -Infinity) return "-Inf";
    if (Object.is(value, -0)) return "-0";
    return value;
  }
  return `${typeof value}:${String(value)}`;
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

function foldPixelResult(state, result) {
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
        fpMix(state, 0x5031);
        fpMix(state, x >>> 0);
        fpMix(state, y >>> 0);
        fpMix(state, ((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
        return;
      }
    }
  }
  foldPixelSlow(state, result);
}

function createBaselineSampler(fixture) {
  return {
    sample(x, y) {
      const bytes = decodePixelSource(fixture);
      return samplePixel(bytes, fixture.width, fixture.height, x, y);
    },
  };
}

function createCachedSampler(fixture) {
  let cached = null;
  return {
    sample(x, y) {
      if (cached === null) cached = decodePixelSource(fixture);
      const result = samplePixel(cached, fixture.width, fixture.height, x, y);
      return result;
    },
  };
}

function createSliceSampler(fixture) {
  const width = fixture.width;
  const height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new GuardFailure("pixel buffer length does not match dimensions");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new GuardFailure("pixel buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = fixture.encodedRgba !== null && fixture.encodedRgba !== undefined;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    if (typeof fixture.encodedRgba !== "string") throw new GuardFailure("encoded pixel buffer must be a base64 string");
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) {
      throw new GuardFailure("pixel buffer length does not match dimensions");
    }
  } else {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new GuardFailure("pixel buffer length does not match dimensions");
  }
  const padding = byteLength % 3 === 1 ? 2 : byteLength % 3 === 2 ? 1 : 0;
  const lastQuadBase = text === null ? -1 : text.length - 4;
  function decodeQuad(base) {
    const c0 = text.charCodeAt(base), c1 = text.charCodeAt(base + 1);
    const c2 = text.charCodeAt(base + 2), c3 = text.charCodeAt(base + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      throw new GuardFailure("base64 pixel buffer has invalid characters");
    }
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
    let v2, v3;
    if (c2 === 61) {
      if (base !== lastQuadBase || padding !== 2 || c3 !== 61) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = 0; v3 = 0;
    } else if (c3 === 61) {
      if (base !== lastQuadBase || padding !== 1) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2];
      if (v2 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
      v3 = 0;
    } else {
      if (base === lastQuadBase && padding !== 0) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      v2 = B64_LOOKUP[c2]; v3 = B64_LOOKUP[c3];
      if (v2 < 0 || v3 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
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

function createSextetSampler(fixture) {
  const width = fixture.width;
  const height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new GuardFailure("pixel buffer length does not match dimensions");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new GuardFailure("pixel buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = fixture.encodedRgba !== null && fixture.encodedRgba !== undefined;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    if (typeof fixture.encodedRgba !== "string") throw new GuardFailure("encoded pixel buffer must be a base64 string");
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) {
      throw new GuardFailure("pixel buffer length does not match dimensions");
    }
  } else {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new GuardFailure("pixel buffer length does not match dimensions");
  }
  const padding = byteLength % 3 === 1 ? 2 : byteLength % 3 === 2 ? 1 : 0;
  const lastQuadBase = text === null ? -1 : text.length - 4;
  function decodeQuad(base) {
    const c0 = text.charCodeAt(base), c1 = text.charCodeAt(base + 1);
    const c2 = text.charCodeAt(base + 2), c3 = text.charCodeAt(base + 3);
    if ((c0 | c1 | c2 | c3) > 127) throw new GuardFailure("base64 pixel buffer has invalid characters");
    const v0 = B64_LOOKUP[c0], v1 = B64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
    if (base === lastQuadBase) {
      if (c2 === 61) {
        if (padding !== 2 || c3 !== 61) throw new GuardFailure("base64 pixel buffer has misplaced padding");
        return (v0 << 18) | (v1 << 12);
      }
      if (c3 === 61) {
        if (padding !== 1) throw new GuardFailure("base64 pixel buffer has misplaced padding");
        const v2 = B64_LOOKUP[c2];
        if (v2 < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
        return (v0 << 18) | (v1 << 12) | (v2 << 6);
      }
      if (padding !== 0) throw new GuardFailure("base64 pixel buffer has misplaced padding");
      const v2 = B64_LOOKUP[c2], v3 = B64_LOOKUP[c3];
      if ((v2 | v3) < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
      return (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    }
    if (c2 === 61 || c3 === 61) throw new GuardFailure("base64 pixel buffer has misplaced padding");
    const v2 = B64_LOOKUP[c2], v3 = B64_LOOKUP[c3];
    if ((v2 | v3) < 0) throw new GuardFailure("base64 pixel buffer has invalid characters");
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
      if (x < 0 || y < 0 || x >= width || y >= height) {
        return { ok: false, error: { kind: "out_of_bounds", message: `Pixel (${x}, ${y}) is outside the ${width}×${height} image.` } };
      }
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
    },
  };
}

function validatePixelCandidateResult(result, where, errors) {
  if (!isPlainObject(result)) { errors.push(`${where}: sample result must be a plain object`); return false; }
  try { canonicalJSON(result); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return false; }
  if (result.ok === true) {
    const keys = Object.keys(result).sort().join(",");
    if (keys !== "ok,rgba,x,y") { errors.push(`${where}: ok sample keys must be ok,x,y,rgba`); return true; }
    if (!Number.isInteger(result.x) || !Number.isInteger(result.y)) errors.push(`${where}: x,y must be integers`);
    if (!Array.isArray(result.rgba) || result.rgba.length !== 4 || result.rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      errors.push(`${where}: rgba must be 4 bytes`);
    }
  } else if (result.ok === false) {
    const keys = Object.keys(result).sort().join(",");
    if (keys !== "error,ok") { errors.push(`${where}: error sample keys must be ok,error`); return true; }
    if (!isPlainObject(result.error)) { errors.push(`${where}: error must be a plain object`); return true; }
    const ekeys = Object.keys(result.error).sort().join(",");
    if (ekeys !== "kind,message") { errors.push(`${where}: error keys must be kind,message`); return true; }
    if (!["invalid_coordinate", "out_of_bounds"].includes(result.error.kind)) errors.push(`${where}: unknown error kind`);
    if (typeof result.error.message !== "string") errors.push(`${where}: error.message must be a string`);
  } else {
    errors.push(`${where}: sample result ok must be boolean`);
  }
  return true;
}

function computePixelGolden(fixture) {
  const errors = [];
  const baseline = createBaselineSampler(fixture);
  let bytes;
  try { bytes = decodePixelSource(fixture); } catch (error) {
    throw new EngineFailure("E_FIXTURE", `pixel fixture decode failed: ${error?.message ?? error}`);
  }
  for (let i = 0; i < fixture.points.length; i += 1) {
    const point = fixture.points[i];
    const actual = samplePixel(bytes, fixture.width, fixture.height, point.x, point.y);
    if (!actual.ok) throw new EngineFailure("E_FIXTURE", `pixel point (${point.x},${point.y}) is invalid`);
    if (actual.rgba.join(",") !== point.rgba.join(",")) {
      throw new EngineFailure("E_FIXTURE", `pixel golden mismatch at (${point.x},${point.y})`);
    }
  }
  const records = [];
  for (const point of fixture.points) {
    let result;
    try { result = baseline.sample(point.x, point.y); } catch (error) {
      throw new EngineFailure("E_FIXTURE", `baseline pixel sampler threw: ${error?.message ?? error}`);
    }
    validatePixelCandidateResult(result, `pixel point (${point.x},${point.y})`, errors);
    if (canonicalJSON(result.rgba) !== canonicalJSON(point.rgba)) errors.push(`baseline sample differs from golden at (${point.x},${point.y})`);
    records.push({ kind: "point", x: point.x, y: point.y, result });
  }
  for (let i = 0; i < fixture.invalid.length; i += 1) {
    const entry = fixture.invalid[i];
    let result;
    try { result = baseline.sample(entry.x, entry.y); } catch (error) {
      throw new EngineFailure("E_FIXTURE", `baseline pixel sampler threw on invalid coordinate: ${error?.message ?? error}`);
    }
    validatePixelCandidateResult(result, `pixel invalid[${i}]`, errors);
    if (result.ok !== false) errors.push(`invalid coordinate (${String(entry.x)},${String(entry.y)}) must fail closed`);
    if (entry.kind !== undefined && result.ok === false && result.error.kind !== entry.kind) {
      errors.push(`invalid coordinate (${String(entry.x)},${String(entry.y)}) kind expected ${entry.kind} got ${result.error.kind}`);
    }
    records.push({ kind: "invalid", x: pixelCoordToken(entry.x), y: pixelCoordToken(entry.y), expectedKind: entry.kind ?? null, result });
  }
  let canonical = null, digest = null;
  try {
    canonical = canonicalJSON(records);
    digest = sha256Hex(canonical);
  } catch (error) {
    errors.push(`pixel golden canonicalization failed: ${error?.message ?? error}`);
  }
  return { fixture, baseline, records, canonical, digest, errors };
}

function guardedPixelCheck(candidate, golden) {
  const errors = [];
  if (!candidate || typeof candidate.sample !== "function") return { pass: false, errors: ["candidate sampler must expose sample(x, y)"] };
  const fixture = golden.fixture;
  const records = [];
  const firstResults = [];
  for (const point of fixture.points) {
    let result;
    try { result = candidate.sample(point.x, point.y); } catch (error) {
      errors.push(`pixel point (${point.x},${point.y}): candidate threw: ${error?.message ?? error}`); continue;
    }
    const validResult = validatePixelCandidateResult(result, `pixel point (${point.x},${point.y})`, errors);
    if (validResult && result.ok === true && Array.isArray(result.rgba) && result.rgba.join(",") !== point.rgba.join(",")) {
      errors.push(`pixel point (${point.x},${point.y}): rgba differs from golden`);
    }
    records.push({ kind: "point", x: point.x, y: point.y, result });
    firstResults.push(result);
  }
  for (let i = 0; i < fixture.invalid.length; i += 1) {
    const entry = fixture.invalid[i];
    let result;
    try { result = candidate.sample(entry.x, entry.y); } catch (error) {
      errors.push(`pixel invalid[${i}]: candidate threw: ${error?.message ?? error}`); continue;
    }
    const validResult = validatePixelCandidateResult(result, `pixel invalid[${i}]`, errors);
    if (validResult && result.ok !== false) errors.push(`pixel invalid[${i}]: expected failure`);
    if (validResult && entry.kind !== undefined && result.ok === false && result.error.kind !== entry.kind) {
      errors.push(`pixel invalid[${i}]: kind expected ${entry.kind} got ${result.error.kind}`);
    }
    records.push({ kind: "invalid", x: pixelCoordToken(entry.x), y: pixelCoordToken(entry.y), expectedKind: entry.kind ?? null, result });
  }
  let canonical = null;
  try {
    canonical = canonicalJSON(records);
    if (canonical !== golden.canonical) errors.push("pixel candidate output does not match baseline golden");
  } catch (error) {
    errors.push(`pixel candidate output canonicalization failed: ${error?.message ?? error}`);
  }
  // Mutation safety: mutating a returned rgba array must not corrupt later samples.
  try {
    for (const result of firstResults) {
      if (result && Array.isArray(result.rgba)) result.rgba[0] = (result.rgba[0] + 1) % 256;
    }
    const point = fixture.points[0];
    const again = candidate.sample(point.x, point.y);
    if (!again || again.ok !== true || again.rgba.join(",") !== point.rgba.join(",")) {
      errors.push("pixel sampler returned mutated cached rgba");
    }
  } catch (error) {
    errors.push(`pixel mutation guard failed: ${error?.message ?? error}`);
  }
  return { pass: errors.length === 0, errors };
}

function runPixelBlock(sampler, points, operations) {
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

// ---------------------------------------------------------------- cover + palette fixtures

function normalizeCoverFixture(fixtures, key, minSize) {
  if (!fixtures || fixtures[key] === undefined) return null;
  const source = fixtures[key];
  if (!isPlainObject(source)) throw new EngineFailure("E_FIXTURE", `fixtures.${key} must be an object`);
  const width = source.width, height = source.height;
  if (!Number.isInteger(width) || width <= 0 || width > 8192) throw new EngineFailure("E_FIXTURE", `fixtures.${key}.width must be a positive integer`);
  if (!Number.isInteger(height) || height <= 0 || height > 8192) throw new EngineFailure("E_FIXTURE", `fixtures.${key}.height must be a positive integer`);
  if (width * height > PIXEL_MAX_PIXELS) throw new EngineFailure("E_FIXTURE", `fixtures.${key} exceeds pixel cap`);
  if (minSize && (width < minSize || height < minSize)) {
    throw new EngineFailure("E_FIXTURE", `fixtures.${key} must be at least ${minSize}×${minSize} pixels`);
  }
  const hasEncoded = typeof source.encodedRgba === "string";
  const hasRaw = source.rgba !== undefined && source.rgba !== null;
  if (!hasEncoded && !hasRaw) throw new EngineFailure("E_FIXTURE", `fixtures.${key} needs encodedRgba (base64 RGBA) or rgba`);
  if (hasRaw) {
    const raw = source.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== width * height * 4) throw new EngineFailure("E_FIXTURE", `fixtures.${key}.rgba has the wrong length`);
    for (let i = 0; i < length; i += 1) {
      if (!Number.isInteger(raw[i]) || raw[i] < 0 || raw[i] > 255) throw new EngineFailure("E_FIXTURE", `fixtures.${key}.rgba must contain bytes`);
    }
  }
  return {
    width, height,
    encodedRgba: hasEncoded ? source.encodedRgba : null,
    rgba: hasRaw ? source.rgba : null,
  };
}

function decodeRgbaSource(fixture) {
  let bytes;
  if (fixture.encodedRgba !== null) {
    bytes = decodeBase64Strict(fixture.encodedRgba);
  } else {
    bytes = new Uint8Array(fixture.rgba.length);
    for (let i = 0; i < fixture.rgba.length; i += 1) bytes[i] = fixture.rgba[i];
  }
  if (bytes.length !== fixture.width * fixture.height * 4) {
    throw new GuardFailure("cover buffer length does not match width × height × 4");
  }
  return bytes;
}

function computeCoverGridBytes(bytes, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < COVER_GRID || height < COVER_GRID) {
    throw new GuardFailure(`cover dimensions must be at least ${COVER_GRID}×${COVER_GRID}`);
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
      if (count === 0) throw new GuardFailure("cover grid cell has no pixels");
      cells.push({
        row, col,
        rgba: [Math.floor(sr / count), Math.floor(sg / count), Math.floor(sb / count), Math.floor(sa / count)],
      });
    }
  }
  return cells;
}

function cloneCoverGrid(grid) {
  const out = new Array(grid.length);
  for (let i = 0; i < grid.length; i += 1) {
    const cell = grid[i];
    out[i] = { row: cell.row, col: cell.col, rgba: cell.rgba.slice() };
  }
  return out;
}

function validateCoverGrid(grid, where, errors) {
  if (!Array.isArray(grid)) { errors.push(`${where}: cover grid must be an array`); return false; }
  try { canonicalJSON(grid); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return false; }
  if (grid.length !== COVER_GRID * COVER_GRID) {
    errors.push(`${where}: cover grid must have ${COVER_GRID * COVER_GRID} cells`);
    return false;
  }
  let ok = true;
  for (let i = 0; i < grid.length; i += 1) {
    const cell = grid[i];
    const row = Math.floor(i / COVER_GRID), col = i % COVER_GRID;
    if (!isPlainObject(cell)) { errors.push(`${where}: cell ${i} must be a plain object`); ok = false; continue; }
    const keys = Object.keys(cell).sort().join(",");
    if (keys !== "col,rgba,row") { errors.push(`${where}: cell ${i} keys must be row,col,rgba`); ok = false; continue; }
    if (cell.row !== row || cell.col !== col) { errors.push(`${where}: cell ${i} has wrong row/col`); ok = false; }
    const rgba = cell.rgba;
    if (!Array.isArray(rgba) || rgba.length !== 4 || rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      errors.push(`${where}: cell ${i} rgba must be 4 bytes`); ok = false;
    }
  }
  return ok;
}

function createBaselineCoverGrid(fixture) {
  return {
    grid() {
      const bytes = decodeRgbaSource(fixture);
      return computeCoverGridBytes(bytes, fixture.width, fixture.height);
    },
  };
}

function createCoverGridSampler(fixture) {
  const width = fixture.width, height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < COVER_GRID || height < COVER_GRID) {
    throw new GuardFailure(`cover dimensions must be at least ${COVER_GRID}×${COVER_GRID}`);
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new GuardFailure("cover buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = fixture.encodedRgba !== null && fixture.encodedRgba !== undefined;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    if (typeof fixture.encodedRgba !== "string") throw new GuardFailure("encoded cover buffer must be a base64 string");
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) throw new GuardFailure("cover buffer length does not match dimensions");
  } else {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new GuardFailure("cover buffer length does not match dimensions");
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
        if (bytes.length !== byteLength) throw new GuardFailure("cover buffer length does not match dimensions");
        cached = computeCoverGridBytes(bytes, width, height);
      }
      return cloneCoverGrid(cached);
    },
  };
}

function computeCoverGolden(fixture) {
  const errors = [];
  const baseline = createBaselineCoverGrid(fixture);
  let grid;
  try { grid = baseline.grid(); } catch (error) {
    throw new EngineFailure("E_FIXTURE", `cover fixture decode failed: ${error?.message ?? error}`);
  }
  validateCoverGrid(grid, "cover golden", errors);
  let canonical = null, digest = null;
  try {
    canonical = canonicalJSON(grid);
    digest = sha256Hex(canonical);
  } catch (error) {
    errors.push(`cover golden canonicalization failed: ${error?.message ?? error}`);
  }
  return { fixture, baseline, grid, canonical, digest, errors };
}

function guardedCoverCheck(candidate, golden) {
  const errors = [];
  if (!candidate || typeof candidate.grid !== "function") {
    return { pass: false, errors: ["cover candidate must expose grid()"] };
  }
  let grid;
  try { grid = candidate.grid(); } catch (error) {
    errors.push(`cover candidate grid threw: ${error?.message ?? error}`);
    return { pass: false, errors };
  }
  validateCoverGrid(grid, "cover candidate", errors);
  try {
    const canonical = canonicalJSON(grid);
    if (canonical !== golden.canonical) errors.push("cover candidate output does not match baseline golden");
    if (sha256Hex(canonical) !== golden.digest) errors.push("cover candidate digest does not match baseline golden");
  } catch (error) {
    errors.push(`cover candidate output canonicalization failed: ${error?.message ?? error}`);
  }
  try {
    if (Array.isArray(grid) && grid[0] && Array.isArray(grid[0].rgba)) {
      grid[0].rgba[0] = (grid[0].rgba[0] + 1) % 256;
      grid[0].row = 99;
    }
    try { grid.push({ row: 0, col: 0, rgba: [0, 0, 0, 0] }); } catch {}
    const again = candidate.grid();
    const secondErrors = [];
    validateCoverGrid(again, "cover candidate second pass", secondErrors);
    for (const message of secondErrors) errors.push(message);
    if (canonicalJSON(again) !== golden.canonical) errors.push("cover grid cache is corrupted by caller mutation");
  } catch (error) {
    errors.push(`cover mutation guard failed: ${error?.message ?? error}`);
  }
  return { pass: errors.length === 0, errors };
}

function foldCoverGrid(state, grid) {
  if (!Array.isArray(grid)) { fpMix(state, 0x4552); return; }
  fpMix(state, 0x4347);
  fpFoldField(state, grid.length);
  for (let i = 0; i < grid.length; i += 1) {
    const cell = grid[i];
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

function runCoverBlock(sampler, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const grid = sampler.grid();
    foldCoverGrid(state, grid);
  }
  return fingerprintHex(state);
}

// ---------------------------------------------------------------- palette extraction

function computePaletteBytes(bytes, width, height) {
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
  const top = entries.slice(0, PALETTE_K);
  return top.map(({ key, count }) => ({
    rgba: [(key >>> 24) & 255, (key >>> 16) & 255, (key >>> 8) & 255, key & 255],
    count,
  }));
}

function paletteKey(entry) {
  const rgba = entry.rgba;
  return ((rgba[0] << 24) | (rgba[1] << 16) | (rgba[2] << 8) | rgba[3]) >>> 0;
}

function clonePalette(entries) {
  const out = new Array(entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    out[i] = { rgba: entry.rgba.slice(), count: entry.count };
  }
  return out;
}

function validatePalette(entries, where, errors, maxPixels) {
  if (!Array.isArray(entries)) { errors.push(`${where}: palette must be an array`); return false; }
  try { canonicalJSON(entries); } catch (error) { errors.push(`${where}: ${error?.message ?? error}`); return false; }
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
    if (!isPlainObject(entry)) { errors.push(`${where}: palette[${i}] must be a plain object`); ok = false; continue; }
    const keys = Object.keys(entry).sort().join(",");
    if (keys !== "count,rgba") { errors.push(`${where}: palette[${i}] keys must be count,rgba`); ok = false; continue; }
    const rgba = entry.rgba;
    if (!Array.isArray(rgba) || rgba.length !== 4 || rgba.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
      errors.push(`${where}: palette[${i}].rgba must be 4 bytes`); ok = false; continue;
    }
    if (!Number.isInteger(entry.count) || entry.count <= 0) {
      errors.push(`${where}: palette[${i}].count must be a positive integer`); ok = false; continue;
    }
    const key = paletteKey(entry);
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

function createBaselinePalette(fixture) {
  return {
    palette() {
      const bytes = decodeRgbaSource(fixture);
      return computePaletteBytes(bytes, fixture.width, fixture.height);
    },
  };
}

function createPaletteSampler(fixture) {
  const width = fixture.width, height = fixture.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new GuardFailure("cover dimensions must be positive integers");
  }
  if (width * height > PIXEL_MAX_PIXELS) throw new GuardFailure("cover buffer exceeds the size cap");
  const byteLength = width * height * 4;
  const hasEncoded = fixture.encodedRgba !== null && fixture.encodedRgba !== undefined;
  let text = null;
  let raw = null;
  if (hasEncoded) {
    if (typeof fixture.encodedRgba !== "string") throw new GuardFailure("encoded cover buffer must be a base64 string");
    text = fixture.encodedRgba;
    if (text.length !== Math.ceil(byteLength / 3) * 4) throw new GuardFailure("cover buffer length does not match dimensions");
  } else {
    raw = fixture.rgba;
    const length = raw && typeof raw === "object" && Number.isInteger(raw.length) ? raw.length : -1;
    if (length !== byteLength) throw new GuardFailure("cover buffer length does not match dimensions");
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
        if (bytes.length !== byteLength) throw new GuardFailure("cover buffer length does not match dimensions");
        cached = computePaletteBytes(bytes, width, height);
      }
      return clonePalette(cached);
    },
  };
}

function computePaletteGolden(fixture) {
  const errors = [];
  const baseline = createBaselinePalette(fixture);
  let entries;
  try { entries = baseline.palette(); } catch (error) {
    throw new EngineFailure("E_FIXTURE", `palette fixture decode failed: ${error?.message ?? error}`);
  }
  validatePalette(entries, "palette golden", errors, fixture.width * fixture.height);
  let canonical = null, digest = null;
  try {
    canonical = canonicalJSON(entries);
    digest = sha256Hex(canonical);
  } catch (error) {
    errors.push(`palette golden canonicalization failed: ${error?.message ?? error}`);
  }
  return { fixture, baseline, entries, canonical, digest, errors };
}

function guardedPaletteCheck(candidate, golden) {
  const errors = [];
  if (!candidate || typeof candidate.palette !== "function") {
    return { pass: false, errors: ["palette candidate must expose palette()"] };
  }
  let entries;
  try { entries = candidate.palette(); } catch (error) {
    errors.push(`palette candidate palette threw: ${error?.message ?? error}`);
    return { pass: false, errors };
  }
  validatePalette(entries, "palette candidate", errors, golden.fixture.width * golden.fixture.height);
  try {
    const canonical = canonicalJSON(entries);
    if (canonical !== golden.canonical) errors.push("palette candidate output does not match baseline golden");
    if (sha256Hex(canonical) !== golden.digest) errors.push("palette candidate digest does not match baseline golden");
  } catch (error) {
    errors.push(`palette candidate output canonicalization failed: ${error?.message ?? error}`);
  }
  try {
    if (Array.isArray(entries) && entries[0]) {
      if (Array.isArray(entries[0].rgba)) entries[0].rgba[0] = (entries[0].rgba[0] + 1) % 256;
      entries[0].count = 1;
    }
    try { entries.push({ rgba: [0, 0, 0, 0], count: 1 }); } catch {}
    const again = candidate.palette();
    const secondErrors = [];
    validatePalette(again, "palette candidate second pass", secondErrors, golden.fixture.width * golden.fixture.height);
    for (const message of secondErrors) errors.push(message);
    if (canonicalJSON(again) !== golden.canonical) errors.push("palette cache is corrupted by caller mutation");
  } catch (error) {
    errors.push(`palette mutation guard failed: ${error?.message ?? error}`);
  }
  return { pass: errors.length === 0, errors };
}

function foldPalette(state, entries) {
  if (!Array.isArray(entries)) { fpMix(state, 0x4552); return; }
  fpMix(state, 0x5041);
  fpFoldField(state, entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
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

function runPaletteBlock(sampler, operations) {
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
  for (let i = 0; i < operations; i += 1) {
    const entries = sampler.palette();
    foldPalette(state, entries);
  }
  return fingerprintHex(state);
}

// ---------------------------------------------------------------- clock + metrics

function defaultNow() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function createClock(nowOption) {
  const source = nowOption === undefined ? defaultNow : nowOption;
  if (typeof source !== "function") throw new EngineFailure("E_ARGUMENT", "now must be a function");
  let last = null;
  function read() {
    let value;
    try { value = source(); } catch (error) {
      throw new EngineFailure("E_CLOCK", `clock threw: ${error?.message ?? error}`);
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new EngineFailure("E_CLOCK", "clock returned a non-finite value");
    }
    if (Object.is(value, -0)) throw new EngineFailure("E_CLOCK", "clock returned negative zero");
    if (value < 0) throw new EngineFailure("E_CLOCK", "clock returned a negative value");
    if (last !== null && value < last) throw new EngineFailure("E_CLOCK", "clock moved backwards");
    last = value;
    return value;
  }
  return { read, timestamp: () => timestampNow() };
}

function timestampNow() {
  if (typeof Date !== "undefined" && typeof Date.now === "function") {
    const value = Date.now();
    if (isFiniteNumber(value) && value >= 0 && !Object.is(value, -0)) return value;
  }
  return 0;
}

function validateDuration(duration, label = "duration") {
  if (typeof duration !== "number" || !Number.isFinite(duration)) {
    throw new EngineFailure("E_METRIC", `${label} is non-finite`);
  }
  if (Object.is(duration, -0)) throw new EngineFailure("E_METRIC", `${label} is negative zero`);
  if (duration < 0) throw new EngineFailure("E_METRIC", `${label} is negative`);
  if (duration === 0) throw new EngineFailure("E_METRIC", `${label} is zero (clock resolution too coarse or clock tampered)`);
  return duration;
}

function validateMetric(label, value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new EngineFailure("E_METRIC", `${label} is non-finite`);
  }
  if (Object.is(value, -0)) throw new EngineFailure("E_METRIC", `${label} is negative zero`);
  if (value <= 0) throw new EngineFailure("E_METRIC", `${label} must be positive`);
  return value;
}

function median(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new EngineFailure("E_METRIC", "no timing samples collected");
  }
  for (const sample of samples) validateDuration(sample, "timing sample");
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const value = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return validateDuration(value, "median duration");
}

function measureBlocksOnly(block, expectedFp, label, clock) {
  block(); // warmup
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    const t0 = clock.read();
    let fp;
    try { fp = block(); } catch (error) {
      throw new EngineFailure("E_BASELINE", `${label} block threw: ${error?.message ?? error}`);
    }
    const t1 = clock.read();
    const dt = validateDuration(t1 - t0, `${label} duration`);
    if (fp !== expectedFp) {
      const code = label === "baseline" ? "E_TAMPER" : "E_GUARD";
      throw new EngineFailure(code, `${label} timed output fingerprint mismatch`);
    }
    samples.push(dt);
  }
  return validateMetric(`${label}_ms`, median(samples));
}

function evaluateColorRound({ base, candidate, makeCandidate, corpus, golden, workloadTexts, iterations, clock, roundNo }) {
  const freshCandidate = typeof makeCandidate === "function" ? makeCandidate : () => candidate;
  const guard = guardedColorCheck(base, candidate, corpus, golden);
  const guardErrors = guard.errors.slice();
  let baseline_ms = null;
  let candidate_ms = null;
  let kept = false;
  let reason = "guard_failed";
  let expectedFp = null;
  try {
    expectedFp = runColorBlock(base, workloadTexts, iterations);
  } catch (error) {
    throw new EngineFailure("E_BASELINE", `baseline workload threw: ${error?.message ?? error}`);
  }
  if (guardErrors.length === 0) {
    try { runColorBlock(base, workloadTexts, iterations); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline warmup threw: ${error?.message ?? error}`);
    }
    try { runColorBlock(freshCandidate(), workloadTexts, iterations); } catch (error) {
      guardErrors.push(`candidate warmup threw: ${error?.message ?? error}`);
    }
  }
  if (guardErrors.length === 0) {
    let rejected = false;
    const baselineSamples = [];
    const candidateSamples = [];
    const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
    for (const sequence of sequences) {
      if (rejected) break;
      for (const side of sequence) {
        const t0 = clock.read();
        let fp;
        if (side === "baseline") {
          try { fp = runColorBlock(base, workloadTexts, iterations); } catch (error) {
            throw new EngineFailure("E_BASELINE", `baseline timed block threw: ${error?.message ?? error}`);
          }
        } else {
          try { fp = runColorBlock(freshCandidate(), workloadTexts, iterations); } catch (error) {
            guardErrors.push(`candidate timed block threw: ${error?.message ?? error}`);
            rejected = true;
            break;
          }
        }
        const t1 = clock.read();
        const dt = validateDuration(t1 - t0, `${side} duration`);
        if (fp !== expectedFp) {
          if (side === "candidate") {
            guardErrors.push("timed block output fingerprint mismatch");
            rejected = true;
            break;
          }
          throw new EngineFailure("E_TAMPER", "baseline timed output fingerprint mismatch");
        }
        (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
      }
    }
    if (!rejected && guardErrors.length === 0) {
      baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
      candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
      if (candidate_ms < baseline_ms * (1 - NOISE_MARGIN)) {
        kept = true;
        reason = "kept";
      } else {
        kept = false;
        reason = "no_improvement";
      }
    }
  }
  if (baseline_ms === null) {
    baseline_ms = measureBlocksOnly(
      () => runColorBlock(base, workloadTexts, iterations), expectedFp, "baseline", clock
    );
    reason = guardErrors.length > 0 ? "guard_failed" : "no_improvement";
  }
  const guardPass = guardErrors.length === 0 && (reason === "kept" || reason === "no_improvement");
  const best_ms = kept ? candidate_ms : baseline_ms;
  const entry = {
    round: roundNo,
    target: "color",
    candidate: "color-memo-v1",
    baseline_ms,
    best_ms,
    candidate_ms,
    guard_pass: guardPass,
    guard_errors: boundErrorList(guardErrors),
    kept,
    reason,
    timestamp: timestampNow(),
  };
  return { entry, baseline_ms, candidate_ms, best_ms, guard_pass: guardPass, guard_errors: guardErrors, kept, reason };
}

function evaluatePixelRound({ golden, candidate, makeCandidate, iterations, clock, roundNo, candidateName = "pixel-cache-v1" }) {
  const fixture = golden.fixture;
  const baseline = golden.baseline;
  const points = fixture.points;
  // Mirror the host driver: fast samplers stay above timer noise with at least 64 ops per block.
  const pixelIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const freshCandidate = typeof makeCandidate === "function" ? makeCandidate : () => candidate;
  const guard = guardedPixelCheck(candidate, golden);
  const guardErrors = guard.errors.slice();
  let baseline_ms = null;
  let candidate_ms = null;
  let kept = false;
  let reason = "guard_failed";
  let expectedFp = null;
  try {
    expectedFp = runPixelBlock(baseline, points, pixelIterations);
  } catch (error) {
    throw new EngineFailure("E_BASELINE", `baseline pixel workload threw: ${error?.message ?? error}`);
  }
  if (guardErrors.length === 0) {
    try { runPixelBlock(baseline, points, pixelIterations); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline pixel warmup threw: ${error?.message ?? error}`);
    }
    try { runPixelBlock(freshCandidate(), points, pixelIterations); } catch (error) {
      guardErrors.push(`candidate pixel warmup threw: ${error?.message ?? error}`);
    }
  }
  if (guardErrors.length === 0) {
    let rejected = false;
    const baselineSamples = [];
    const candidateSamples = [];
    const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
    for (const sequence of sequences) {
      if (rejected) break;
      for (const side of sequence) {
        let sampler;
        try {
          sampler = side === "baseline" ? baseline : freshCandidate();
        } catch (error) {
          if (side === "baseline") {
            throw new EngineFailure("E_BASELINE", `baseline pixel timed block threw: ${error?.message ?? error}`);
          }
          guardErrors.push(`candidate pixel timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t0 = clock.read();
        let fp;
        try {
          fp = runPixelBlock(sampler, points, pixelIterations);
        } catch (error) {
          if (side === "baseline") {
            throw new EngineFailure("E_BASELINE", `baseline pixel timed block threw: ${error?.message ?? error}`);
          }
          guardErrors.push(`candidate pixel timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t1 = clock.read();
        const dt = validateDuration(t1 - t0, `${side} pixel duration`);
        if (fp !== expectedFp) {
          if (side === "candidate") {
            guardErrors.push("timed block output fingerprint mismatch");
            rejected = true;
            break;
          }
          throw new EngineFailure("E_TAMPER", "baseline pixel timed output fingerprint mismatch");
        }
        (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
      }
    }
    if (!rejected && guardErrors.length === 0) {
      baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
      candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
      if (candidate_ms < baseline_ms * (1 - NOISE_MARGIN)) {
        kept = true;
        reason = "kept";
      } else {
        kept = false;
        reason = "no_improvement";
      }
    }
  }
  if (baseline_ms === null) {
    baseline_ms = measureBlocksOnly(
      () => runPixelBlock(baseline, points, pixelIterations), expectedFp, "baseline", clock
    );
    reason = guardErrors.length > 0 ? "guard_failed" : "no_improvement";
  }
  const guardPass = guardErrors.length === 0 && (reason === "kept" || reason === "no_improvement");
  const best_ms = kept ? candidate_ms : baseline_ms;
  const entry = {
    round: roundNo,
    target: "pixel",
    candidate: candidateName,
    baseline_ms,
    best_ms,
    candidate_ms,
    guard_pass: guardPass,
    guard_errors: boundErrorList(guardErrors),
    kept,
    reason,
    timestamp: timestampNow(),
  };
  return { entry, baseline_ms, candidate_ms, best_ms, guard_pass: guardPass, guard_errors: guardErrors, kept, reason };
}

function evaluateCoverRound({ golden, candidate, makeCandidate, iterations, clock, roundNo, candidateName = "cover-grid-v1" }) {
  const coverIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const freshCandidate = typeof makeCandidate === "function" ? makeCandidate : () => candidate;
  const guard = guardedCoverCheck(candidate, golden);
  const guardErrors = guard.errors.slice();
  let baseline_ms = null;
  let candidate_ms = null;
  let kept = false;
  let reason = "guard_failed";
  let expectedFp = null;
  try {
    expectedFp = runCoverBlock(golden.baseline, coverIterations);
  } catch (error) {
    throw new EngineFailure("E_BASELINE", `baseline cover workload threw: ${error?.message ?? error}`);
  }
  if (guardErrors.length === 0) {
    try { runCoverBlock(golden.baseline, coverIterations); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline cover warmup threw: ${error?.message ?? error}`);
    }
    try { runCoverBlock(freshCandidate(), coverIterations); } catch (error) {
      guardErrors.push(`candidate cover warmup threw: ${error?.message ?? error}`);
    }
  }
  if (guardErrors.length === 0) {
    let rejected = false;
    const baselineSamples = [];
    const candidateSamples = [];
    const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
    for (const sequence of sequences) {
      if (rejected) break;
      for (const side of sequence) {
        let sampler;
        try {
          sampler = side === "baseline" ? golden.baseline : freshCandidate();
        } catch (error) {
          if (side === "baseline") throw new EngineFailure("E_BASELINE", `baseline cover timed block threw: ${error?.message ?? error}`);
          guardErrors.push(`candidate cover timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t0 = clock.read();
        let fp;
        try {
          fp = runCoverBlock(sampler, coverIterations);
        } catch (error) {
          if (side === "baseline") throw new EngineFailure("E_BASELINE", `baseline cover timed block threw: ${error?.message ?? error}`);
          guardErrors.push(`candidate cover timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t1 = clock.read();
        const dt = validateDuration(t1 - t0, `${side} cover duration`);
        if (fp !== expectedFp) {
          if (side === "candidate") {
            guardErrors.push("timed block output fingerprint mismatch");
            rejected = true;
            break;
          }
          throw new EngineFailure("E_TAMPER", "baseline cover timed output fingerprint mismatch");
        }
        (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
      }
    }
    if (!rejected && guardErrors.length === 0) {
      baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
      candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
      if (candidate_ms < baseline_ms * (1 - NOISE_MARGIN)) {
        kept = true;
        reason = "kept";
      } else {
        kept = false;
        reason = "no_improvement";
      }
    }
  }
  if (baseline_ms === null) {
    baseline_ms = measureBlocksOnly(
      () => runCoverBlock(golden.baseline, coverIterations), expectedFp, "baseline", clock
    );
    reason = guardErrors.length > 0 ? "guard_failed" : "no_improvement";
  }
  const guardPass = guardErrors.length === 0 && (reason === "kept" || reason === "no_improvement");
  const best_ms = kept ? candidate_ms : baseline_ms;
  const entry = {
    round: roundNo,
    target: "cover",
    candidate: candidateName,
    baseline_ms,
    best_ms,
    candidate_ms,
    guard_pass: guardPass,
    guard_errors: boundErrorList(guardErrors),
    kept,
    reason,
    timestamp: timestampNow(),
  };
  return { entry, baseline_ms, candidate_ms, best_ms, guard_pass: guardPass, guard_errors: guardErrors, kept, reason };
}

function evaluatePaletteRound({ golden, candidate, makeCandidate, iterations, clock, roundNo, candidateName = "palette-extract-v1" }) {
  const paletteIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const freshCandidate = typeof makeCandidate === "function" ? makeCandidate : () => candidate;
  const guard = guardedPaletteCheck(candidate, golden);
  const guardErrors = guard.errors.slice();
  let baseline_ms = null;
  let candidate_ms = null;
  let kept = false;
  let reason = "guard_failed";
  let expectedFp = null;
  try {
    expectedFp = runPaletteBlock(golden.baseline, paletteIterations);
  } catch (error) {
    throw new EngineFailure("E_BASELINE", `baseline palette workload threw: ${error?.message ?? error}`);
  }
  if (guardErrors.length === 0) {
    try { runPaletteBlock(golden.baseline, paletteIterations); } catch (error) {
      throw new EngineFailure("E_BASELINE", `baseline palette warmup threw: ${error?.message ?? error}`);
    }
    try { runPaletteBlock(freshCandidate(), paletteIterations); } catch (error) {
      guardErrors.push(`candidate palette warmup threw: ${error?.message ?? error}`);
    }
  }
  if (guardErrors.length === 0) {
    let rejected = false;
    const baselineSamples = [];
    const candidateSamples = [];
    const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
    for (const sequence of sequences) {
      if (rejected) break;
      for (const side of sequence) {
        let sampler;
        try {
          sampler = side === "baseline" ? golden.baseline : freshCandidate();
        } catch (error) {
          if (side === "baseline") throw new EngineFailure("E_BASELINE", `baseline palette timed block threw: ${error?.message ?? error}`);
          guardErrors.push(`candidate palette timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t0 = clock.read();
        let fp;
        try {
          fp = runPaletteBlock(sampler, paletteIterations);
        } catch (error) {
          if (side === "baseline") throw new EngineFailure("E_BASELINE", `baseline palette timed block threw: ${error?.message ?? error}`);
          guardErrors.push(`candidate palette timed block threw: ${error?.message ?? error}`);
          rejected = true;
          break;
        }
        const t1 = clock.read();
        const dt = validateDuration(t1 - t0, `${side} palette duration`);
        if (fp !== expectedFp) {
          if (side === "candidate") {
            guardErrors.push("timed block output fingerprint mismatch");
            rejected = true;
            break;
          }
          throw new EngineFailure("E_TAMPER", "baseline palette timed output fingerprint mismatch");
        }
        (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
      }
    }
    if (!rejected && guardErrors.length === 0) {
      baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
      candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
      if (candidate_ms < baseline_ms * (1 - NOISE_MARGIN)) {
        kept = true;
        reason = "kept";
      } else {
        kept = false;
        reason = "no_improvement";
      }
    }
  }
  if (baseline_ms === null) {
    baseline_ms = measureBlocksOnly(
      () => runPaletteBlock(golden.baseline, paletteIterations), expectedFp, "baseline", clock
    );
    reason = guardErrors.length > 0 ? "guard_failed" : "no_improvement";
  }
  const guardPass = guardErrors.length === 0 && (reason === "kept" || reason === "no_improvement");
  const best_ms = kept ? candidate_ms : baseline_ms;
  const entry = {
    round: roundNo,
    target: "palette",
    candidate: candidateName,
    baseline_ms,
    best_ms,
    candidate_ms,
    guard_pass: guardPass,
    guard_errors: boundErrorList(guardErrors),
    kept,
    reason,
    timestamp: timestampNow(),
  };
  return { entry, baseline_ms, candidate_ms, best_ms, guard_pass: guardPass, guard_errors: guardErrors, kept, reason };
}

// ---------------------------------------------------------------- history + public API

function validateHistoryCoherence(entry, index, candidateMs) {
  const where = `history[${index}]`;
  if (entry.reason !== "kept" && entry.reason !== "no_improvement" && entry.reason !== "guard_failed") {
    throw new EngineFailure("E_HISTORY", `${where}.reason must be kept, no_improvement or guard_failed`);
  }
  if (entry.guard_pass !== (entry.reason !== "guard_failed")) {
    throw new EngineFailure("E_HISTORY", `${where}.guard_pass must match reason ${entry.reason}`);
  }
  if (entry.kept !== (entry.reason === "kept")) {
    throw new EngineFailure("E_HISTORY", `${where}.kept must match reason ${entry.reason}`);
  }
  const threshold = entry.baseline_ms * (1 - NOISE_MARGIN);
  if (entry.reason === "kept") {
    if (candidateMs === null) throw new EngineFailure("E_HISTORY", `${where}.candidate_ms is required when kept`);
    if (entry.best_ms !== candidateMs) throw new EngineFailure("E_HISTORY", `${where}.best_ms must equal candidate_ms when kept`);
    if (!(candidateMs < threshold)) throw new EngineFailure("E_HISTORY", `${where}.kept violates the 5% keep rule`);
  } else if (entry.reason === "no_improvement") {
    if (candidateMs === null) throw new EngineFailure("E_HISTORY", `${where}.candidate_ms is required for no_improvement`);
    if (entry.best_ms !== entry.baseline_ms) throw new EngineFailure("E_HISTORY", `${where}.best_ms must equal baseline_ms for no_improvement`);
    if (!(candidateMs >= threshold)) throw new EngineFailure("E_HISTORY", `${where}.no_improvement violates the 5% keep rule`);
  } else if (entry.best_ms !== entry.baseline_ms) {
    throw new EngineFailure("E_HISTORY", `${where}.best_ms must equal baseline_ms when guard_failed`);
  }
}

function sanitizeHistory(history) {
  if (history === undefined || history === null) return [];
  if (!Array.isArray(history)) throw new EngineFailure("E_HISTORY", "history must be an array");
  const out = [];
  for (let i = 0; i < history.length; i += 1) {
    const entry = history[i];
    if (!isPlainObject(entry)) throw new EngineFailure("E_HISTORY", `history[${i}] must be an object`);
    if (!Number.isInteger(entry.round) || entry.round < 1) throw new EngineFailure("E_HISTORY", `history[${i}].round must be a positive integer`);
    if (entry.target !== "color" && entry.target !== "pixel" && entry.target !== "cover" && entry.target !== "palette") {
      throw new EngineFailure("E_HISTORY", `history[${i}].target must be color, pixel, cover or palette`);
    }
    if (typeof entry.candidate !== "string" || entry.candidate.length === 0) throw new EngineFailure("E_HISTORY", `history[${i}].candidate must be a string`);
    try {
      validateMetric(`history[${i}].baseline_ms`, entry.baseline_ms);
      validateMetric(`history[${i}].best_ms`, entry.best_ms);
      if (entry.candidate_ms !== undefined && entry.candidate_ms !== null) {
        validateMetric(`history[${i}].candidate_ms`, entry.candidate_ms);
      }
    } catch {
      throw new EngineFailure("E_HISTORY", `history[${i}] contains a non-finite, non-positive or negative-zero timing value`);
    }
    if (typeof entry.guard_pass !== "boolean") throw new EngineFailure("E_HISTORY", `history[${i}].guard_pass must be boolean`);
    if (!Array.isArray(entry.guard_errors) || entry.guard_errors.some((value) => typeof value !== "string")) {
      throw new EngineFailure("E_HISTORY", `history[${i}].guard_errors must be an array of strings`);
    }
    if (typeof entry.kept !== "boolean") throw new EngineFailure("E_HISTORY", `history[${i}].kept must be boolean`);
    if (typeof entry.reason !== "string") throw new EngineFailure("E_HISTORY", `history[${i}].reason must be a string`);
    if (!isFiniteNumber(entry.timestamp) || entry.timestamp < 0 || Object.is(entry.timestamp, -0)) {
      throw new EngineFailure("E_HISTORY", `history[${i}].timestamp must be a finite non-negative number`);
    }
    validateHistoryCoherence(entry, i, entry.candidate_ms ?? null);
    out.push({
      round: entry.round,
      target: entry.target,
      candidate: entry.candidate,
      baseline_ms: entry.baseline_ms,
      best_ms: entry.best_ms,
      candidate_ms: entry.candidate_ms ?? null,
      guard_pass: entry.guard_pass,
      guard_errors: entry.guard_errors.slice(),
      kept: entry.kept,
      reason: entry.reason,
      timestamp: entry.timestamp,
    });
  }
  return out.slice(-MAX_HISTORY);
}

function failResult(code, message, history) {
  return {
    ok: false,
    schema: SCHEMA,
    error: { code, message },
    baseline: null,
    best: null,
    rounds: [],
    history: Array.isArray(history) ? history : [],
    summary: { kept: 0, rejected: 0, guardFailures: 0, baseline_ms: null, best_ms: null, speedup: null },
  };
}

export function listStrategies(options) {
  const extended = isPlainObject(options) && options.extended === true;
  const source = extended ? STRATEGIES : STRATEGIES.slice(0, BASE_STRATEGY_COUNT);
  return source.map((strategy) => ({ ...strategy }));
}

export async function runSelfImprove(options = {}) {
  let priorHistory = [];
  try {
    if (!isPlainObject(options)) return failResult("E_ARGUMENT", "options must be an object", []);
    const { color, fixtures, rounds, iterations, now, history } = options;
    try { requireColorApi(color, "color"); } catch (error) {
      return failResult("E_ARGUMENT", error?.message ?? String(error), []);
    }
    if (fixtures !== undefined && !isPlainObject(fixtures)) return failResult("E_FIXTURE", "fixtures must be an object", []);
    if (iterations !== undefined && (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS)) {
      return failResult("E_ARGUMENT", `iterations must be an integer 1..${MAX_ITERATIONS}`, []);
    }
    const hasExtendedFixtures = Boolean(fixtures && (fixtures.cover !== undefined || fixtures.palette !== undefined));
    const maxRounds = hasExtendedFixtures ? MAX_EXTENDED_ROUNDS : MAX_ROUNDS;
    if (rounds !== undefined && (!Number.isInteger(rounds) || rounds < 1 || rounds > maxRounds)) {
      return failResult("E_ARGUMENT", `rounds must be an integer 1..${maxRounds}`, []);
    }
    if (now !== undefined && typeof now !== "function") return failResult("E_ARGUMENT", "now must be a function", []);
    try { priorHistory = sanitizeHistory(history); } catch (error) {
      return failResult(error?.code ?? "E_HISTORY", error?.message ?? String(error), []);
    }
    const ops = iterations === undefined ? DEFAULT_ITERATIONS : iterations;
    const corpus = buildColorCorpus(fixtures);
    const golden = computeColorGolden(color, corpus);
    if (golden.errors.length > 0) {
      return failResult("E_BASELINE_GUARD", golden.errors.slice(0, 8).join("; "), priorHistory);
    }
    if (fixtures && fixtures.color && fixtures.color.goldenSha256 !== undefined) {
      const expected = fixtures.color.goldenSha256;
      if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) {
        return failResult("E_FIXTURE", "fixtures.color.goldenSha256 must be a lowercase hex SHA-256", priorHistory);
      }
      if (golden.digest !== expected) {
        return failResult("E_BASELINE_GUARD", "baseline color golden digest does not match fixtures.color.goldenSha256", priorHistory);
      }
    }
    const workloadTexts = selectColorWorkload(golden);
    if (workloadTexts.length === 0) return failResult("E_FIXTURE", "no parseable color in the corpus", priorHistory);
    let pixelGolden = null;
    if (fixtures && fixtures.pixel !== undefined) {
      const pixelFixture = normalizePixelFixture(fixtures);
      pixelGolden = computePixelGolden(pixelFixture);
      if (pixelGolden.errors.length > 0) {
        return failResult("E_BASELINE_GUARD", pixelGolden.errors.slice(0, 8).join("; "), priorHistory);
      }
      if (fixtures.pixel.goldenSha256 !== undefined) {
        const expected = fixtures.pixel.goldenSha256;
        if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) {
          return failResult("E_FIXTURE", "fixtures.pixel.goldenSha256 must be a lowercase hex SHA-256", priorHistory);
        }
        if (pixelGolden.digest !== expected) {
          return failResult("E_BASELINE_GUARD", "baseline pixel golden digest does not match fixtures.pixel.goldenSha256", priorHistory);
        }
      }
    }
    let coverGolden = null;
    if (fixtures && fixtures.cover !== undefined) {
      const coverFixture = normalizeCoverFixture(fixtures, "cover", COVER_GRID);
      coverGolden = computeCoverGolden(coverFixture);
      if (coverGolden.errors.length > 0) {
        return failResult("E_BASELINE_GUARD", coverGolden.errors.slice(0, 8).join("; "), priorHistory);
      }
      if (fixtures.cover.goldenSha256 !== undefined) {
        const expected = fixtures.cover.goldenSha256;
        if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) {
          return failResult("E_FIXTURE", "fixtures.cover.goldenSha256 must be a lowercase hex SHA-256", priorHistory);
        }
        if (coverGolden.digest !== expected) {
          return failResult("E_BASELINE_GUARD", "baseline cover golden digest does not match fixtures.cover.goldenSha256", priorHistory);
        }
      }
    }
    let paletteGolden = null;
    if (fixtures && fixtures.palette !== undefined) {
      const paletteFixture = normalizeCoverFixture(fixtures, "palette", 0);
      paletteGolden = computePaletteGolden(paletteFixture);
      if (paletteGolden.errors.length > 0) {
        return failResult("E_BASELINE_GUARD", paletteGolden.errors.slice(0, 8).join("; "), priorHistory);
      }
      if (fixtures.palette.goldenSha256 !== undefined) {
        const expected = fixtures.palette.goldenSha256;
        if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) {
          return failResult("E_FIXTURE", "fixtures.palette.goldenSha256 must be a lowercase hex SHA-256", priorHistory);
        }
        if (paletteGolden.digest !== expected) {
          return failResult("E_BASELINE_GUARD", "baseline palette golden digest does not match fixtures.palette.goldenSha256", priorHistory);
        }
      }
    }
    const eligibleStrategies = [{ target: "color", candidate: "color-memo-v1" }];
    if (pixelGolden) {
      eligibleStrategies.push({ target: "pixel", candidate: "pixel-cache-v1" });
      eligibleStrategies.push({ target: "pixel", candidate: "pixel-slice-v1" });
      eligibleStrategies.push({ target: "pixel", candidate: "pixel-sextet-v1" });
    }
    if (coverGolden) eligibleStrategies.push({ target: "cover", candidate: "cover-grid-v1" });
    if (paletteGolden) eligibleStrategies.push({ target: "palette", candidate: "palette-extract-v1" });
    const requestedRounds = rounds === undefined ? eligibleStrategies.length : rounds;
    const roundCount = Math.min(requestedRounds, eligibleStrategies.length, maxRounds);
    const clock = createClock(now);
    clock.read(); // validate the clock before measuring anything
    const newEntries = [];
    let colorBaselineMs = null;
    let colorBestMs = null;
    let colorBestStrategy = "baseline";
    let keptCount = 0;
    let rejectedCount = 0;
    let guardFailures = 0;
    for (let index = 0; index < roundCount; index += 1) {
      const strategy = eligibleStrategies[index];
      const roundNo = index + 1;
      if (strategy.target === "color") {
        const candidate = createColorMemo(color);
        const result = evaluateColorRound({
          base: color,
          candidate,
          makeCandidate: () => createColorMemo(color),
          corpus,
          golden,
          workloadTexts,
          iterations: ops,
          clock,
          roundNo,
        });
        colorBaselineMs = result.baseline_ms;
        colorBestMs = result.kept ? result.candidate_ms : result.baseline_ms;
        colorBestStrategy = result.kept ? "color-memo-v1" : "baseline";
        newEntries.push(result.entry);
        if (result.kept) keptCount += 1; else rejectedCount += 1;
        if (!result.guard_pass) guardFailures += 1;
      } else if (strategy.target === "pixel") {
        const makeSampler = strategy.candidate === "pixel-sextet-v1"
          ? () => createSextetSampler(pixelGolden.fixture)
          : strategy.candidate === "pixel-slice-v1"
            ? () => createSliceSampler(pixelGolden.fixture)
            : () => createCachedSampler(pixelGolden.fixture);
        const candidate = makeSampler();
        const result = evaluatePixelRound({
          golden: pixelGolden,
          candidate,
          makeCandidate: makeSampler,
          candidateName: strategy.candidate,
          iterations: ops,
          clock,
          roundNo,
        });
        newEntries.push(result.entry);
        if (result.kept) keptCount += 1; else rejectedCount += 1;
        if (!result.guard_pass) guardFailures += 1;
      } else if (strategy.target === "cover") {
        const candidate = createCoverGridSampler(coverGolden.fixture);
        const result = evaluateCoverRound({
          golden: coverGolden,
          candidate,
          makeCandidate: () => createCoverGridSampler(coverGolden.fixture),
          candidateName: strategy.candidate,
          iterations: ops,
          clock,
          roundNo,
        });
        newEntries.push(result.entry);
        if (result.kept) keptCount += 1; else rejectedCount += 1;
        if (!result.guard_pass) guardFailures += 1;
      } else {
        const candidate = createPaletteSampler(paletteGolden.fixture);
        const result = evaluatePaletteRound({
          golden: paletteGolden,
          candidate,
          makeCandidate: () => createPaletteSampler(paletteGolden.fixture),
          candidateName: strategy.candidate,
          iterations: ops,
          clock,
          roundNo,
        });
        newEntries.push(result.entry);
        if (result.kept) keptCount += 1; else rejectedCount += 1;
        if (!result.guard_pass) guardFailures += 1;
      }
    }
    if (colorBaselineMs === null || colorBestMs === null) {
      return failResult("E_INTERNAL", "color baseline did not run", priorHistory);
    }
    validateMetric("baseline_ms", colorBaselineMs);
    validateMetric("best_ms", colorBestMs);
    if (colorBestMs > colorBaselineMs) colorBestMs = colorBaselineMs;
    const speedup = colorBaselineMs / colorBestMs;
    validateMetric("speedup", speedup);
    const mergedHistory = priorHistory.concat(newEntries).slice(-MAX_HISTORY);
    return {
      ok: true,
      schema: SCHEMA,
      baseline: { strategy: "baseline", target: "color", ms: colorBaselineMs, iterations: ops },
      best: { strategy: colorBestStrategy, target: "color", ms: colorBestMs, iterations: ops },
      rounds: newEntries,
      history: mergedHistory,
      summary: {
        kept: keptCount,
        rejected: rejectedCount,
        guardFailures,
        baseline_ms: colorBaselineMs,
        best_ms: colorBestMs,
        speedup,
      },
    };
  } catch (error) {
    if (error instanceof EngineFailure) return failResult(error.code, error.message, priorHistory);
    if (error instanceof GuardFailure) return failResult("E_GUARD", error.message, priorHistory);
    return failResult("E_INTERNAL", error?.message ?? String(error), priorHistory);
  }
}

function boundErrorList(errors) {
  const out = [];
  for (const error of errors.slice(0, 8)) {
    const text = String(error);
    out.push(text.length > 180 ? `${text.slice(0, 179)}…` : text);
  }
  return out;
}

function syntheticClock() {
  let tick = 0;
  return () => {
    tick += 1;
    return tick;
  };
}

export async function adversarialSelfTest(options = {}) {
  const checks = [];
  const record = (id, ok, detail = "ok") => {
    const text = typeof detail === "string" ? detail : String(detail);
    checks.push({ id, ok: Boolean(ok), detail: text.length > 240 ? `${text.slice(0, 239)}…` : text });
  };
  const runCheck = async (id, fn) => {
    try {
      const result = await fn();
      if (result && typeof result === "object" && "ok" in result) {
        record(id, result.ok, result.detail ?? (result.ok ? "ok" : "failed"));
      } else {
        record(id, result === undefined ? true : Boolean(result), result === undefined ? "ok" : String(result));
      }
    } catch (error) {
      record(id, false, `threw: ${error?.message ?? error}`);
    }
  };
  try {
    if (!isPlainObject(options)) {
      record("options", false, "options must be an object");
      return { ok: false, checks };
    }
    const { color, fixtures } = options;
    try {
      requireColorApi(color, "color");
    } catch (error) {
      record("color_api", false, error?.message ?? String(error));
      return { ok: false, checks };
    }
    if (fixtures !== undefined && !isPlainObject(fixtures)) {
      record("fixtures", false, "fixtures must be an object");
      return { ok: false, checks };
    }
    let corpus, golden;
    try {
      corpus = buildColorCorpus(fixtures);
      golden = computeColorGolden(color, corpus);
    } catch (error) {
      record("baseline_golden", false, error?.message ?? String(error));
      return { ok: false, checks };
    }
    if (golden.errors.length > 0) {
      record("baseline_golden", false, golden.errors.slice(0, 3).join("; "));
      return { ok: false, checks };
    }
    if (fixtures && fixtures.color && fixtures.color.goldenSha256 !== undefined) {
      const expected = fixtures.color.goldenSha256;
      if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) {
        record("baseline_golden", false, "fixtures.color.goldenSha256 must be a lowercase hex SHA-256");
        return { ok: false, checks };
      }
      if (golden.digest !== expected) {
        record("baseline_golden", false, "baseline color golden digest does not match fixtures.color.goldenSha256");
        return { ok: false, checks };
      }
    }
    const workloadTexts = selectColorWorkload(golden);
    const tinyFixtures = {
      color: {
        colors: ["#ff0000", "rgb(0 128 255)", "notacolor"],
        rgba8: [[255, 0, 0, 255]],
      },
    };
    const tinyCorpus = buildColorCorpus(tinyFixtures);
    const tinyGolden = computeColorGolden(color, tinyCorpus);
    const pixelFixture = normalizePixelFixture(fixtures);
    const coverFixture = normalizeCoverFixture(fixtures, "cover", COVER_GRID);
    const paletteFixture = normalizeCoverFixture(fixtures, "palette", 0);

    await runCheck("strategy_catalog", () => {
      const list = listStrategies();
      const extended = listStrategies({ extended: true });
      const baseOk = Array.isArray(list) && list.length === 4 &&
        list[0].id === "color-memo-v1" && list[0].target === "color" &&
        list[1].id === "pixel-cache-v1" && list[1].target === "pixel" &&
        list[2].id === "pixel-slice-v1" && list[2].target === "pixel" &&
        list[3].id === "pixel-sextet-v1" && list[3].target === "pixel";
      const extendedOk = Array.isArray(extended) && extended.length === 6 &&
        extended[4].id === "cover-grid-v1" && extended[4].target === "cover" &&
        extended[5].id === "palette-extract-v1" && extended[5].target === "palette" &&
        extended.slice(0, 4).map((s) => s.id).join(",") === list.map((s) => s.id).join(",");
      const ok = baseOk && extendedOk &&
        extended.every((s) => Object.keys(s).sort().join(",") === "description,id,label,target") &&
        ENGINE_VERSION === "rosebutton.selfimprove.v1";
      list[0].label = "mutated";
      const fresh = listStrategies();
      return { ok: ok && fresh[0].label !== "mutated", detail: "four base + two extended frozen strategy descriptors, fresh copies per call" };
    });

    await runCheck("canonical_json_hazards", () => {
      const rejects = [
        () => canonicalJSON(NaN),
        () => canonicalJSON(Infinity),
        () => canonicalJSON(-0),
        () => canonicalJSON({ a: undefined }),
        () => canonicalJSON({ a: () => 1 }),
        () => canonicalJSON([1, , 3]),
        () => {
          const value = {};
          Object.defineProperty(value, "a", { enumerable: true, get() { throw new Error("getter"); } });
          return canonicalJSON(value);
        },
        () => {
          const cyclic = { a: 1 };
          cyclic.self = cyclic;
          return canonicalJSON(cyclic);
        },
        () => canonicalJSON(new Proxy({ a: 1 }, {})),
        () => canonicalJSON({ a: new Proxy({ b: 1 }, {}) }),
        () => canonicalJSON(new Proxy([1, 2], {})),
      ];
      const rejected = rejects.every((fn) => {
        try { fn(); return false; } catch { return true; }
      });
      let getterReads = 0;
      const sneaky = { a: 1 };
      Object.defineProperty(sneaky, "extra", {
        enumerable: true,
        configurable: true,
        get() { getterReads += 1; delete sneaky.extra; return 1; },
      });
      let sneakyRejected = false;
      try { canonicalJSON(sneaky); } catch { sneakyRejected = true; }
      const noGetterReads = getterReads === 0;
      const stable = canonicalJSON({ b: [null, "x"], a: 1 }) === '{"a":1,"b":[null,"x"]}';
      const stringNegZero = canonicalJSON("-0") === '"-0"';
      return {
        ok: rejected && stable && stringNegZero && sneakyRejected && noGetterReads,
        detail: noGetterReads
          ? "rejects NaN/Infinity/-0/undefined/function/hole/getter/cycle/Proxy without invoking getters; stable key order"
          : "self-deleting getter was invoked before rejection",
      };
    });

    await runCheck("proxy_guard_rejected", async () => {
      const proxyCore = {
        parseColor(text) {
          return new Proxy(cloneParseResult(color.parseColor(text)), {});
        },
        formatAll: color.formatAll,
        fromRgba8: color.fromRgba8,
      };
      const colorGuard = guardedColorCheck(color, proxyCore, corpus, golden);
      const colorRun = await runSelfImprove({
        color: proxyCore,
        fixtures: tinyFixtures,
        iterations: 2,
        now: syntheticClock(),
      });
      const colorOk = !colorGuard.pass && colorGuard.errors.length > 0 &&
        colorRun.ok === false && colorRun.error && colorRun.error.code === "E_BASELINE_GUARD";
      let getterReads = 0;
      const getterCore = {
        parseColor(text) {
          const result = cloneParseResult(color.parseColor(text));
          Object.defineProperty(result, "extra", {
            enumerable: true,
            configurable: true,
            get() { getterReads += 1; delete result.extra; return 1; },
          });
          return result;
        },
        formatAll: color.formatAll,
        fromRgba8: color.fromRgba8,
      };
      const getterGuard = guardedColorCheck(color, getterCore, corpus, golden);
      const getterRun = await runSelfImprove({
        color: getterCore,
        fixtures: tinyFixtures,
        iterations: 2,
        now: syntheticClock(),
      });
      const getterOk = !getterGuard.pass && getterGuard.errors.length > 0 && getterReads === 0 &&
        getterRun.ok === false && getterRun.error && getterRun.error.code === "E_BASELINE_GUARD";
      let pixelOk = true;
      if (pixelFixture) {
        const pixelGolden = computePixelGolden(pixelFixture);
        if (pixelGolden.errors.length > 0) return { ok: false, detail: pixelGolden.errors.join("; ") };
        const proxySampler = {
          sample(x, y) {
            return new Proxy(pixelGolden.baseline.sample(x, y), {});
          },
        };
        const pixelGuard = guardedPixelCheck(proxySampler, pixelGolden);
        pixelOk = !pixelGuard.pass && pixelGuard.errors.length > 0;
      }
      let coverOk = true;
      if (coverFixture) {
        const coverGolden = computeCoverGolden(coverFixture);
        if (coverGolden.errors.length > 0) return { ok: false, detail: coverGolden.errors.join("; ") };
        const sampler = createCoverGridSampler(coverFixture);
        const proxyCover = {
          grid() {
            return new Proxy(sampler.grid(), {});
          },
        };
        const coverGuard = guardedCoverCheck(proxyCover, coverGolden);
        coverOk = !coverGuard.pass && coverGuard.errors.length > 0;
      }
      let paletteOk = true;
      if (paletteFixture) {
        const paletteGolden = computePaletteGolden(paletteFixture);
        if (paletteGolden.errors.length > 0) return { ok: false, detail: paletteGolden.errors.join("; ") };
        const sampler = createPaletteSampler(paletteFixture);
        const proxyPalette = {
          palette() {
            return new Proxy(sampler.palette(), {});
          },
        };
        const paletteGuard = guardedPaletteCheck(proxyPalette, paletteGolden);
        paletteOk = !paletteGuard.pass && paletteGuard.errors.length > 0;
      }
      const ok = colorOk && pixelOk && coverOk && paletteOk && getterOk;
      return {
        ok,
        detail: ok
          ? "proxy parse result, pixel sample result, cover grid and palette entries rejected by guards and runSelfImprove; self-deleting getters rejected without invocation"
          : JSON.stringify({ colorOk, pixelOk, coverOk, paletteOk, getterOk, getterReads, colorErrors: colorGuard.errors.slice(0, 2) }),
      };
    });

    await runCheck("sha256_vectors", () => {
      const empty = sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
      const abc = sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
      const utf8 = sha256Hex("héllo…") === "5d2f3c612e39deea7c9f3aa0188ec4cf9d5d519c991a284362d38d30a59022dc";
      return { ok: empty && abc && utf8, detail: "known SHA-256 vectors + UTF-8 input" };
    });

    await runCheck("baseline_guard_passes", () => {
      const result = guardedColorCheck(color, color, corpus, golden);
      return { ok: result.pass && /^[0-9a-f]{64}$/.test(golden.digest), detail: `digest ${golden.digest.slice(0, 16)}…` };
    });

    await runCheck("color_golden_pin_enforced", async () => {
      const matching = await runSelfImprove({
        color,
        fixtures: { color: { ...tinyFixtures.color, goldenSha256: tinyGolden.digest } },
        iterations: 2,
        now: syntheticClock(),
      });
      const wrong = await runSelfImprove({
        color,
        fixtures: { color: { ...tinyFixtures.color, goldenSha256: "0".repeat(64) } },
        iterations: 2,
        now: syntheticClock(),
      });
      const malformed = await runSelfImprove({
        color,
        fixtures: { color: { ...tinyFixtures.color, goldenSha256: "not-a-digest" } },
        iterations: 2,
        now: syntheticClock(),
      });
      const ok = /^[0-9a-f]{64}$/.test(tinyGolden.digest) &&
        matching.ok === true && matching.rounds.length === 1 && matching.rounds[0].guard_pass === true &&
        wrong.ok === false && wrong.error && wrong.error.code === "E_BASELINE_GUARD" &&
        malformed.ok === false && malformed.error && malformed.error.code === "E_FIXTURE";
      return {
        ok,
        detail: ok
          ? "matching color golden pin accepted; wrong and malformed pins fail closed"
          : JSON.stringify({ matchingOk: matching.ok, matchingError: matching.error, wrong: wrong.error, malformed: malformed.error }),
      };
    });

    await runCheck("fingerprint_boundary_unambiguous", () => {
      const parsed = { ok: true, color: { space: "rgb", coordinates: [0, 0, 0], alpha: 1 }, notation: "rgb" };
      const baseRow = { id: "x", label: "ab", family: "c", familyId: "f", text: "t", inGamut: true, mapped: false };
      const shiftedRow = { ...baseRow, label: "a", family: "bc" };
      const s1 = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
      foldColorParse(s1, parsed, [baseRow]);
      const s2 = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
      foldColorParse(s2, parsed, [shiftedRow]);
      const p1 = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
      foldPixelResult(p1, { ok: true, x: 199, y: 0, rgba: [1, 2, 3, 4] });
      const p2 = { h1: 0x811c9dc5, h2: 0x9e3779b9 };
      foldPixelResult(p2, { ok: true, x: 19, y: 90, rgba: [1, 2, 3, 4] });
      const ok = fingerprintHex(s1) !== fingerprintHex(s2) && fingerprintHex(p1) !== fingerprintHex(p2);
      return { ok, detail: ok ? "length-framed fingerprints distinguish boundary-shifted labels and split coordinates" : "fingerprint ambiguity" };
    });

    const guardReject = (candidate, label) => {
      const result = guardedColorCheck(color, candidate, corpus, golden);
      const round = evaluateColorRound({
        base: color, candidate, corpus, golden, workloadTexts,
        iterations: Math.min(4, Math.max(2, workloadTexts.length)), clock: createClock(syntheticClock()), roundNo: 1,
      });
      const ok = !result.pass && result.errors.length > 0 && !round.entry.guard_pass && !round.entry.kept && round.entry.reason === "guard_failed";
      return { ok, detail: ok ? label : `expected rejection; errors=${result.errors.join("|").slice(0, 120)}` };
    };

    await runCheck("wrong_output_rejected", () => guardReject({
      parseColor: color.parseColor,
      formatAll(c) {
        const rows = color.formatAll(c);
        rows[0] = { ...rows[0], text: "#000" };
        return rows;
      },
      fromRgba8: color.fromRgba8,
    }, "tampered formatAll row rejected by guard and round"));

    await runCheck("parse_error_tamper_rejected", () => guardReject({
      parseColor(text) {
        const parsed = color.parseColor(text);
        if (parsed.ok === false) return { ok: false, error: { kind: parsed.error.kind, message: parsed.error.message + "!" } };
        return parsed;
      },
      formatAll: color.formatAll,
      fromRgba8: color.fromRgba8,
    }, "tampered parse error message rejected"));

    await runCheck("nonfinite_and_negative_zero_rejected", () => {
      let mutated = false;
      const nonfinite = {
        parseColor(text) {
          const parsed = color.parseColor(text);
          if (!mutated && parsed.ok === true) {
            mutated = true;
            return { ok: true, color: { space: parsed.color.space, coordinates: [NaN, 0, 0], alpha: 1 }, notation: parsed.notation };
          }
          return parsed;
        },
        formatAll: color.formatAll,
        fromRgba8: color.fromRgba8,
      };
      const a = guardedColorCheck(color, nonfinite, corpus, golden);
      let mutatedNeg = false;
      const negZero = {
        parseColor(text) {
          const parsed = color.parseColor(text);
          if (!mutatedNeg && parsed.ok === true) {
            mutatedNeg = true;
            return { ok: true, color: { space: parsed.color.space, coordinates: [-0, 0, 0], alpha: 1 }, notation: parsed.notation };
          }
          return parsed;
        },
        formatAll: color.formatAll,
        fromRgba8: color.fromRgba8,
      };
      const b = guardedColorCheck(color, negZero, corpus, golden);
      let metricOk = false;
      try { validateMetric("x", NaN); } catch { try { validateMetric("x", -0); } catch { metricOk = true; } }
      return { ok: !a.pass && !b.pass && metricOk, detail: "NaN coordinate, -0 coordinate and non-finite/-0 metrics fail closed" };
    });

    await runCheck("mutation_unsafe_cache_rejected", () => {
      const sharedRows = new Map();
      const naive = {
        parseColor: color.parseColor,
        formatAll(c) {
          const key = colorValueKey(c) ?? "unknown";
          if (!sharedRows.has(key)) sharedRows.set(key, color.formatAll(c));
          return sharedRows.get(key);
        },
        fromRgba8: color.fromRgba8,
      };
      return guardReject(naive, "cache returning shared mutable rows rejected");
    });

    await runCheck("stateful_timed_output_rejected", () => {
      let guardCalls = 0;
      const counter = {
        parseColor: color.parseColor,
        formatAll(c) { guardCalls += 1; return color.formatAll(c); },
        fromRgba8: color.fromRgba8,
      };
      guardedColorCheck(color, counter, corpus, golden);
      const threshold = guardCalls + 1;
      let calls = 0;
      const stateful = {
        parseColor: color.parseColor,
        formatAll(c) {
          calls += 1;
          const rows = color.formatAll(c);
          if (calls >= threshold && rows[0]) rows[0] = { ...rows[0], text: "#000" };
          return rows;
        },
        fromRgba8: color.fromRgba8,
      };
      const round = evaluateColorRound({
        base: color, candidate: stateful, corpus, golden, workloadTexts,
        iterations: 4, clock: createClock(syntheticClock()), roundNo: 1,
      });
      const ok = !round.entry.guard_pass && !round.entry.kept && round.entry.reason === "guard_failed" &&
        round.entry.guard_errors.some((e) => /fingerprint mismatch|guard/i.test(e));
      return { ok, detail: ok ? "timed block fingerprint mismatch rejected" : `expected timed rejection, got ${JSON.stringify(round.entry).slice(0, 160)}` };
    });

    await runCheck("throwing_candidate_rejected", () => guardReject({
      parseColor() { throw new Error("boom"); },
      formatAll() { throw new Error("boom"); },
      fromRgba8() { throw new Error("boom"); },
    }, "throwing candidate rejected without escaping"));

    await runCheck("guard_input_mutation_rejected", () => {
      const mutating = {
        parseColor: color.parseColor,
        formatAll(c) {
          if (c && Array.isArray(c.coordinates)) c.coordinates[0] = 0.123;
          return color.formatAll(c);
        },
        fromRgba8: color.fromRgba8,
      };
      const result = guardedColorCheck(color, mutating, corpus, golden);
      const ok = !result.pass && result.errors.some((e) => /mutated/.test(e));
      return { ok, detail: ok ? "formatAll input mutation detected" : `mutation not detected: ${result.errors.join("|")}` };
    });

    await runCheck("clock_and_metric_fail_closed", async () => {
      const nan = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 2, now: () => NaN });
      const inf = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 2, now: () => Infinity });
      const negZero = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 2, now: () => -0 });
      const throwing = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 2, now: () => { throw new Error("clock boom"); } });
      let t = 10;
      const backwards = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 2, now: () => { t -= 5; return t; } });
      const allFailClosed = [nan, inf, negZero, throwing, backwards].every((r) => r.ok === false && r.error && r.error.code === "E_CLOCK");
      let durationOk = false;
      try { validateDuration(-0, "test"); } catch { durationOk = true; }
      let zeroOk = false;
      try { validateDuration(0, "test"); } catch { zeroOk = true; }
      return { ok: allFailClosed && durationOk && zeroOk, detail: "NaN/Infinity/-0/throwing/backwards clock and -0/0 durations fail closed" };
    });

    await runCheck("history_bounded_and_validated", async () => {
      const prior = [];
      for (let i = 0; i < 100; i += 1) {
        prior.push({
          round: i + 1, target: "color", candidate: "color-memo-v1",
          baseline_ms: 2, best_ms: 2, candidate_ms: 2, guard_pass: true, guard_errors: [],
          kept: false, reason: "no_improvement", timestamp: 1700000000000 + i,
        });
      }
      const result = await runSelfImprove({
        color, fixtures: tinyFixtures, iterations: 2, now: syntheticClock(), history: prior,
      });
      const bad = await runSelfImprove({
        color, fixtures: tinyFixtures, iterations: 2, now: syntheticClock(),
        history: [{ round: 1, target: "color", candidate: "x", baseline_ms: NaN, best_ms: 1, guard_pass: true, guard_errors: [], kept: false, reason: "x", timestamp: 1 }],
      });
      const ok = result.ok === true && result.history.length === 64 && prior.length === 100 &&
        result.history[result.history.length - 1].round === 1 && bad.ok === false && bad.error.code === "E_HISTORY";
      return { ok, detail: ok ? "history merged and bounded to 64; malformed history rejected" : JSON.stringify({ ok: result.ok, len: result.history?.length, bad: bad.error }) };
    });

    await runCheck("options_and_fixtures_fail_closed", async () => {
      const badRounds = await runSelfImprove({ color, fixtures: tinyFixtures, rounds: 5 });
      const badIter = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: 0 });
      const badIterNan = await runSelfImprove({ color, fixtures: tinyFixtures, iterations: NaN });
      const badFixture = await runSelfImprove({ color, fixtures: { color: { colors: "nope" } } });
      const ok = [badRounds, badIter, badIterNan].every((r) => r.ok === false && r.error.code === "E_ARGUMENT") &&
        badFixture.ok === false && badFixture.error.code === "E_FIXTURE";
      return { ok, detail: "bad rounds/iterations/fixture rejected" };
    });

    await runCheck("pixel_guard_and_invalid_coordinates", async () => {
      if (!pixelFixture) return { ok: true, detail: "skipped: fixtures.pixel not provided" };
      const pixelGolden = computePixelGolden(pixelFixture);
      if (pixelGolden.errors.length > 0) return { ok: false, detail: pixelGolden.errors.join("; ") };
      const baselineOk = guardedPixelCheck(pixelGolden.baseline, pixelGolden).pass;
      const cached = createCachedSampler(pixelGolden.fixture);
      const cachedOk = guardedPixelCheck(cached, pixelGolden).pass;
      const slice = createSliceSampler(pixelGolden.fixture);
      const sliceOk = guardedPixelCheck(slice, pixelGolden).pass;
      const sextet = createSextetSampler(pixelGolden.fixture);
      const sextetOk = guardedPixelCheck(sextet, pixelGolden).pass;
      const invalidEquiv = pixelGolden.fixture.invalid.every((entry) => {
        const expected = pixelGolden.baseline.sample(entry.x, entry.y);
        return canonicalJSON(slice.sample(entry.x, entry.y)) === canonicalJSON(expected) &&
          canonicalJSON(sextet.sample(entry.x, entry.y)) === canonicalJSON(expected);
      });
      const firstPoint = pixelGolden.fixture.points[0];
      const mutatedSample = slice.sample(firstPoint.x, firstPoint.y);
      if (mutatedSample.ok) mutatedSample.rgba[0] = (mutatedSample.rgba[0] + 1) % 256;
      const resampled = slice.sample(firstPoint.x, firstPoint.y);
      const sliceMutationOk = resampled.ok === true && resampled.rgba.join(",") === firstPoint.rgba.join(",");
      const mutatedSextet = sextet.sample(firstPoint.x, firstPoint.y);
      if (mutatedSextet.ok) mutatedSextet.rgba[0] = (mutatedSextet.rgba[0] + 1) % 256;
      const resampledSextet = sextet.sample(firstPoint.x, firstPoint.y);
      const sextetMutationOk = resampledSextet.ok === true && resampledSextet.rgba.join(",") === firstPoint.rgba.join(",");
      const wrong = {
        sample(x, y) {
          const result = cached.sample(x, y);
          if (result.ok) result.rgba[0] = (result.rgba[0] + 1) % 256;
          return result;
        },
      };
      const wrongRejected = !guardedPixelCheck(wrong, pixelGolden).pass;
      const wrongSextet = {
        sample(x, y) {
          const result = sextet.sample(x, y);
          if (result.ok) result.rgba[0] = (result.rgba[0] + 1) % 256;
          return result;
        },
      };
      const wrongSextetRejected = !guardedPixelCheck(wrongSextet, pixelGolden).pass;
      const round = evaluatePixelRound({
        golden: pixelGolden, candidate: createCachedSampler(pixelGolden.fixture),
        candidateName: "pixel-cache-v1",
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 2,
      });
      const sliceRound = evaluatePixelRound({
        golden: pixelGolden, candidate: createSliceSampler(pixelGolden.fixture),
        makeCandidate: () => createSliceSampler(pixelGolden.fixture),
        candidateName: "pixel-slice-v1",
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 3,
      });
      const sliceRoundOk = sliceRound.entry.candidate === "pixel-slice-v1" &&
        sliceRound.entry.guard_pass === true && !sliceRound.entry.kept &&
        sliceRound.entry.reason === "no_improvement";
      const sextetRound = evaluatePixelRound({
        golden: pixelGolden, candidate: createSextetSampler(pixelGolden.fixture),
        makeCandidate: () => createSextetSampler(pixelGolden.fixture),
        candidateName: "pixel-sextet-v1",
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 4,
      });
      const sextetRoundOk = sextetRound.entry.candidate === "pixel-sextet-v1" &&
        sextetRound.entry.guard_pass === true && !sextetRound.entry.kept &&
        sextetRound.entry.reason === "no_improvement";
      const roundsTwo = await runSelfImprove({
        color, fixtures, rounds: 2, iterations: 2, now: syntheticClock(),
      });
      const roundsThree = await runSelfImprove({
        color, fixtures, rounds: 3, iterations: 2, now: syntheticClock(),
      });
      const roundsFour = await runSelfImprove({
        color, fixtures, rounds: 4, iterations: 2, now: syntheticClock(),
      });
      const roundsOk = roundsTwo.ok === true && roundsTwo.rounds.length === 2 &&
        roundsTwo.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,pixel-cache-v1" &&
        roundsThree.ok === true && roundsThree.rounds.length === 3 &&
        roundsThree.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,pixel-cache-v1,pixel-slice-v1" &&
        roundsFour.ok === true && roundsFour.rounds.length === 4 &&
        roundsFour.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,pixel-cache-v1,pixel-slice-v1,pixel-sextet-v1";
      const malformed = await runSelfImprove({
        color, fixtures: { ...fixtures, pixel: { ...fixtures.pixel, encodedRgba: "AAAA" } }, now: syntheticClock(),
      });
      const badFixtureRejected = malformed.ok === false && (malformed.error.code === "E_FIXTURE" || malformed.error.code === "E_BASELINE_GUARD");
      const emptyInvalid = await runSelfImprove({
        color, fixtures: { ...fixtures, pixel: { ...fixtures.pixel, invalid: [] } }, now: syntheticClock(),
      });
      const emptyInvalidRejected = emptyInvalid.ok === false && emptyInvalid.error.code === "E_FIXTURE";
      const ok = baselineOk && cachedOk && sliceOk && sextetOk && invalidEquiv && sliceMutationOk && sextetMutationOk &&
        wrongRejected && wrongSextetRejected &&
        round.entry.guard_pass && !round.entry.kept && round.entry.reason === "no_improvement" &&
        sliceRoundOk && sextetRoundOk && roundsOk && badFixtureRejected && emptyInvalidRejected;
      return { ok, detail: ok ? "pixel baseline/cache/slice/sextet guard, slice+sextet invalid equivalence + mutation safety, rounds 2/3/4 and malformed fixture fail closed" : JSON.stringify({ baselineOk, cachedOk, sliceOk, sextetOk, invalidEquiv, sliceMutationOk, sextetMutationOk, wrongRejected, wrongSextetRejected, reason: round.entry.reason, sliceReason: sliceRound.entry.reason, sextetReason: sextetRound.entry.reason, roundsOk, malformed: malformed.error }) };
    });

    await runCheck("pixel_bad_candidate_rejected", async () => {
      if (!pixelFixture) return { ok: true, detail: "skipped: fixtures.pixel not provided" };
      const pixelGolden = computePixelGolden(pixelFixture);
      if (pixelGolden.errors.length > 0) return { ok: false, detail: pixelGolden.errors.join("; ") };
      const sextet = createSextetSampler(pixelGolden.fixture);
      const sharedResults = new Map();
      const shared = {
        sample(x, y) {
          const key = `${String(x)},${String(y)}`;
          if (sharedResults.has(key)) return sharedResults.get(key);
          const result = pixelGolden.baseline.sample(x, y);
          sharedResults.set(key, result);
          return result;
        },
      };
      const wrongOutput = {
        sample(x, y) {
          const result = sextet.sample(x, y);
          if (result.ok) result.rgba[0] = (result.rgba[0] + 1) % 256;
          return result;
        },
      };
      const lenientInvalid = {
        sample(x, y) {
          const result = pixelGolden.baseline.sample(x, y);
          if (result.ok === false) return { ok: true, x: 0, y: 0, rgba: [0, 0, 0, 0] };
          return result;
        },
      };
      let statefulCalls = 0;
      const makeStateful = () => ({
        sample(x, y) {
          statefulCalls += 1;
          const result = sextet.sample(x, y);
          if (statefulCalls > 20 && result.ok) {
            return { ok: true, x: result.x, y: result.y, rgba: [(result.rgba[0] + 1) % 256, result.rgba[1], result.rgba[2], result.rgba[3]] };
          }
          return result;
        },
      });
      const sharedRejected = !guardedPixelCheck(shared, pixelGolden).pass;
      const wrongRejected = !guardedPixelCheck(wrongOutput, pixelGolden).pass;
      const lenientRejected = !guardedPixelCheck(lenientInvalid, pixelGolden).pass;
      const wrongRound = evaluatePixelRound({
        golden: pixelGolden, candidate: wrongOutput,
        makeCandidate: () => wrongOutput,
        candidateName: "pixel-sextet-v1",
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 4,
      });
      const statefulRound = evaluatePixelRound({
        golden: pixelGolden, candidate: makeStateful(),
        makeCandidate: makeStateful,
        candidateName: "pixel-sextet-v1",
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 4,
      });
      const ok = sharedRejected && wrongRejected && lenientRejected &&
        wrongRound.entry.guard_pass === false && wrongRound.entry.kept === false && wrongRound.entry.reason === "guard_failed" &&
        statefulRound.entry.guard_pass === false && statefulRound.entry.kept === false && statefulRound.entry.reason === "guard_failed" &&
        statefulRound.entry.guard_errors.some((error) => /fingerprint/i.test(error));
      return { ok, detail: ok ? "shared-mutable, wrong-output, lenient-invalid and stateful pixel candidates rejected fail-closed" : JSON.stringify({ sharedRejected, wrongRejected, lenientRejected, wrongReason: wrongRound.entry.reason, statefulReason: statefulRound.entry.reason, statefulErrors: statefulRound.entry.guard_errors }) };
    });

    await runCheck("cover_guard_and_bad_candidates", async () => {
      if (!coverFixture) return { ok: true, detail: "skipped: fixtures.cover not provided" };
      const coverGolden = computeCoverGolden(coverFixture);
      if (coverGolden.errors.length > 0) return { ok: false, detail: coverGolden.errors.join("; ") };
      const baselineOk = guardedCoverCheck(coverGolden.baseline, coverGolden).pass;
      const sampler = createCoverGridSampler(coverFixture);
      const samplerOk = guardedCoverCheck(sampler, coverGolden).pass;
      const wrong = {
        grid() {
          const grid = sampler.grid();
          grid[0].rgba[0] = (grid[0].rgba[0] + 1) % 256;
          return grid;
        },
      };
      const sharedMap = new Map();
      const shared = {
        grid() {
          if (!sharedMap.has("grid")) sharedMap.set("grid", coverGolden.baseline.grid());
          return sharedMap.get("grid");
        },
      };
      const wrongRejected = !guardedCoverCheck(wrong, coverGolden).pass;
      const sharedRejected = !guardedCoverCheck(shared, coverGolden).pass;
      let statefulCalls = 0;
      const makeStateful = () => ({
        grid() {
          statefulCalls += 1;
          const grid = sampler.grid();
          if (statefulCalls > 20) grid[0].rgba[0] = (grid[0].rgba[0] + 1) % 256;
          return grid;
        },
      });
      const wrongRound = evaluateCoverRound({
        golden: coverGolden, candidate: wrong, makeCandidate: () => wrong,
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 5,
      });
      const statefulRound = evaluateCoverRound({
        golden: coverGolden, candidate: makeStateful(), makeCandidate: makeStateful,
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 5,
      });
      const tinyCover = { color: tinyFixtures.color, cover: coverFixture };
      const eligible = await runSelfImprove({ color, fixtures: tinyCover, iterations: 2, now: syntheticClock() });
      const eligibleOk = eligible.ok === true && eligible.rounds.length === 2 &&
        eligible.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,cover-grid-v1" &&
        eligible.rounds[1].target === "cover" && eligible.rounds[1].guard_pass === true &&
        eligible.rounds[1].reason === "no_improvement";
      const wrongPin = await runSelfImprove({
        color,
        fixtures: { color: tinyFixtures.color, cover: { ...coverFixture, goldenSha256: "0".repeat(64) } },
        iterations: 2, now: syntheticClock(),
      });
      const pinOk = wrongPin.ok === false && wrongPin.error.code === "E_BASELINE_GUARD";
      const badFixture = await runSelfImprove({
        color,
        fixtures: { color: tinyFixtures.color, cover: { ...coverFixture, encodedRgba: "AAAA" } },
        iterations: 2, now: syntheticClock(),
      });
      const badFixtureOk = badFixture.ok === false && (badFixture.error.code === "E_FIXTURE" || badFixture.error.code === "E_BASELINE_GUARD");
      const history = await runSelfImprove({
        color,
        fixtures: tinyCover,
        iterations: 2,
        now: syntheticClock(),
        history: [{
          round: 1, target: "cover", candidate: "cover-grid-v1",
          baseline_ms: 2, best_ms: 2, candidate_ms: 2, guard_pass: true, guard_errors: [],
          kept: false, reason: "no_improvement", timestamp: 1,
        }],
      });
      const historyOk = history.ok === true && history.history.length === 3 && history.history[0].target === "cover";
      const ok = baselineOk && samplerOk && wrongRejected && sharedRejected &&
        wrongRound.entry.guard_pass === false && wrongRound.entry.kept === false &&
        statefulRound.entry.guard_pass === false && statefulRound.entry.kept === false &&
        eligibleOk && pinOk && badFixtureOk && historyOk;
      return {
        ok,
        detail: ok
          ? "cover grid baseline/memo guard, wrong/shared/stateful rejection, eligibility, golden pin, malformed fixture and history target"
          : JSON.stringify({ baselineOk, samplerOk, wrongRejected, sharedRejected, wrongReason: wrongRound.entry.reason, statefulReason: statefulRound.entry.reason, eligibleOk, pinOk, badFixtureOk, historyOk, eligibleError: eligible.error }),
      };
    });

    await runCheck("palette_guard_and_bad_candidates", async () => {
      if (!paletteFixture) return { ok: true, detail: "skipped: fixtures.palette not provided" };
      const paletteGolden = computePaletteGolden(paletteFixture);
      if (paletteGolden.errors.length > 0) return { ok: false, detail: paletteGolden.errors.join("; ") };
      const baselineOk = guardedPaletteCheck(paletteGolden.baseline, paletteGolden).pass;
      const sampler = createPaletteSampler(paletteFixture);
      const samplerOk = guardedPaletteCheck(sampler, paletteGolden).pass;
      const deterministicOk = canonicalJSON(sampler.palette()) === paletteGolden.canonical &&
        canonicalJSON(createPaletteSampler(paletteFixture).palette()) === paletteGolden.canonical;
      const wrong = {
        palette() {
          const entries = sampler.palette();
          entries[0].count += 1;
          return entries;
        },
      };
      const sharedMap = new Map();
      const shared = {
        palette() {
          if (!sharedMap.has("palette")) sharedMap.set("palette", paletteGolden.baseline.palette());
          return sharedMap.get("palette");
        },
      };
      const wrongRejected = !guardedPaletteCheck(wrong, paletteGolden).pass;
      const sharedRejected = !guardedPaletteCheck(shared, paletteGolden).pass;
      let statefulCalls = 0;
      const makeStateful = () => ({
        palette() {
          statefulCalls += 1;
          const entries = sampler.palette();
          if (statefulCalls > 20) entries[0].count += 1;
          return entries;
        },
      });
      const wrongRound = evaluatePaletteRound({
        golden: paletteGolden, candidate: wrong, makeCandidate: () => wrong,
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 6,
      });
      const statefulRound = evaluatePaletteRound({
        golden: paletteGolden, candidate: makeStateful(), makeCandidate: makeStateful,
        iterations: 2, clock: createClock(syntheticClock()), roundNo: 6,
      });
      const tinyPalette = { color: tinyFixtures.color, palette: paletteFixture };
      const eligible = await runSelfImprove({ color, fixtures: tinyPalette, iterations: 2, now: syntheticClock() });
      const eligibleOk = eligible.ok === true && eligible.rounds.length === 2 &&
        eligible.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,palette-extract-v1" &&
        eligible.rounds[1].target === "palette" && eligible.rounds[1].guard_pass === true &&
        eligible.rounds[1].reason === "no_improvement";
      const wrongPin = await runSelfImprove({
        color,
        fixtures: { color: tinyFixtures.color, palette: { ...paletteFixture, goldenSha256: "0".repeat(64) } },
        iterations: 2, now: syntheticClock(),
      });
      const pinOk = wrongPin.ok === false && wrongPin.error.code === "E_BASELINE_GUARD";
      const badFixture = await runSelfImprove({
        color,
        fixtures: { color: tinyFixtures.color, palette: { ...paletteFixture, encodedRgba: "AAAA" } },
        iterations: 2, now: syntheticClock(),
      });
      const badFixtureOk = badFixture.ok === false && (badFixture.error.code === "E_FIXTURE" || badFixture.error.code === "E_BASELINE_GUARD");
      const both = { color: tinyFixtures.color, cover: coverFixture, palette: paletteFixture };
      const roundsAll = coverFixture
        ? await runSelfImprove({ color, fixtures: both, iterations: 2, now: syntheticClock() })
        : null;
      const roundsOk = roundsAll
        ? roundsAll.ok === true && roundsAll.rounds.length === 3 &&
          roundsAll.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,cover-grid-v1,palette-extract-v1"
        : true;
      const ok = baselineOk && samplerOk && deterministicOk && wrongRejected && sharedRejected &&
        wrongRound.entry.guard_pass === false && wrongRound.entry.kept === false &&
        statefulRound.entry.guard_pass === false && statefulRound.entry.kept === false &&
        eligibleOk && pinOk && badFixtureOk && roundsOk;
      return {
        ok,
        detail: ok
          ? "palette exact-byte top-8 deterministic extraction, guard, wrong/shared/stateful rejection, eligibility, golden pin and malformed fixture"
          : JSON.stringify({ baselineOk, samplerOk, deterministicOk, wrongRejected, sharedRejected, wrongReason: wrongRound.entry.reason, statefulReason: statefulRound.entry.reason, eligibleOk, pinOk, badFixtureOk, roundsOk, eligibleError: eligible.error }),
      };
    });

    await runCheck("run_rounds_bounded", async () => {
      const result = await runSelfImprove({
        color, fixtures: tinyFixtures, rounds: 4, iterations: 2, now: syntheticClock(),
      });
      const ok = result.ok === true && result.rounds.length === 1 &&
        result.rounds.every((r) => r.guard_pass === true && r.reason === "no_improvement") &&
        result.summary.speedup === 1 && result.history.length === result.rounds.length;
      return { ok, detail: ok ? "fake equal-clock run finishes with no false keep" : JSON.stringify({ ok: result.ok, rounds: result.rounds?.length, summary: result.summary }) };
    });
  } catch (error) {
    record("selftest_internal", false, error?.message ?? String(error));
  }
  return { ok: checks.length > 0 && checks.every((check) => check.ok), checks };
}
