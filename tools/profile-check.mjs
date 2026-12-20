#!/usr/bin/env node
// tools/profile-check.mjs — strict TOML-subset parser + validator for
// rosebuttonapk omegag-referenced Android profiles (CONTRACT.md §2).
//
// Zero dependencies, Node 24 ESM. Usage:
//   node tools/profile-check.mjs profiles/android.toml [--json] [--resolve <control>] [--profile N]
// Exit codes: 0 valid, 2 invalid (typed errors in JSON), 1 unexpected I/O error.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Schema constants (CONTRACT.md §2)
// ---------------------------------------------------------------------------

export const CONTROLS = [
  "l1", "r1", "l2", "r2", "l2_full", "r2_full",
  "square", "share", "options", "cross", "circle", "triangle",
  "l3", "r3", "ps", "touchpad", "mute",
  "dpad_up", "dpad_down", "dpad_left", "dpad_right",
];

export const BUTTON_KEYS = [
  ...CONTROLS,
  ...CONTROLS.map((c) => `${c}_long`),
];

export const ANDROID_KEYS = Object.freeze({
  back: 4,
  home: 3,
  recents: 187,
  "app-switch": 187,
  enter: 66,
  escape: 111,
  del: 67,
  tab: 61,
  space: 62,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  "volume-up": 24,
  "volume-down": 25,
  "volume-mute": 164,
  power: 26,
  menu: 82,
  search: 84,
  "media-play": 126,
  "media-next": 87,
  "media-prev": 85,
  "media-pause": 127,
});

const ANDROID_KEY_ALIASES = Object.freeze({
  contextmenu: 82,
  apps: 82,
  return: 66,
  esc: 111,
  delete: 67,
  backspace: 67,
  ctrl: 113,
  control: 113,
  shift: 59,
  alt: 57,
  super: 117,
  meta: 117,
  win: 117,
});

function macroKeycode(name) {
  const lower = name.toLowerCase();
  if (Object.hasOwn(ANDROID_KEYS, lower)) return ANDROID_KEYS[lower];
  if (Object.hasOwn(ANDROID_KEY_ALIASES, lower)) return ANDROID_KEY_ALIASES[lower];
  if (lower.length === 1) {
    const code = lower.charCodeAt(0);
    if (code >= 97 && code <= 122) return 29 + (code - 97);
    if (code >= 48 && code <= 57) return 7 + (code - 48);
  }
  return null;
}

export const PROFILE_LED_MASKS = [0x04, 0x0a, 0x1b, 0x1f, 0x15];

const TOP_LEVEL_KEYS = new Set(["profiles", "long_press_ms", "profile_lightbar"]);
const LAUNCHER_NAME_RE = /^[A-Za-z0-9_-]+$/;
const AM_TOKEN_RE = /^[A-Za-z0-9_.$-]+$/;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

class TomlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function err(code, pathName, line, message) {
  return { code, path: pathName, line, message };
}

// ---------------------------------------------------------------------------
// TOML subset parser
// Supported: # comments, blank lines, top-level key = value, [table] headers,
// basic/literal strings (basic escapes \" \\ \n \t), integers, floats,
// booleans, numeric arrays (arrays of arrays for profile_lightbar).
// ---------------------------------------------------------------------------

function stripComment(line) {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inBasic) {
      if (ch === "\\") {
        i++;
      } else if (ch === '"') {
        inBasic = false;
      }
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else if (ch === '"') {
      inBasic = true;
    } else if (ch === "'") {
      inLiteral = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function skipWs(src, pos) {
  while (pos < src.length && /\s/.test(src[pos])) pos++;
  return pos;
}

function parseBasicString(src, pos) {
  let i = pos + 1;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === '"') out += '"';
      else if (next === "\\") out += "\\";
      else if (next === "n") out += "\n";
      else if (next === "t") out += "\t";
      else throw new TomlError("E_SYNTAX", `unsupported escape \\${next ?? ""} in basic string`);
      i += 2;
    } else if (ch === '"') {
      return { value: out, pos: i + 1 };
    } else {
      if (ch.charCodeAt(0) < 0x20 && ch !== "\t") {
        throw new TomlError("E_SYNTAX", "raw control character in basic string");
      }
      out += ch;
      i++;
    }
  }
  throw new TomlError("E_SYNTAX", "unterminated basic string");
}

function parseLiteralString(src, pos) {
  const end = src.indexOf("'", pos + 1);
  if (end === -1) throw new TomlError("E_SYNTAX", "unterminated literal string");
  const value = src.slice(pos + 1, end);
  if (/[\x00-\x08\x0a-\x1f]/.test(value)) {
    throw new TomlError("E_SYNTAX", "raw control character in literal string");
  }
  return { value, pos: end + 1 };
}

function parseArray(src, pos, depth = 0) {
  if (depth > 8) throw new TomlError("E_SYNTAX", "array nesting too deep");
  let i = pos + 1;
  const out = [];
  i = skipWs(src, i);
  if (src[i] === "]") return { value: out, pos: i + 1 };
  for (;;) {
    i = skipWs(src, i);
    if (i >= src.length) throw new TomlError("E_SYNTAX", "unterminated array");
    const item = parseValue(src, i, depth + 1);
    out.push(item.value);
    i = skipWs(src, item.pos);
    if (src[i] === ",") {
      i = skipWs(src, i + 1);
      if (src[i] === "]") throw new TomlError("E_SYNTAX", "trailing comma in array");
      continue;
    }
    if (src[i] === "]") return { value: out, pos: i + 1 };
    throw new TomlError("E_SYNTAX", "expected ',' or ']' in array");
  }
}

function parseValue(src, pos, depth = 0) {
  const i = skipWs(src, pos);
  if (i >= src.length) throw new TomlError("E_SYNTAX", "missing value");
  const ch = src[i];
  if (ch === '"') return parseBasicString(src, i);
  if (ch === "'") return parseLiteralString(src, i);
  if (ch === "[") return parseArray(src, i, depth);
  if (ch === "{" || ch === "}") throw new TomlError("E_SYNTAX", "inline tables are not supported");
  let end = i;
  while (end < src.length && !/[\s,\]]/.test(src[end])) end++;
  const tok = src.slice(i, end);
  if (tok === "true") return { value: true, pos: end };
  if (tok === "false") return { value: false, pos: end };
  if (/^[+-]?(?:0|[1-9]\d*)$/.test(tok)) {
    const n = Number(tok);
    if (!Number.isSafeInteger(n)) throw new TomlError("E_SYNTAX", `integer out of safe range: ${tok}`);
    return { value: n, pos: end };
  }
  if (/^[+-]?(?:0|[1-9]\d*)\.\d+(?:[eE][+-]?\d+)?$/.test(tok)) {
    return { value: Number(tok), pos: end };
  }
  throw new TomlError("E_SYNTAX", `unsupported value: ${tok}`);
}

function parseLineValue(raw) {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new TomlError("E_SYNTAX", "missing value");
  const parsed = parseValue(trimmed, 0);
  const rest = trimmed.slice(parsed.pos).trim();
  if (rest.length > 0) throw new TomlError("E_SYNTAX", `unexpected trailing text: ${rest}`);
  return parsed.value;
}

function isTableName(name) {
  if (name === "buttons") return true;
  if (/^profile_[1-4]$/.test(name)) return true;
  if (["lightbar", "rumble", "touchpad", "stick_mouse", "scroll", "gyro"].includes(name)) return true;
  if (name.startsWith("launchers.")) {
    const launcher = name.slice("launchers.".length);
    return LAUNCHER_NAME_RE.test(launcher);
  }
  return false;
}

export function parseTomlSubset(text) {
  const errors = [];
  const top = new Map();
  const tables = new Map();
  const tableOrder = [];
  let currentTable = null;
  let sawTable = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const cleaned = stripComment(lines[idx]).trim();
    if (cleaned.length === 0) continue;

    if (cleaned.startsWith("[")) {
      if (cleaned.startsWith("[[")) {
        errors.push(err("E_TABLE", "top", lineNo, "array-of-tables headers are not supported"));
        currentTable = "__invalid__";
        continue;
      }
      if (!cleaned.endsWith("]") || cleaned.indexOf("]") !== cleaned.length - 1) {
        errors.push(err("E_SYNTAX", "top", lineNo, "malformed table header"));
        currentTable = "__invalid__";
        continue;
      }
      const name = cleaned.slice(1, -1).trim();
      if (!isTableName(name)) {
        errors.push(err("E_TABLE", name || "top", lineNo, `unknown or unsupported table [${name}]`));
        currentTable = "__invalid__";
        continue;
      }
      if (tables.has(name)) {
        errors.push(err("E_DUPLICATE", name, lineNo, `duplicate table [${name}]`));
        currentTable = "__invalid__";
        continue;
      }
      currentTable = name;
      sawTable = true;
      tables.set(name, new Map());
      tableOrder.push(name);
      continue;
    }

    if (currentTable === "__invalid__") continue;
    const eq = cleaned.indexOf("=");
    if (eq === -1) {
      errors.push(err("E_SYNTAX", currentTable ?? "top", lineNo, "expected key = value"));
      continue;
    }
    const key = cleaned.slice(0, eq).trim();
    const valueText = cleaned.slice(eq + 1);
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      errors.push(err("E_SYNTAX", currentTable ?? "top", lineNo, `invalid key name: ${key}`));
      continue;
    }
    let value;
    try {
      value = parseLineValue(valueText);
    } catch (e) {
      if (e instanceof TomlError) {
        errors.push(err(e.code, currentTable ? `${currentTable}.${key}` : key, lineNo, e.message));
        continue;
      }
      throw e;
    }

    if (currentTable === null) {
      if (!TOP_LEVEL_KEYS.has(key)) {
        errors.push(err("E_KEY", key, lineNo, `unknown top-level key: ${key}`));
        continue;
      }
      if (top.has(key)) {
        errors.push(err("E_DUPLICATE", key, lineNo, `duplicate top-level key: ${key}`));
        continue;
      }
      top.set(key, { value, line: lineNo });
    } else {
      if (sawTable && TOP_LEVEL_KEYS.has(key)) {
        errors.push(err("E_ORDER", `${currentTable}.${key}`, lineNo, `top-level key ${key} must appear above the first table`));
        continue;
      }
      const table = tables.get(currentTable);
      if (table.has(key)) {
        errors.push(err("E_DUPLICATE", `${currentTable}.${key}`, lineNo, `duplicate key ${key} in [${currentTable}]`));
        continue;
      }
      table.set(key, { value, line: lineNo });
    }
  }

  return { top, tables, tableOrder, errors };
}

// ---------------------------------------------------------------------------
// Action parsing (CONTRACT.md §2 action grammar)
// ---------------------------------------------------------------------------

function actionFail(code, message) {
  return { ok: false, code, message };
}

function parseDecimal(tok) {
  if (!/^(?:0|[1-9]\d*)$/.test(tok)) return null;
  const n = Number(tok);
  if (!Number.isSafeInteger(n)) return null;
  return n;
}

function checkIntRange(tok, min, max, name) {
  const n = parseDecimal(tok);
  if (n === null) return { ok: false, code: "E_ACTION", message: `${name} must be a decimal integer` };
  if (n < min || n > max) {
    return { ok: false, code: "E_RANGE", message: `${name} ${n} out of range ${min}..${max}` };
  }
  return { ok: true, value: n };
}

// Validate a bridge command line against the CONTRACT §1 command grammar subset.
export function validateBridgeCommand(line) {
  if (typeof line !== "string" || line.length === 0) {
    return { ok: false, kind: "syntax", message: "empty bridge command" };
  }
  if (/[\r\n\0]/.test(line)) {
    return { ok: false, kind: "syntax", message: "newlines/NUL are not allowed" };
  }
  if (line !== line.trim()) {
    return { ok: false, kind: "syntax", message: "leading/trailing whitespace not allowed" };
  }
  const toks = line.split(/[ \t]+/);
  const fail = (kind, message) => ({ ok: false, kind, message });

  const intArg = (i, min, max, name) => {
    if (i >= toks.length) return { ok: false, kind: "syntax", message: `missing ${name}` };
    const r = checkIntRange(toks[i], min, max, name);
    if (!r.ok) return { ok: false, kind: r.code === "E_RANGE" ? "range" : "syntax", message: r.message };
    return { ok: true, value: r.value };
  };
  const exactArgs = (expected) => {
    if (toks.length !== expected) {
      return { ok: false, kind: "syntax", message: `expected ${expected} tokens, got ${toks.length}` };
    }
    return { ok: true };
  };

  const head = toks[0];
  if (head === "rumble") {
    if (toks.length === 2 && toks[1] === "stop") {
      return { ok: true, command: { name: "rumble", args: { stop: true } } };
    }
    if (toks.length < 4 || toks.length > 5) return fail("syntax", "rumble requires <left> <right> <duration_ms> [v1|v2]");
    const left = intArg(1, 0, 255, "left");
    if (!left.ok) return left;
    const right = intArg(2, 0, 255, "right");
    if (!right.ok) return right;
    const dur = intArg(3, 1, 65535, "duration_ms");
    if (!dur.ok) return dur;
    let version = "v2";
    if (toks.length === 5) {
      if (toks[4] !== "v1" && toks[4] !== "v2") return fail("syntax", "version must be v1 or v2");
      version = toks[4];
    }
    return { ok: true, command: { name: "rumble", args: { left: left.value, right: right.value, duration_ms: dur.value, version } } };
  }

  if (head === "trigger") {
    if (toks.length < 3) return fail("syntax", "trigger requires <l2|r2> <mode>");
    if (toks[1] !== "l2" && toks[1] !== "r2") return fail("syntax", "trigger side must be l2 or r2");
    const side = toks[1];
    const mode = toks[2];
    if (mode === "off") {
      const e = exactArgs(3);
      if (!e.ok) return e;
      return { ok: true, command: { name: "trigger", args: { side, mode } } };
    }
    if (mode === "feedback") {
      if (toks.length !== 5) return fail("syntax", "trigger feedback requires <mask> <strength>");
      const mask = intArg(3, 0, 1023, "mask");
      if (!mask.ok) return mask;
      const strength = intArg(4, 0, 7, "strength");
      if (!strength.ok) return strength;
      return { ok: true, command: { name: "trigger", args: { side, mode, mask: mask.value, strength: strength.value } } };
    }
    if (mode === "weapon") {
      if (toks.length !== 6) return fail("syntax", "trigger weapon requires <start> <end> <strength>");
      const start = intArg(3, 0, 9, "start");
      if (!start.ok) return start;
      const end = intArg(4, 0, 9, "end");
      if (!end.ok) return end;
      const strength = intArg(5, 1, 8, "strength");
      if (!strength.ok) return strength;
      return { ok: true, command: { name: "trigger", args: { side, mode, start: start.value, end: end.value, strength: strength.value } } };
    }
    if (mode === "vibration") {
      if (toks.length !== 6) return fail("syntax", "trigger vibration requires <mask> <amplitude> <frequency>");
      const mask = intArg(3, 0, 1023, "mask");
      if (!mask.ok) return mask;
      const amplitude = intArg(4, 0, 7, "amplitude");
      if (!amplitude.ok) return amplitude;
      const frequency = intArg(5, 0, 255, "frequency");
      if (!frequency.ok) return frequency;
      return { ok: true, command: { name: "trigger", args: { side, mode, mask: mask.value, amplitude: amplitude.value, frequency: frequency.value } } };
    }
    if (mode === "simple-feedback") {
      if (toks.length !== 5) return fail("syntax", "trigger simple-feedback requires <position> <strength>");
      const position = intArg(3, 0, 9, "position");
      if (!position.ok) return position;
      const strength = intArg(4, 0, 7, "strength");
      if (!strength.ok) return strength;
      return { ok: true, command: { name: "trigger", args: { side, mode, position: position.value, strength: strength.value } } };
    }
    if (mode === "simple-weapon") {
      if (toks.length !== 6) return fail("syntax", "trigger simple-weapon requires <start> <end> <strength>");
      const start = intArg(3, 0, 9, "start");
      if (!start.ok) return start;
      const end = intArg(4, 0, 9, "end");
      if (!end.ok) return end;
      const strength = intArg(5, 0, 7, "strength");
      if (!strength.ok) return strength;
      return { ok: true, command: { name: "trigger", args: { side, mode, start: start.value, end: end.value, strength: strength.value } } };
    }
    return fail("syntax", `unknown trigger mode: ${mode}`);
  }

  if (head === "lightbar") {
    if (toks.length !== 4) return fail("syntax", "lightbar requires <r> <g> <b>");
    const r = intArg(1, 0, 255, "r");
    if (!r.ok) return r;
    const g = intArg(2, 0, 255, "g");
    if (!g.ok) return g;
    const b = intArg(3, 0, 255, "b");
    if (!b.ok) return b;
    return { ok: true, command: { name: "lightbar", args: { r: r.value, g: g.value, b: b.value } } };
  }

  if (head === "player-leds") {
    if (toks.length !== 2 && toks.length !== 3) return fail("syntax", "player-leds requires <mask> [instant]");
    const mask = intArg(1, 0, 31, "mask");
    if (!mask.ok) return mask;
    let instant = false;
    if (toks.length === 3) {
      if (toks[2] !== "instant") return fail("syntax", "third token must be instant");
      instant = true;
    }
    return { ok: true, command: { name: "player-leds", args: { mask: mask.value, instant } } };
  }

  if (head === "haptic-power") {
    if (toks.length !== 2) return fail("syntax", "haptic-power requires <level>");
    const level = intArg(1, 0, 7, "level");
    if (!level.ok) return level;
    return { ok: true, command: { name: "haptic-power", args: { level: level.value } } };
  }

  if (head === "audio") {
    if (toks.length < 2) return fail("syntax", "audio requires a subcommand");
    const sub = toks[1];
    if (sub === "path") {
      if (toks.length !== 3) return fail("syntax", "audio path requires headphones|speaker");
      if (toks[2] !== "headphones" && toks[2] !== "speaker") return fail("syntax", "audio path must be headphones or speaker");
      return { ok: true, command: { name: "audio", args: { sub: "path", path: toks[2] } } };
    }
    if (sub === "speaker-volume") {
      if (toks.length !== 3) return fail("syntax", "audio speaker-volume requires <0..255>");
      const v = intArg(2, 0, 255, "speaker-volume");
      if (!v.ok) return v;
      return { ok: true, command: { name: "audio", args: { sub: "speaker-volume", value: v.value } } };
    }
    if (sub === "headphone-volume") {
      if (toks.length !== 3) return fail("syntax", "audio headphone-volume requires <0..127>");
      const v = intArg(2, 0, 127, "headphone-volume");
      if (!v.ok) return v;
      return { ok: true, command: { name: "audio", args: { sub: "headphone-volume", value: v.value } } };
    }
    if (sub === "preamp") {
      if (toks.length !== 3) return fail("syntax", "audio preamp requires <gain 0..7>");
      const v = intArg(2, 0, 7, "preamp");
      if (!v.ok) return v;
      return { ok: true, command: { name: "audio", args: { sub: "preamp", gain: v.value } } };
    }
    return fail("syntax", `unknown audio subcommand: ${sub}`);
  }

  if (head === "stop-all") {
    if (toks.length !== 1) return fail("syntax", "stop-all takes no arguments");
    return { ok: true, command: { name: "stop-all", args: {} } };
  }

  if (head === "mic") {
    if (toks.length !== 2) return fail("syntax", "mic requires toggle|mute|unmute");
    if (toks[1] !== "toggle" && toks[1] !== "mute" && toks[1] !== "unmute") {
      return fail("syntax", `mic action must be toggle|mute|unmute, got ${toks[1]}`);
    }
    return { ok: true, command: { name: "mic", args: { action: toks[1] } } };
  }

  return fail("syntax", `unknown bridge command: ${head}`);
}

function escapeAndroidText(text) {
  return text.replace(/ /g, "%s");
}

// The resolved `android_command` is executed through `su -c`; quote literal
// text arguments only when they contain characters a POSIX shell would treat
// specially, so simple text keeps the documented `input text hello%sworld` form.
function shellQuoteArg(arg) {
  if (/^[A-Za-z0-9_%.,:@+\/=-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function parseMacroSteps(rest) {
  if (rest.length === 0 || rest !== rest.trim()) {
    return actionFail("E_ACTION", "macro: requires steps");
  }
  const steps = [];
  let i = 0;
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i++;
    if (i >= rest.length) break;
    const ch = rest[i];
    if (ch === "+" || ch === "-") {
      i++;
      const start = i;
      while (i < rest.length && !/\s/.test(rest[i])) i++;
      const key = rest.slice(start, i);
      if (!key) return actionFail("E_ACTION", "macro: missing key after + or -");
      if (macroKeycode(key) === null) {
        return actionFail("E_ACTION", `macro: unknown Android key name: ${key}`);
      }
      steps.push({ op: ch === "+" ? "down" : "up", key });
    } else if (ch === "~") {
      i++;
      const start = i;
      while (i < rest.length && !/\s/.test(rest[i])) i++;
      const tok = rest.slice(start, i);
      if (!/^\d+$/.test(tok)) return actionFail("E_ACTION", "macro: ~N requires decimal milliseconds");
      const ms = Number(tok);
      if (ms > 5000) return actionFail("E_RANGE", `macro: wait ${ms} out of range 0..5000`);
      steps.push({ op: "wait", ms });
    } else if (ch === '"') {
      i++;
      let text = "";
      let closed = false;
      while (i < rest.length) {
        const c = rest[i];
        if (c === "\\") {
          const next = rest[i + 1];
          if (next === '"' || next === "\\") {
            text += next;
            i += 2;
          } else {
            return actionFail("E_ACTION", 'macro: only \\" and \\\\ escapes are allowed in quoted text');
          }
        } else if (c === '"') {
          i++;
          closed = true;
          break;
        } else {
          text += c;
          i++;
        }
      }
      if (!closed) return actionFail("E_ACTION", "macro: unterminated quoted text");
      if (text.length === 0) return actionFail("E_ACTION", "macro: empty quoted text");
      if (i < rest.length && !/\s/.test(rest[i])) {
        return actionFail("E_ACTION", "macro: steps must be separated by whitespace");
      }
      steps.push({ op: "text", text });
    } else {
      return actionFail("E_ACTION", `macro: invalid step starting with '${ch}'`);
    }
  }
  if (steps.length === 0) return actionFail("E_ACTION", "macro: requires at least one step");
  return { ok: true, action: { type: "macro", kind: "macro", steps } };
}

function parseAndroidAction(rest) {
  if (rest.startsWith("key:")) {
    const name = rest.slice(4);
    if (!Object.hasOwn(ANDROID_KEYS, name)) {
      return actionFail("E_ACTION", `unknown Android key name: ${name}`);
    }
    return { ok: true, action: { type: "android", kind: "key", name, keycode: ANDROID_KEYS[name] } };
  }
  if (rest.startsWith("keycode:")) {
    const tok = rest.slice(8);
    const r = checkIntRange(tok, 0, 360, "keycode");
    if (!r.ok) return actionFail(r.code, r.message);
    return { ok: true, action: { type: "android", kind: "keycode", keycode: r.value } };
  }
  if (rest.startsWith("text:")) {
    const text = rest.slice(5);
    if (text.length === 0) return actionFail("E_ACTION", "android:text literal must be non-empty");
    if (/[\r\n\0]/.test(text)) return actionFail("E_ACTION", "android:text literal must be single-line");
    return { ok: true, action: { type: "android", kind: "text", text, escaped: escapeAndroidText(text) } };
  }
  if (rest.startsWith("tap:")) {
    const parts = rest.slice(4).split(",");
    if (parts.length !== 2) return actionFail("E_ACTION", "android:tap requires <x>,<y>");
    const x = checkIntRange(parts[0], 0, 100000, "tap x");
    if (!x.ok) return actionFail(x.code, x.message);
    const y = checkIntRange(parts[1], 0, 100000, "tap y");
    if (!y.ok) return actionFail(y.code, y.message);
    return { ok: true, action: { type: "android", kind: "tap", x: x.value, y: y.value } };
  }
  if (rest.startsWith("swipe:")) {
    const parts = rest.slice(6).split(",");
    if (parts.length !== 5) return actionFail("E_ACTION", "android:swipe requires <x1>,<y1>,<x2>,<y2>,<ms>");
    const names = ["x1", "y1", "x2", "y2"];
    const vals = [];
    for (let i = 0; i < 4; i++) {
      const r = checkIntRange(parts[i], 0, 100000, `swipe ${names[i]}`);
      if (!r.ok) return actionFail(r.code, r.message);
      vals.push(r.value);
    }
    const ms = checkIntRange(parts[4], 1, 60000, "swipe ms");
    if (!ms.ok) return actionFail(ms.code, ms.message);
    return {
      ok: true,
      action: { type: "android", kind: "swipe", x1: vals[0], y1: vals[1], x2: vals[2], y2: vals[3], ms: ms.value },
    };
  }
  if (rest.startsWith("am:")) {
    const am = rest.slice(3);
    if (am !== am.trim() || am.length === 0) {
      return actionFail("E_ACTION", "android:am requires a command");
    }
    const startMatch = /^start[ \t]+-n[ \t]+([A-Za-z0-9_.$-]+)\/([A-Za-z0-9_.$-]+)$/.exec(am);
    if (startMatch) {
      return {
        ok: true,
        action: { type: "android", kind: "am-start", pkg: startMatch[1], activity: startMatch[2] },
      };
    }
    const bcastMatch = /^broadcast[ \t]+([A-Za-z0-9_.$-]+)$/.exec(am);
    if (bcastMatch) {
      return { ok: true, action: { type: "android", kind: "am-broadcast", action: bcastMatch[1] } };
    }
    if (am.startsWith("start")) {
      return actionFail("E_ACTION", "android:am:start requires -n <pkg>/<activity> with safe tokens [A-Za-z0-9_.$-]+");
    }
    if (am.startsWith("broadcast")) {
      return actionFail("E_ACTION", "android:am:broadcast requires one safe action token [A-Za-z0-9_.$-]+");
    }
    return actionFail("E_ACTION", "android:am supports only start -n <pkg>/<activity> or broadcast <action>");
  }
  return actionFail("E_ACTION", `unknown android action: android:${rest}`);
}

function parseAction(raw, opts = {}, depth = 0) {
  if (depth > 8) return actionFail("E_ACTION", "action nesting too deep");
  if (typeof raw !== "string") return actionFail("E_ACTION", "action must be a string");
  if (raw.length === 0) return { ok: true, action: { type: "unmapped" } };
  if (raw !== raw.trim()) return actionFail("E_ACTION", "action must not have leading/trailing whitespace");
  if (/[\r\n\0]/.test(raw)) return actionFail("E_ACTION", "action must be single-line");

  const launchers = opts.launchers ?? new Map();

  if (raw.startsWith("android:")) {
    const r = parseAndroidAction(raw.slice(8));
    return r.ok ? { ok: true, action: { raw, ...r.action } } : r;
  }
  if (raw.startsWith("bridge:")) {
    const command = raw.slice(7);
    const r = validateBridgeCommand(command);
    if (!r.ok) return actionFail(r.kind === "range" ? "E_RANGE" : "E_ACTION", `bridge command: ${r.message}`);
    return { ok: true, action: { raw, type: "bridge", kind: "command", command, parsed: r.command } };
  }
  if (raw.startsWith("rumble:")) {
    const parts = raw.slice(7).split(",");
    if (parts.length !== 3) return actionFail("E_ACTION", "rumble: requires <left>,<right>,<ms>");
    const left = checkIntRange(parts[0], 0, 255, "rumble left");
    if (!left.ok) return actionFail(left.code, left.message);
    const right = checkIntRange(parts[1], 0, 255, "rumble right");
    if (!right.ok) return actionFail(right.code, right.message);
    const ms = checkIntRange(parts[2], 0, 65535, "rumble ms");
    if (!ms.ok) return actionFail(ms.code, ms.message);
    return { ok: true, action: { raw, type: "rumble", kind: "rumble", left: left.value, right: right.value, ms: ms.value } };
  }
  if (raw.startsWith("profile:")) {
    const rest = raw.slice(8);
    if (rest === "next") return { ok: true, action: { raw, type: "profile", kind: "next" } };
    if (rest === "prev") return { ok: true, action: { raw, type: "profile", kind: "prev" } };
    if (/^\d+$/.test(rest)) {
      const n = Number(rest);
      if (!/^[1-5]$/.test(rest) || n < 1 || n > 5) return actionFail("E_RANGE", `profile:${rest} out of range 1..5`);
      return { ok: true, action: { raw, type: "profile", kind: "select", profile: n } };
    }
    return actionFail("E_ACTION", "profile: requires next|prev|1..5");
  }
  if (raw.startsWith("launcher:")) {
    const name = raw.slice(9);
    if (!LAUNCHER_NAME_RE.test(name)) return actionFail("E_ACTION", `invalid launcher name: ${name}`);
    const entry = launchers.get(name);
    if (!entry) return actionFail("E_LAUNCHER", `unknown launcher: ${name}`);
    if (typeof entry.text !== "string" || entry.text.length === 0) {
      return actionFail("E_LAUNCHER", `launcher ${name} has no non-empty text`);
    }
    return {
      ok: true,
      action: { raw, type: "launcher", kind: "launcher", name, text: entry.text, enter: entry.enter === true },
    };
  }
  if (raw.startsWith("text:")) {
    const text = raw.slice(5);
    if (text.length === 0) return actionFail("E_ACTION", "text: literal must be non-empty");
    return { ok: true, action: { raw, type: "text", kind: "text", text, escaped: escapeAndroidText(text) } };
  }
  if (raw.startsWith("line:")) {
    const text = raw.slice(5);
    if (text.length === 0) return actionFail("E_ACTION", "line: literal must be non-empty");
    return { ok: true, action: { raw, type: "text", kind: "line", text, escaped: escapeAndroidText(text) } };
  }
  if (raw.startsWith("hold:")) {
    const rest = raw.slice(5);
    if (rest.startsWith("mouse:")) {
      const button = rest.slice(6);
      if (!["left", "right", "middle"].includes(button)) {
        return actionFail("E_ACTION", "hold:mouse: requires left|right|middle");
      }
      return { ok: true, action: { raw, type: "hold", kind: "mouse", button } };
    }
    return actionFail("E_ACTION", "hold: supports only hold:mouse:left|right|middle in Android profiles");
  }
  if (raw.startsWith("repeat:")) {
    const innerRaw = raw.slice(7);
    if (innerRaw.length === 0) return actionFail("E_ACTION", "repeat: requires an Android action");
    const inner = parseAction(innerRaw, opts, depth + 1);
    if (!inner.ok) return actionFail(inner.code, `repeat: ${inner.message}`);
    // Runtime ActionResolver resolves text:/line:/launcher:/bare-key actions as Android
    // actions; mirror that here instead of requiring the android: prefix.
    if (!["android", "text", "launcher"].includes(inner.action.type)) {
      return actionFail("E_ACTION", "repeat: requires an Android action");
    }
    return { ok: true, action: { raw, type: "repeat", kind: "repeat", action: inner.action } };
  }
  if (raw.startsWith("seq:")) {
    const rest = raw.slice(4);
    if (rest.length === 0 || rest !== rest.trim()) return actionFail("E_ACTION", "seq: requires 2+ actions");
    const toks = rest.split(/\s+/);
    if (toks.length < 2) return actionFail("E_ACTION", "seq: requires at least 2 actions");
    const actions = [];
    for (const tok of toks) {
      if (tok.startsWith("seq:")) return actionFail("E_ACTION", "seq: cannot nest seq:");
      const inner = parseAction(tok, opts, depth + 1);
      if (!inner.ok) return actionFail(inner.code, `seq element: ${inner.message}`);
      if (inner.action.type === "seq") return actionFail("E_ACTION", "seq: cannot nest seq:");
      actions.push(inner.action);
    }
    return { ok: true, action: { raw, type: "seq", kind: "seq", actions } };
  }
  if (raw.startsWith("macro:")) {
    const r = parseMacroSteps(raw.slice(6));
    if (!r.ok) return r;
    return { ok: true, action: { raw, ...r.action } };
  }
  if (raw === "mic:toggle") {
    return { ok: true, action: { raw, type: "mic", kind: "toggle" } };
  }
  if (raw.startsWith("mouse:")) {
    const button = raw.slice(6);
    if (!["left", "right", "middle"].includes(button)) {
      return actionFail("E_ACTION", "mouse: requires left|right|middle");
    }
    return { ok: true, action: { raw, type: "mouse", kind: "click", button } };
  }
  if (Object.hasOwn(ANDROID_KEYS, raw)) {
    return { ok: true, action: { raw, type: "android", kind: "key", name: raw, keycode: ANDROID_KEYS[raw] } };
  }
  return actionFail("E_ACTION", `unknown or unsupported action: ${raw}`);
}

// ---------------------------------------------------------------------------
// Profile validation
// ---------------------------------------------------------------------------

function isInt(v) {
  return typeof v === "number" && Number.isInteger(v);
}

function isNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function tableNameForProfile(index) {
  return index === 0 ? "buttons" : `profile_${index}`;
}

// CONTRACT: `_long` cannot be `profile:`/`repeat:`/`hold:`. Check recursively so
// `seq:` wrappers cannot smuggle a forbidden action into a long press.
function forbiddenLongType(action) {
  if (!action) return null;
  if (action.type === "profile" || action.type === "repeat" || action.type === "hold") {
    return action.type;
  }
  if (action.type === "seq") {
    for (const inner of action.actions) {
      const hit = forbiddenLongType(inner);
      if (hit) return hit;
    }
  }
  return null;
}

function validateSection(tables, name, schema, errors) {
  const table = tables.get(name);
  if (!table) return {};
  const out = {};
  for (const [key, entry] of table) {
    const def = schema[key];
    if (!def) {
      errors.push(err("E_KEY", `${name}.${key}`, entry.line, `unknown key ${key} in [${name}]`));
      continue;
    }
    const v = entry.value;
    const pathName = `${name}.${key}`;
    if (def.type === "bool") {
      if (typeof v !== "boolean") {
        errors.push(err("E_TYPE", pathName, entry.line, `${key} must be a boolean`));
        continue;
      }
      out[key] = v;
    } else if (def.type === "int") {
      if (!isInt(v)) {
        errors.push(err("E_TYPE", pathName, entry.line, `${key} must be an integer`));
        continue;
      }
      if (v < def.min || v > def.max) {
        errors.push(err("E_RANGE", pathName, entry.line, `${key} ${v} out of range ${def.min}..${def.max}`));
        continue;
      }
      out[key] = v;
    } else if (def.type === "number") {
      if (!isNumber(v)) {
        errors.push(err("E_TYPE", pathName, entry.line, `${key} must be a number`));
        continue;
      }
      if (v < def.min || v > def.max) {
        errors.push(err("E_RANGE", pathName, entry.line, `${key} ${v} out of range ${def.min}..${def.max}`));
        continue;
      }
      out[key] = v;
    } else if (def.type === "string") {
      if (typeof v !== "string") {
        errors.push(err("E_TYPE", pathName, entry.line, `${key} must be a string`));
        continue;
      }
      out[key] = v;
    }
  }
  return out;
}

const SECTION_SCHEMAS = {
  lightbar: {
    r: { type: "int", min: 0, max: 255 },
    g: { type: "int", min: 0, max: 255 },
    b: { type: "int", min: 0, max: 255 },
  },
  rumble: {
    on_profile_switch: { type: "bool" },
  },
  touchpad: {
    enabled: { type: "bool" },
    sensitivity: { type: "number", min: 0.05, max: 20 },
    acceleration: { type: "bool" },
  },
  stick_mouse: {
    enabled: { type: "bool" },
    sensitivity: { type: "number", min: 0.1, max: 50 },
    dead_zone: { type: "int", min: 0, max: 127 },
  },
  scroll: {
    dead_zone: { type: "int", min: 0, max: 127 },
    sensitivity: { type: "number", min: 0.1, max: 20 },
    horizontal: { type: "bool" },
  },
  gyro: {
    enabled: { type: "bool" },
    sensitivity: { type: "number", min: 0.1, max: 100 },
    dead_zone: { type: "number", min: 0, max: 100 },
    activate: { type: "string" },
    invert_x: { type: "bool" },
    invert_y: { type: "bool" },
  },
};

export function validateProfile(text) {
  const parsed = parseTomlSubset(text);
  const errors = [...parsed.errors];
  const warnings = [];
  const { top, tables, tableOrder } = parsed;

  const getTop = (key) => top.get(key);

  // Top-level: profiles (1..5, default 2)
  let profiles = 2;
  const profilesEntry = getTop("profiles");
  if (profilesEntry) {
    if (!isInt(profilesEntry.value)) {
      errors.push(err("E_TYPE", "profiles", profilesEntry.line, "profiles must be an integer"));
    } else if (profilesEntry.value < 1 || profilesEntry.value > 5) {
      errors.push(err("E_RANGE", "profiles", profilesEntry.line, `profiles ${profilesEntry.value} out of range 1..5`));
    } else {
      profiles = profilesEntry.value;
    }
  }

  // Top-level: long_press_ms (default 750, 0..600000)
  let longPressMs = 750;
  const longEntry = getTop("long_press_ms");
  if (longEntry) {
    if (!isInt(longEntry.value)) {
      errors.push(err("E_TYPE", "long_press_ms", longEntry.line, "long_press_ms must be an integer"));
    } else if (longEntry.value < 0 || longEntry.value > 600000) {
      errors.push(err("E_RANGE", "long_press_ms", longEntry.line, `long_press_ms ${longEntry.value} out of range 0..600000`));
    } else {
      longPressMs = longEntry.value;
    }
  }

  // Top-level: profile_lightbar (RGB per profile)
  let profileLightbar = [];
  const profilesValid = !profilesEntry || (isInt(profilesEntry.value) && profilesEntry.value >= 1 && profilesEntry.value <= 5);
  const lightbarEntry = getTop("profile_lightbar");
  if (lightbarEntry) {
    const v = lightbarEntry.value;
    if (!Array.isArray(v)) {
      errors.push(err("E_TYPE", "profile_lightbar", lightbarEntry.line, "profile_lightbar must be an array of [r,g,b] arrays"));
    } else {
      const valid = [];
      for (let i = 0; i < v.length; i++) {
        const rgb = v[i];
        if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every(isInt)) {
          errors.push(err("E_TYPE", "profile_lightbar", lightbarEntry.line, `profile_lightbar[${i}] must be [r,g,b] integers 0..255`));
          continue;
        }
        if (!rgb.every((n) => n >= 0 && n <= 255)) {
          errors.push(err("E_RANGE", "profile_lightbar", lightbarEntry.line, `profile_lightbar[${i}] components must be 0..255`));
          continue;
        }
        valid.push(rgb);
      }
      profileLightbar = valid;
      if (profilesValid && v.length > profiles) {
        errors.push(err("E_RANGE", "profile_lightbar", lightbarEntry.line, `profile_lightbar has ${v.length} entries for ${profiles} profiles`));
      }
    }
  }

  // Launchers
  const launchers = new Map();
  for (const name of tableOrder) {
    if (!name.startsWith("launchers.")) continue;
    const lname = name.slice("launchers.".length);
    const table = tables.get(name);
    const entry = { text: undefined, enter: false };
    let textSeen = false;
    for (const [key, kv] of table) {
      if (key === "text") {
        textSeen = true;
        if (typeof kv.value !== "string") {
          errors.push(err("E_TYPE", `${name}.text`, kv.line, "launcher text must be a string"));
        } else if (kv.value.length === 0) {
          errors.push(err("E_LAUNCHER", `${name}.text`, kv.line, "launcher text must be non-empty"));
        } else if (/[\r\n\0]/.test(kv.value)) {
          errors.push(err("E_LAUNCHER", `${name}.text`, kv.line, "launcher text must be single-line"));
        } else {
          entry.text = kv.value;
        }
      } else if (key === "enter") {
        if (typeof kv.value !== "boolean") {
          errors.push(err("E_TYPE", `${name}.enter`, kv.line, "launcher enter must be a boolean"));
        } else {
          entry.enter = kv.value;
        }
      } else {
        errors.push(err("E_KEY", `${name}.${key}`, kv.line, `unknown key ${key} in [${name}]`));
      }
    }
    if (!textSeen) {
      errors.push(err("E_LAUNCHER", `${name}.text`, undefined, `launcher ${lname} is missing non-empty text`));
    }
    launchers.set(lname, entry);
  }

  // Required profile tables
  if (!tables.has("buttons")) {
    errors.push(err("E_PROFILE", "buttons", undefined, "missing required [buttons] table (P1)"));
  }
  for (let i = 1; i < profiles; i++) {
    const tname = `profile_${i}`;
    if (!tables.has(tname)) {
      errors.push(err("E_PROFILE", tname, undefined, `missing required [${tname}] table for profile ${i + 1}`));
    }
  }
  for (const name of tableOrder) {
    const m = /^profile_([1-4])$/.exec(name);
    if (m) {
      const idx = Number(m[1]);
      if (idx >= profiles) {
        warnings.push(`W_PROFILE_INACTIVE: [${name}] is ignored because profiles=${profiles}`);
      }
    }
  }

  // Buttons tables
  const buttonsPerProfile = [];
  for (let p = 0; p < profiles; p++) {
    const tname = tableNameForProfile(p);
    const table = tables.get(tname);
    if (!table) {
      buttonsPerProfile.push(0);
      continue;
    }
    const parsedActions = new Map();
    let mappedCount = 0;

    for (const [key, entry] of table) {
      if (!BUTTON_KEYS.includes(key)) {
        errors.push(err("E_BUTTON", `${tname}.${key}`, entry.line, `unknown button key: ${key}`));
        continue;
      }
      if (typeof entry.value !== "string") {
        errors.push(err("E_TYPE", `${tname}.${key}`, entry.line, `${key} must be a string action`));
        continue;
      }
      const isLong = key.endsWith("_long");
      const baseKey = isLong ? key.slice(0, -5) : key;
      const result = parseAction(entry.value, { launchers });
      if (!result.ok) {
        errors.push(err(result.code, `${tname}.${key}`, entry.line, `${key}: ${result.message}`));
        continue;
      }
      const action = result.action;
      if (isLong && entry.value.length > 0) {
        const forbidden = forbiddenLongType(action);
        if (forbidden) {
          errors.push(err("E_LONGPRESS", `${tname}.${key}`, entry.line, `_long cannot contain ${forbidden}:`));
          continue;
        }
      }
      parsedActions.set(key, { action, line: entry.line, raw: entry.value });
      if (!isLong && entry.value.length > 0) mappedCount++;
      if (!isLong && entry.value.length === 0) {
        warnings.push(`W_EMPTY_BUTTON: ${tname}.${baseKey} is unmapped`);
      }
    }

    // Missing base controls default to unmapped (ps defaults to profile:next at resolve time).
    const missingControls = CONTROLS.filter((control) => !table.has(control));
    if (missingControls.length > 0) {
      warnings.push(`W_SPARSE_TABLE: ${tname} is missing base controls: ${missingControls.join(", ")}`);
    }

    // _long on base repeat:/hold: is ignored by omegag semantics
    for (const control of CONTROLS) {
      const longKey = `${control}_long`;
      const longEntry = table.get(longKey);
      const baseEntry = table.get(control);
      if (!longEntry || !baseEntry || typeof longEntry.value !== "string" || longEntry.value.length === 0) continue;
      const baseParsed = parsedActions.get(control);
      if (baseParsed && (baseParsed.action.type === "repeat" || baseParsed.action.type === "hold")) {
        warnings.push(`W_LONG_IGNORED: ${tname}.${longKey} ignored because base ${control} is ${baseParsed.action.type}:`);
      }
    }

    buttonsPerProfile.push(mappedCount);
  }

  // Optional sections
  const lightbar = {
    r: 255,
    g: 140,
    b: 0,
    ...validateSection(tables, "lightbar", SECTION_SCHEMAS.lightbar, errors),
  };
  const rumble = validateSection(tables, "rumble", SECTION_SCHEMAS.rumble, errors);
  const touchpad = validateSection(tables, "touchpad", SECTION_SCHEMAS.touchpad, errors);
  const stickMouse = validateSection(tables, "stick_mouse", SECTION_SCHEMAS.stick_mouse, errors);
  const scroll = validateSection(tables, "scroll", SECTION_SCHEMAS.scroll, errors);
  const gyro = validateSection(tables, "gyro", SECTION_SCHEMAS.gyro, errors);

  if (tables.has("gyro") && gyro.activate !== undefined) {
    if (gyro.activate !== "" && !CONTROLS.includes(gyro.activate.toLowerCase())) {
      errors.push(err("E_RANGE", "gyro.activate", tables.get("gyro").get("activate").line, `gyro.activate must be empty or one of the 21 controls: ${gyro.activate}`));
    } else if (gyro.activate !== "") {
      gyro.activate = gyro.activate.toLowerCase();
    }
  }

  const summary = {
    ok: errors.length === 0,
    profiles,
    tables: tableOrder,
    buttons_per_profile: buttonsPerProfile,
    warnings,
  };
  if (errors.length > 0) summary.errors = errors;
  return {
    summary,
    parsed: {
      profiles,
      longPressMs,
      profileLightbar,
      launchers,
      tables,
      tableOrder,
      sections: { lightbar, rumble, touchpad, stickMouse, scroll, gyro },
      errors,
      warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// Optional dry-run action resolution (--resolve <control>)
// ---------------------------------------------------------------------------

function resolveParsedAction(action) {
  if (!action) return null;
  let android_command = null;
  let bridge_command = null;
  let pointer = null;
  let resolvedAction = action;
  const textCommand = (escaped, enter) => {
    const base = `input text ${shellQuoteArg(escaped)}`;
    return enter ? `${base}; sleep 0.016; input keyevent 66` : base;
  };
  switch (action.type) {
    case "android":
      if (action.kind === "key" || action.kind === "keycode") {
        android_command = `input keyevent ${action.keycode}`;
      } else if (action.kind === "text") {
        android_command = textCommand(action.escaped, false);
      } else if (action.kind === "tap") {
        android_command = `input tap ${action.x} ${action.y}`;
      } else if (action.kind === "swipe") {
        android_command = `input swipe ${action.x1} ${action.y1} ${action.x2} ${action.y2} ${action.ms}`;
      } else if (action.kind === "am-start") {
        android_command = `am start -n ${shellQuoteArg(action.pkg)}/${shellQuoteArg(action.activity)}`;
      } else if (action.kind === "am-broadcast") {
        android_command = `am broadcast -a ${shellQuoteArg(action.action)}`;
      }
      break;
    case "bridge":
      if (action.kind === "command") bridge_command = action.command;
      break;
    case "mic":
      bridge_command = "mic toggle";
      break;
    case "rumble":
      // Bridge grammar requires duration_ms 1..65535; omegag shorthand allows ms=0,
      // which maps to stopping the motors.
      bridge_command = action.ms === 0 ? "rumble stop" : `rumble ${action.left} ${action.right} ${action.ms}`;
      break;
    case "launcher":
      android_command = textCommand(escapeAndroidText(action.text), action.enter === true);
      break;
    case "text":
      android_command = textCommand(action.escaped, action.kind === "line");
      break;
    case "repeat": {
      const inner = resolveParsedAction(action.action);
      android_command = inner?.android_command ?? null;
      break;
    }
    case "macro": {
      const parts = [];
      for (const step of action.steps) {
        if (step.op === "down" || step.op === "up") {
          const code = macroKeycode(step.key);
          if (code !== null) parts.push(`input keyevent ${code}`);
        } else if (step.op === "wait") {
          if (step.ms > 0) parts.push(`sleep ${(step.ms / 1000).toFixed(3)}`);
        } else if (step.op === "text") {
          parts.push(`input text ${shellQuoteArg(escapeAndroidText(step.text))}`);
        }
      }
      android_command = parts.join("; ");
      break;
    }
    case "seq": {
      const resolvedSteps = action.actions.map((inner) => resolveParsedAction(inner));
      const allAndroid = resolvedSteps.every((r) => r && r.android_command !== null);
      const allBridge = resolvedSteps.every((r) => r && r.bridge_command !== null);
      android_command = allAndroid ? resolvedSteps.map((r) => r.android_command).join("; ") : null;
      bridge_command = allBridge ? resolvedSteps.map((r) => r.bridge_command).join("; ") : null;
      resolvedAction = {
        ...action,
        steps: resolvedSteps.map((r) => ({
          action: r.action,
          android_command: r.android_command,
          bridge_command: r.bridge_command,
          pointer: r.pointer,
        })),
      };
      break;
    }
    case "mouse":
      pointer = { dx: 0, dy: 0, button: action.button };
      break;
    case "hold":
      pointer = { dx: 0, dy: 0, button: action.button, hold: true };
      break;
    default:
      break;
  }
  return { action: resolvedAction, android_command, bridge_command, pointer };
}

export function resolveControl(text, control, profileIndex = 1) {
  const { summary, parsed } = validateProfile(text);
  if (!summary.ok) return { ok: false, errors: summary.errors, warnings: summary.warnings };
  if (!isInt(profileIndex) || profileIndex < 1 || profileIndex > parsed.profiles) {
    return { ok: false, errors: [err("E_RANGE", "profile", undefined, `profile must be 1..${parsed.profiles}`)], warnings: summary.warnings };
  }
  if (!BUTTON_KEYS.includes(control)) {
    return { ok: false, errors: [err("E_BUTTON", "control", undefined, `unknown control: ${control}`)], warnings: summary.warnings };
  }
  const tname = tableNameForProfile(profileIndex - 1);
  const table = parsed.tables.get(tname);
  const get = (key) => {
    const entry = table?.get(key);
    if (!entry) {
      if (key === "ps") {
        const r = parseAction("profile:next", { launchers: parsed.launchers });
        return r.ok ? resolveParsedAction(r.action) : null;
      }
      return null;
    }
    if (typeof entry.value !== "string" || entry.value.length === 0) return null;
    const r = parseAction(entry.value, { launchers: parsed.launchers });
    if (!r.ok) return null;
    return resolveParsedAction(r.action);
  };
  const isRepeatOrHold = (resolved) => resolved?.action?.type === "repeat" || resolved?.action?.type === "hold";
  if (control.endsWith("_long")) {
    const base = get(control.slice(0, -5));
    if (isRepeatOrHold(base)) return { ok: true, profile: profileIndex, control, press: null, long: null };
    return { ok: true, profile: profileIndex, control, press: null, long: get(control) };
  }
  const press = get(control);
  const long = isRepeatOrHold(press) ? null : get(`${control}_long`);
  return { ok: true, profile: profileIndex, control, press, long };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return [
    "Usage: node tools/profile-check.mjs [file] [--json] [--resolve <control>] [--profile <1..5>]",
    "  file               profile TOML path (default: profiles/android.toml)",
    "  --json             emit JSON summary (default output is JSON)",
    "  --resolve <control> dry-run resolve press/long actions for a control",
    "  --profile <N>      profile number used with --resolve (default 1)",
    "Exit codes: 0 valid, 2 invalid profile or usage error, 1 unexpected I/O error.",
  ].join("\n");
}

export function checkProfileFile(filePath, opts = {}) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (e) {
    return {
      exitCode: 2,
      output: { ok: false, profiles: 0, tables: [], buttons_per_profile: [], warnings: [], errors: [err("E_FILE", "file", undefined, `cannot read ${filePath}: ${e.code ?? e.message}`)] },
    };
  }
  const { summary, parsed } = validateProfile(text);
  if (opts.resolve) {
    if (!summary.ok) return { exitCode: 2, output: summary };
    const resolved = resolveControl(text, opts.resolve, opts.profile ?? 1);
    if (!resolved.ok) {
      return { exitCode: 2, output: { ...summary, ok: false, errors: resolved.errors } };
    }
    return { exitCode: 0, output: { ...summary, resolution: resolved } };
  }
  return { exitCode: summary.ok ? 0 : 2, output: summary };
}

function main(argv) {
  let file = null;
  let resolve = null;
  let profile = 1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(`${usage()}\n`);
      return 0;
    }
    if (arg === "--json") continue;
    if (arg === "--resolve") {
      resolve = argv[++i];
      if (!resolve || resolve.startsWith("-")) {
        process.stderr.write("--resolve requires a control name\n");
        return 2;
      }
      continue;
    }
    if (arg === "--profile") {
      const tok = argv[++i];
      if (!tok || !/^[1-5]$/.test(tok)) {
        process.stderr.write("--profile requires an integer 1..5\n");
        return 2;
      }
      profile = Number(tok);
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`unknown option: ${arg}\n${usage()}\n`);
      return 2;
    }
    if (file !== null) {
      process.stderr.write(`unexpected extra argument: ${arg}\n`);
      return 2;
    }
    file = arg;
  }
  if (file === null) file = "profiles/android.toml";
  const result = checkProfileFile(file, { resolve, profile });
  process.stdout.write(`${JSON.stringify(result.output, null, 2)}\n`);
  return result.exitCode;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`profile-check internal error: ${e?.stack ?? e}\n`);
    process.exitCode = 1;
  }
}
