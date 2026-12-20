// omegag-referenced Android shortcut profile: TOML-subset parser, action grammar resolver,
// long-press state machine, profile switching and omegag Linux pointer/scroll/gyro math.
// Normative source: CONTRACT.md §2 "omegag-referenced Android shortcut profile" + recon notes
// OmegaMapper.md, OmegaConfig.md, OmegaTouchpadMath.md.
import * as fs from "node:fs";
import { parseCommand } from "./commands.mjs";

export const PROFILE_CONTROLS = Object.freeze([
	"l1",
	"r1",
	"l2",
	"r2",
	"l2_full",
	"r2_full",
	"square",
	"share",
	"options",
	"cross",
	"circle",
	"triangle",
	"l3",
	"r3",
	"ps",
	"touchpad",
	"mute",
	"dpad_up",
	"dpad_down",
	"dpad_left",
	"dpad_right",
]);

const CONTROL_SET = new Set(PROFILE_CONTROLS);
export const PLAYER_LED_MASKS = Object.freeze([0x04, 0x0a, 0x1b, 0x1f, 0x15]);

export const ANDROID_KEYCODES = Object.freeze({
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

const MACRO_KEYCODES = Object.freeze({
	...ANDROID_KEYCODES,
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
	if (Object.hasOwn(MACRO_KEYCODES, lower)) return MACRO_KEYCODES[lower];
	if (lower.length === 1) {
		const code = lower.charCodeAt(0);
		if (code >= 97 && code <= 122) return 29 + (code - 97);
		if (code >= 48 && code <= 57) return 7 + (code - 48);
	}
	return null;
}

const DEFAULT_LIGHTBAR = Object.freeze({ red: 255, green: 140, blue: 0 });
const DEFAULT_TOUCHPAD = Object.freeze({ enabled: true, sensitivity: 1.0, acceleration: true });
const DEFAULT_STICK_MOUSE = Object.freeze({ enabled: true, sensitivity: 7.0, dead_zone: 6 });
const DEFAULT_SCROLL = Object.freeze({ dead_zone: 20, sensitivity: 1.0, horizontal: true });
const DEFAULT_GYRO = Object.freeze({
	enabled: false,
	sensitivity: 12.0,
	dead_zone: 1.5,
	activate: "",
	invert_x: false,
	invert_y: false,
});
const DEFAULT_RUMBLE = Object.freeze({ on_profile_switch: false });

const TOKEN_RE = /^[A-Za-z0-9_.$-]+$/;

function profileError(message, line) {
	return { line, message };
}

// ── TOML subset parser ───────────────────────────────────────────────────────────

function stripComment(line) {
	let quote = null;
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote === '"') {
			if (escaped) {
				escaped = false;
				continue;
			}
			if (c === "\\") {
				escaped = true;
				continue;
			}
			if (c === '"') quote = null;
		} else if (quote === "'") {
			if (c === "'") quote = null;
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === "#") {
			return line.slice(0, i);
		}
	}
	return line;
}

function parseBasicString(src, start, errors, lineNo) {
	// src[start] === '"'
	let out = "";
	let i = start + 1;
	while (i < src.length) {
		const c = src[i];
		if (c === '"') return { value: out, end: i + 1 };
		if (c === "\\") {
			const next = src[i + 1];
			if (next === '"') out += '"';
			else if (next === "\\") out += "\\";
			else if (next === "n") out += "\n";
			else if (next === "t") out += "\t";
			else {
				errors.push(profileError(`unsupported string escape \\${next ?? ""}`, lineNo));
				return { value: out, end: i + 2 };
			}
			i += 2;
		} else {
			out += c;
			i++;
		}
	}
	errors.push(profileError("unterminated string", lineNo));
	return { value: out, end: i };
}

function parseValue(raw, errors, lineNo) {
	const src = raw.trim();
	if (src === "") {
		errors.push(profileError("missing value", lineNo));
		return { value: undefined };
	}
	if (src[0] === '"') {
		const parsed = parseBasicString(src, 0, errors, lineNo);
		if (src.slice(parsed.end).trim() !== "") errors.push(profileError("trailing characters after string", lineNo));
		return { value: parsed.value };
	}
	if (src[0] === "'") {
		const end = src.indexOf("'", 1);
		if (end === -1) {
			errors.push(profileError("unterminated literal string", lineNo));
			return { value: undefined };
		}
		if (src.slice(end + 1).trim() !== "") errors.push(profileError("trailing characters after string", lineNo));
		return { value: src.slice(1, end) };
	}
	if (src === "true") return { value: true };
	if (src === "false") return { value: false };
	if (/^-?\d+$/.test(src)) {
		const n = Number(src);
		if (!Number.isSafeInteger(n)) {
			errors.push(profileError(`integer out of range: ${src}`, lineNo));
			return { value: undefined };
		}
		return { value: n };
	}
	if (/^-?\d+\.\d+$/.test(src)) return { value: Number(src) };
	if (src[0] === "[") {
		// arrays of integers or arrays of arrays of integers
		let i = 1;
		const items = [];
		let expectValue = true;
		while (i < src.length) {
			while (i < src.length && /\s/.test(src[i])) i++;
			if (i >= src.length) break;
			if (src[i] === "]") {
				if (expectValue && items.length > 0) errors.push(profileError("trailing comma in array", lineNo));
				i++;
				if (src.slice(i).trim() !== "") errors.push(profileError("trailing characters after array", lineNo));
				return { value: items };
			}
			if (!expectValue) {
				if (src[i] !== ",") {
					errors.push(profileError("expected , or ] in array", lineNo));
					break;
				}
				i++;
				expectValue = true;
				continue;
			}
			if (src[i] === "[") {
				const nested = parseArrayInner(src, i, errors, lineNo, 2);
				if (nested.error) return { value: undefined };
				items.push(nested.value);
				i = nested.end;
			} else {
				const m = /^-?\d+/.exec(src.slice(i));
				if (!m) {
					errors.push(profileError("arrays may only contain integers", lineNo));
					return { value: undefined };
				}
				const n = Number(m[0]);
				if (!Number.isSafeInteger(n)) {
					errors.push(profileError(`integer out of range: ${m[0]}`, lineNo));
					return { value: undefined };
				}
				items.push(n);
				i += m[0].length;
			}
			expectValue = false;
		}
		errors.push(profileError("unterminated array", lineNo));
		return { value: undefined };
	}
	errors.push(profileError(`unsupported value: ${src}`, lineNo));
	return { value: undefined };
}

function parseArrayInner(src, start, errors, lineNo, depth) {
	if (depth > 2) {
		errors.push(profileError("nested arrays deeper than 2 are not supported", lineNo));
		return { error: true };
	}
	let i = start + 1;
	const items = [];
	let expectValue = true;
	while (i < src.length) {
		while (i < src.length && /\s/.test(src[i])) i++;
		if (i >= src.length) break;
		if (src[i] === "]") {
			if (expectValue && items.length > 0) errors.push(profileError("trailing comma in array", lineNo));
			return { value: items, end: i + 1 };
		}
		if (!expectValue) {
			if (src[i] !== ",") {
				errors.push(profileError("expected , or ] in array", lineNo));
				return { error: true };
			}
			i++;
			expectValue = true;
			continue;
		}
		if (src[i] === "[") {
			const nested = parseArrayInner(src, i, errors, lineNo, depth + 1);
			if (nested.error) return nested;
			items.push(nested.value);
			i = nested.end;
		} else {
			const m = /^-?\d+/.exec(src.slice(i));
			if (!m) {
				errors.push(profileError("arrays may only contain integers", lineNo));
				return { error: true };
			}
			items.push(Number(m[0]));
			i += m[0].length;
		}
		expectValue = false;
	}
	errors.push(profileError("unterminated array", lineNo));
	return { error: true };
}

function isAllowedTable(name) {
	if (
		name === "buttons" ||
		name === "lightbar" ||
		name === "rumble" ||
		name === "touchpad" ||
		name === "stick_mouse" ||
		name === "scroll" ||
		name === "gyro"
	) {
		return true;
	}
	if (/^profile_[1-4]$/.test(name)) return true;
	if (/^launchers\.[A-Za-z0-9_.-]+$/.test(name)) return true;
	return false;
}

/** Parse the contract TOML subset into raw top-level keys and tables. */
export function parseTomlSubset(text) {
	const errors = [];
	const top = {};
	const tables = {};
	const tableLines = {};
	let current = null;
	let currentName = null;
	let currentInvalid = false;
	const lines = String(text).split(/\r?\n/);
	for (let idx = 0; idx < lines.length; idx++) {
		const lineNo = idx + 1;
		const stripped = stripComment(lines[idx]).trim();
		if (stripped === "") continue;
		if (stripped.startsWith("[")) {
			const m = /^\[([^\]]+)\]$/.exec(stripped);
			if (!m) {
				errors.push(profileError("malformed table header", lineNo));
				continue;
			}
			const name = m[1].trim();
			if (!isAllowedTable(name)) {
				errors.push(profileError(`unknown table [${name}]`, lineNo));
				current = null;
				currentName = null;
				currentInvalid = true;
				continue;
			}
			currentInvalid = false;
			if (Object.prototype.hasOwnProperty.call(tables, name)) {
				errors.push(profileError(`duplicate table [${name}]`, lineNo));
			}
			tables[name] = {};
			tableLines[name] = lineNo;
			current = tables[name];
			currentName = name;
			continue;
		}
		const eq = stripped.indexOf("=");
		if (eq === -1) {
			errors.push(profileError("expected key = value", lineNo));
			continue;
		}
		const key = stripped.slice(0, eq).trim();
		const valueText = stripped.slice(eq + 1).trim();
		if (!/^[A-Za-z0-9_]+$/.test(key)) {
			errors.push(profileError(`invalid key "${key}"`, lineNo));
			continue;
		}
		if (currentInvalid) continue;
		const target = current ?? top;
		if (Object.prototype.hasOwnProperty.call(target, key)) {
			errors.push(profileError(`duplicate key "${key}"`, lineNo));
			continue;
		}
		if (current !== null && (key === "profiles" || key === "long_press_ms" || key === "profile_lightbar")) {
			errors.push(profileError(`top-level key "${key}" must appear before the first [table]`, lineNo));
			continue;
		}
		const parsed = parseValue(valueText, errors, lineNo);
		target[key] = parsed.value;
	}
	return { ok: errors.length === 0, errors, top, tables, tableLines };
}

function isIntInRange(v, min, max) {
	return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function isNumber(v) {
	return typeof v === "number" && Number.isFinite(v);
}

function checkKeys(obj, allowed, where, lineNo, errors) {
	for (const key of Object.keys(obj)) {
		if (!allowed.includes(key)) errors.push(profileError(`${where}: unknown key "${key}"`, lineNo));
	}
}

function validateRawProfile(data, errors) {
	const { top, tables, tableLines } = data;
	checkKeys(top, ["profiles", "long_press_ms", "profile_lightbar"], "top-level", 1, errors);

	let profiles = 2;
	if (top.profiles !== undefined) {
		if (!isIntInRange(top.profiles, 1, 5)) errors.push(profileError("profiles must be an integer 1..5", 1));
		else profiles = top.profiles;
	}
	let longPressMs = 750;
	if (top.long_press_ms !== undefined) {
		if (!isIntInRange(top.long_press_ms, 0, 600000)) {
			errors.push(profileError("long_press_ms must be an integer 0..600000", 1));
		} else longPressMs = top.long_press_ms;
	}
	let profileLightbar = [];
	if (top.profile_lightbar !== undefined) {
		const v = top.profile_lightbar;
		if (!Array.isArray(v)) {
			errors.push(profileError("profile_lightbar must be an array of [r,g,b] arrays", 1));
		} else {
			if (v.length > 5) errors.push(profileError("profile_lightbar supports at most 5 profiles", 1));
			v.forEach((entry, i) => {
				if (!Array.isArray(entry) || entry.length !== 3 || !entry.every((c) => isIntInRange(c, 0, 255))) {
					errors.push(profileError(`profile_lightbar[${i}] must be [r,g,b] integers 0..255`, 1));
				}
			});
			profileLightbar = v;
		}
	}

	const lightbar = { ...DEFAULT_LIGHTBAR };
	if (tables.lightbar) {
		const lineNo = tableLines.lightbar;
		checkKeys(tables.lightbar, ["r", "g", "b"], "[lightbar]", lineNo, errors);
		for (const [key, field] of [
			["r", "red"],
			["g", "green"],
			["b", "blue"],
		]) {
			if (tables.lightbar[key] !== undefined) {
				if (!isIntInRange(tables.lightbar[key], 0, 255)) {
					errors.push(profileError(`[lightbar] ${key} must be an integer 0..255`, lineNo));
				} else lightbar[field] = tables.lightbar[key];
			}
		}
	}

	const rumble = { ...DEFAULT_RUMBLE };
	if (tables.rumble) {
		const lineNo = tableLines.rumble;
		checkKeys(tables.rumble, ["on_profile_switch"], "[rumble]", lineNo, errors);
		if (tables.rumble.on_profile_switch !== undefined) {
			if (typeof tables.rumble.on_profile_switch !== "boolean") {
				errors.push(profileError("[rumble] on_profile_switch must be a boolean", lineNo));
			} else rumble.on_profile_switch = tables.rumble.on_profile_switch;
		}
	}

	const touchpad = { ...DEFAULT_TOUCHPAD };
	if (tables.touchpad) {
		const lineNo = tableLines.touchpad;
		checkKeys(tables.touchpad, ["enabled", "sensitivity", "acceleration"], "[touchpad]", lineNo, errors);
		if (tables.touchpad.enabled !== undefined) {
			if (typeof tables.touchpad.enabled !== "boolean") errors.push(profileError("[touchpad] enabled must be a boolean", lineNo));
			else touchpad.enabled = tables.touchpad.enabled;
		}
		if (tables.touchpad.sensitivity !== undefined) {
			if (!isNumber(tables.touchpad.sensitivity) || tables.touchpad.sensitivity < 0.05 || tables.touchpad.sensitivity > 20) {
				errors.push(profileError("[touchpad] sensitivity must be a number 0.05..20", lineNo));
			} else touchpad.sensitivity = tables.touchpad.sensitivity;
		}
		if (tables.touchpad.acceleration !== undefined) {
			if (typeof tables.touchpad.acceleration !== "boolean") {
				errors.push(profileError("[touchpad] acceleration must be a boolean", lineNo));
			} else touchpad.acceleration = tables.touchpad.acceleration;
		}
	}

	const stick_mouse = { ...DEFAULT_STICK_MOUSE };
	if (tables.stick_mouse) {
		const lineNo = tableLines.stick_mouse;
		checkKeys(tables.stick_mouse, ["enabled", "sensitivity", "dead_zone"], "[stick_mouse]", lineNo, errors);
		if (tables.stick_mouse.enabled !== undefined) {
			if (typeof tables.stick_mouse.enabled !== "boolean") errors.push(profileError("[stick_mouse] enabled must be a boolean", lineNo));
			else stick_mouse.enabled = tables.stick_mouse.enabled;
		}
		if (tables.stick_mouse.sensitivity !== undefined) {
			if (!isNumber(tables.stick_mouse.sensitivity) || tables.stick_mouse.sensitivity < 0.1 || tables.stick_mouse.sensitivity > 50) {
				errors.push(profileError("[stick_mouse] sensitivity must be a number 0.1..50", lineNo));
			} else stick_mouse.sensitivity = tables.stick_mouse.sensitivity;
		}
		if (tables.stick_mouse.dead_zone !== undefined) {
			if (!isIntInRange(tables.stick_mouse.dead_zone, 0, 127)) {
				errors.push(profileError("[stick_mouse] dead_zone must be an integer 0..127", lineNo));
			} else stick_mouse.dead_zone = tables.stick_mouse.dead_zone;
		}
	}

	const scroll = { ...DEFAULT_SCROLL };
	if (tables.scroll) {
		const lineNo = tableLines.scroll;
		checkKeys(tables.scroll, ["dead_zone", "sensitivity", "horizontal"], "[scroll]", lineNo, errors);
		if (tables.scroll.dead_zone !== undefined) {
			if (!isIntInRange(tables.scroll.dead_zone, 0, 127)) errors.push(profileError("[scroll] dead_zone must be an integer 0..127", lineNo));
			else scroll.dead_zone = tables.scroll.dead_zone;
		}
		if (tables.scroll.sensitivity !== undefined) {
			if (!isNumber(tables.scroll.sensitivity) || tables.scroll.sensitivity < 0.1 || tables.scroll.sensitivity > 20) {
				errors.push(profileError("[scroll] sensitivity must be a number 0.1..20", lineNo));
			} else scroll.sensitivity = tables.scroll.sensitivity;
		}
		if (tables.scroll.horizontal !== undefined) {
			if (typeof tables.scroll.horizontal !== "boolean") errors.push(profileError("[scroll] horizontal must be a boolean", lineNo));
			else scroll.horizontal = tables.scroll.horizontal;
		}
	}

	const gyro = { ...DEFAULT_GYRO };
	if (tables.gyro) {
		const lineNo = tableLines.gyro;
		checkKeys(
			tables.gyro,
			["enabled", "sensitivity", "dead_zone", "activate", "invert_x", "invert_y"],
			"[gyro]",
			lineNo,
			errors,
		);
		if (tables.gyro.enabled !== undefined) {
			if (typeof tables.gyro.enabled !== "boolean") errors.push(profileError("[gyro] enabled must be a boolean", lineNo));
			else gyro.enabled = tables.gyro.enabled;
		}
		if (tables.gyro.sensitivity !== undefined) {
			if (!isNumber(tables.gyro.sensitivity) || tables.gyro.sensitivity < 0.1 || tables.gyro.sensitivity > 100) {
				errors.push(profileError("[gyro] sensitivity must be a number 0.1..100", lineNo));
			} else gyro.sensitivity = tables.gyro.sensitivity;
		}
		if (tables.gyro.dead_zone !== undefined) {
			if (!isNumber(tables.gyro.dead_zone) || tables.gyro.dead_zone < 0 || tables.gyro.dead_zone > 100) {
				errors.push(profileError("[gyro] dead_zone must be a number 0..100", lineNo));
			} else gyro.dead_zone = tables.gyro.dead_zone;
		}
		if (tables.gyro.activate !== undefined) {
			if (typeof tables.gyro.activate !== "string") {
				errors.push(profileError("[gyro] activate must be a string", lineNo));
			} else if (tables.gyro.activate !== "" && !CONTROL_SET.has(tables.gyro.activate.toLowerCase())) {
				errors.push(profileError(`[gyro] activate "${tables.gyro.activate}" is not a known control`, lineNo));
			} else gyro.activate = tables.gyro.activate.toLowerCase();
		}
		if (tables.gyro.invert_x !== undefined) {
			if (typeof tables.gyro.invert_x !== "boolean") errors.push(profileError("[gyro] invert_x must be a boolean", lineNo));
			else gyro.invert_x = tables.gyro.invert_x;
		}
		if (tables.gyro.invert_y !== undefined) {
			if (typeof tables.gyro.invert_y !== "boolean") errors.push(profileError("[gyro] invert_y must be a boolean", lineNo));
			else gyro.invert_y = tables.gyro.invert_y;
		}
	}

	const launchers = { godspeed: { text: "| godspeed", enter: true } };
	for (const [tableName, table] of Object.entries(tables)) {
		if (!tableName.startsWith("launchers.")) continue;
		const name = tableName.slice("launchers.".length);
		const lineNo = tableLines[tableName];
		checkKeys(table, ["text", "enter"], `[${tableName}]`, lineNo, errors);
		const text = table.text ?? "";
		if (typeof text !== "string") errors.push(profileError(`[${tableName}] text must be a string`, lineNo));
		else if (/[\r\n\0]/.test(text)) errors.push(profileError(`[${tableName}] text must be single-line`, lineNo));
		let enter = false;
		if (table.enter !== undefined) {
			if (typeof table.enter !== "boolean") errors.push(profileError(`[${tableName}] enter must be a boolean`, lineNo));
			else enter = table.enter;
		}
		launchers[name] = { text: typeof text === "string" ? text : "", enter };
	}

	// Button maps: [buttons] = P1, [profile_1] = P2, ..., [profile_4] = P5.
	const profileMaps = Array.from({ length: profiles }, () => ({}));
	const allRawMaps = Array.from({ length: 5 }, () => ({}));
	const tableNames = ["buttons", "profile_1", "profile_2", "profile_3", "profile_4"];
	for (let p = 0; p < 5; p++) {
		const tableName = tableNames[p];
		const table = tables[tableName];
		if (!table) continue;
		const lineNo = tableLines[tableName];
		for (const [key, value] of Object.entries(table)) {
			const isLong = key.endsWith("_long");
			const baseControl = isLong ? key.slice(0, -"_long".length) : key;
			if (!CONTROL_SET.has(baseControl)) {
				errors.push(profileError(`[${tableName}] unknown button "${key}"`, lineNo));
				continue;
			}
			if (typeof value !== "string") {
				errors.push(profileError(`[${tableName}] ${key} must be a string`, lineNo));
				continue;
			}
			allRawMaps[p][key] = value;
		}
	}
	for (let p = 0; p < profiles; p++) profileMaps[p] = { ...allRawMaps[p] };

	return {
		profile: {
			name: "android",
			profiles,
			long_press_ms: longPressMs,
			profile_lightbar: profileLightbar,
			lightbar,
			rumble,
			touchpad,
			stick_mouse,
			scroll,
			gyro,
			launchers,
			profile_maps: profileMaps,
			all_profile_maps: allRawMaps,
		},
		errors,
	};
}

// ── Action grammar ───────────────────────────────────────────────────────────────

function escapeAndroidText(text) {
	return text.replace(/ /g, "%s");
}

// Keep simple literals identical to the contract's `input text <escaped>` form, but shell-quote
// anything containing shell metacharacters so android_command is safe to pass to `su -c`.
function shellQuoteArg(arg) {
	if (/^[A-Za-z0-9_%.,:+@\/=-]+$/.test(arg)) return arg;
	return `'${arg.replace(/'/g, "'\\''")}'`;
}

function androidTextArg(text) {
	return shellQuoteArg(escapeAndroidText(text));
}

function parseCommaInts(rest, count, name) {
	const parts = rest.split(",");
	if (parts.length !== count) return { error: `${name} expects ${count} comma-separated integers` };
	const values = [];
	for (const part of parts) {
		if (!/^-?\d+$/.test(part)) return { error: `${name} must contain decimal integers` };
		const n = Number(part);
		if (!Number.isSafeInteger(n)) return { error: `${name} integer out of range` };
		values.push(n);
	}
	return { values };
}

function parseMacroSteps(rest) {
	const steps = [];
	let i = 0;
	while (i < rest.length) {
		while (i < rest.length && /\s/.test(rest[i])) i++;
		if (i >= rest.length) break;
		const c = rest[i];
		if (c === "+" || c === "-") {
			const start = i + 1;
			let end = start;
			while (end < rest.length && !/\s/.test(rest[end])) end++;
			const key = rest.slice(start, end);
			if (key === "") return { error: "macro key step is missing a key" };
			if (macroKeycode(key) === null) return { error: `unknown macro key "${key}"` };
			steps.push({ type: c === "+" ? "down" : "up", key });
			i = end;
		} else if (c === "~") {
			const m = /^~(\d+)/.exec(rest.slice(i));
			if (!m) return { error: "macro wait step must be ~<ms>" };
			const ms = Number(m[1]);
			if (!Number.isSafeInteger(ms) || ms < 0 || ms > 5000) return { error: "macro wait ms must be 0..5000" };
			steps.push({ type: "wait", ms });
			i += m[0].length;
			if (i < rest.length && !/\s/.test(rest[i])) return { error: "macro steps must be separated by whitespace" };
		} else if (c === '"') {
			let j = i + 1;
			let text = "";
			let closed = false;
			while (j < rest.length) {
				const ch = rest[j];
				if (ch === '"') {
					closed = true;
					j++;
					break;
				}
				if (ch === "\\") {
					const next = rest[j + 1];
					if (next === '"' || next === "\\") {
						text += next;
						j += 2;
						continue;
					}
					return { error: "macro text only supports \\\" and \\\\ escapes" };
				}
				text += ch;
				j++;
			}
			if (!closed) return { error: "macro text is missing a closing quote" };
			if (text.length === 0) return { error: "macro: empty quoted text" };
			steps.push({ type: "text", text });
			i = j;
			if (i < rest.length && !/\s/.test(rest[i])) return { error: "macro steps must be separated by whitespace" };
		} else {
			return { error: `invalid macro step starting at "${rest.slice(i)}"` };
		}
	}
	if (steps.length === 0) return { error: "macro has no steps" };
	return { steps };
}

function macroAndroidCommand(steps) {
	const parts = [];
	for (const step of steps) {
		if (step.type === "down" || step.type === "up") {
			const code = macroKeycode(step.key);
			if (code === null) return null;
			parts.push(`input keyevent ${code}`);
		} else if (step.type === "wait") {
			if (step.ms > 0) parts.push(`sleep ${(step.ms / 1000).toFixed(3)}`);
		} else if (step.type === "text") {
			parts.push(`input text ${androidTextArg(step.text)}`);
		}
	}
	return parts.join("; ");
}

function androidTextCommand(text, enter) {
	const base = `input text ${androidTextArg(text)}`;
	return enter ? `${base}; sleep 0.016; input keyevent 66` : base;
}

function isProfileSwitchAction(action) {
	return action && action.type === "profile";
}

function isRepeatOrHold(action) {
	return action && (action.type === "repeat" || action.kind === "hold");
}

/**
 * Resolve one raw action string. Returns
 * {ok:true, action, android_command, bridge_command, pointer} or {ok:false, error}.
 */
export function resolveAction(profile, raw, { profileIndex = 0, depth = 0 } = {}) {
	if (depth > 8) return { ok: false, error: "action nesting too deep" };
	if (typeof raw !== "string") return { ok: false, error: "action must be a string" };
	if (raw === "") return { ok: true, action: null, android_command: null, bridge_command: null, pointer: null };
	const make = (action, fields = {}) => ({
		ok: true,
		action: { raw, ...action },
		android_command: fields.android_command ?? null,
		bridge_command: fields.bridge_command ?? null,
		pointer: fields.pointer ?? null,
	});
	const fail = (error) => ({ ok: false, error });

	if (raw.startsWith("android:key:")) {
		const name = raw.slice("android:key:".length);
		if (Object.hasOwn(ANDROID_KEYCODES, name)) {
			const keycode = ANDROID_KEYCODES[name];
			return make({ type: "android", kind: "key", keycode, name }, { android_command: `input keyevent ${keycode}` });
		}
		return fail(`unknown android key "${name}"`);
	}
	if (raw.startsWith("android:keycode:")) {
		const token = raw.slice("android:keycode:".length);
		if (!/^(?:0|[1-9][0-9]*)$/.test(token)) return fail("android:keycode requires a decimal integer");
		const keycode = Number(token);
		if (!Number.isSafeInteger(keycode) || keycode < 0 || keycode > 360) return fail("android:keycode must be 0..360");
		return make({ type: "android", kind: "key", keycode, name: null }, { android_command: `input keyevent ${keycode}` });
	}
	if (raw.startsWith("android:text:")) {
		const text = raw.slice("android:text:".length);
		if (text === "") return fail("android:text requires non-empty literal text");
		if (/[\r\n\0]/.test(text)) return fail("android:text literal must be single-line");
		return make({ type: "android", kind: "text", text }, { android_command: androidTextCommand(text, false) });
	}
	if (raw.startsWith("android:tap:")) {
		const parsed = parseCommaInts(raw.slice("android:tap:".length), 2, "android:tap");
		if (parsed.error) return fail(parsed.error);
		const [x, y] = parsed.values;
		if (x < 0 || y < 0 || x > 100000 || y > 100000) return fail("android:tap coordinates out of range");
		return make({ type: "android", kind: "tap", x, y }, { android_command: `input tap ${x} ${y}` });
	}
	if (raw.startsWith("android:swipe:")) {
		const parsed = parseCommaInts(raw.slice("android:swipe:".length), 5, "android:swipe");
		if (parsed.error) return fail(parsed.error);
		const [x1, y1, x2, y2, ms] = parsed.values;
		if ([x1, y1, x2, y2].some((v) => v < 0 || v > 100000)) return fail("android:swipe coordinates out of range");
		if (ms < 1 || ms > 60000) return fail("android:swipe duration out of range");
		return make(
			{ type: "android", kind: "swipe", x1, y1, x2, y2, ms },
			{ android_command: `input swipe ${x1} ${y1} ${x2} ${y2} ${ms}` },
		);
	}
	if (raw.startsWith("android:am:")) {
		const rest = raw.slice("android:am:".length);
		const startMatch = /^start[ \t]+-n[ \t]+([A-Za-z0-9_.$-]+)\/([A-Za-z0-9_.$-]+)$/.exec(rest);
		if (startMatch) {
			const pkg = startMatch[1];
			const activity = startMatch[2];
			if (!TOKEN_RE.test(pkg) || !TOKEN_RE.test(activity)) {
				return fail("android:am:start target must be <pkg>/<activity> with safe tokens");
			}
			return make(
				{ type: "android", kind: "am-start", package: pkg, activity },
				{ android_command: `am start -n ${shellQuoteArg(pkg)}/${shellQuoteArg(activity)}` },
			);
		}
		const broadcastMatch = /^broadcast[ \t]+([A-Za-z0-9_.$-]+)$/.exec(rest);
		if (broadcastMatch) {
			const action = broadcastMatch[1];
			if (!TOKEN_RE.test(action)) return fail("android:am:broadcast action contains unsafe characters");
			return make(
				{ type: "android", kind: "am-broadcast", action },
				{ android_command: `am broadcast -a ${shellQuoteArg(action)}` },
			);
		}
		if (rest.startsWith("start")) return fail("android:am:start target must be <pkg>/<activity> with safe tokens");
		if (rest.startsWith("broadcast")) return fail("android:am:broadcast action must be one safe token");
		return fail("android:am supports: start -n <pkg>/<activity> or broadcast <action>");
	}
	if (raw.startsWith("bridge:")) {
		const commandText = raw.slice("bridge:".length);
		const parsed = parseCommand(commandText);
		if (!parsed.ok) return fail(`invalid bridge command: ${parsed.message}`);
		return make(
			{ type: "bridge", kind: "command", command: parsed.command },
			{ bridge_command: commandText.trim() },
		);
	}
	if (raw.startsWith("rumble:")) {
		const parsed = parseCommaInts(raw.slice("rumble:".length), 3, "rumble");
		if (parsed.error) return fail(parsed.error);
		const [left, right, ms] = parsed.values;
		if (left < 0 || left > 255 || right < 0 || right > 255) return fail("rumble left/right must be 0..255");
		if (ms < 0 || ms > 65535) return fail("rumble ms must be 0..65535");
		if (ms === 0) {
			return make(
				{ type: "bridge", kind: "rumble", left, right, ms, duration_ms: 0 },
				{ bridge_command: "rumble stop" },
			);
		}
		return make(
			{ type: "bridge", kind: "rumble", left, right, ms, duration_ms: ms },
			{ bridge_command: `rumble ${left} ${right} ${ms}` },
		);
	}
	if (raw.startsWith("profile:")) {
		const arg = raw.slice("profile:".length);
		if (arg === "next" || arg === "prev") {
			return make({ type: "profile", kind: arg });
		}
		if (/^[1-5]$/.test(arg)) {
			return make({ type: "profile", kind: "select", profile: Number(arg) });
		}
		return fail(`profile action must be next, prev or 1..5, got "${arg}"`);
	}
	if (raw.startsWith("launcher:")) {
		const name = raw.slice("launcher:".length);
		const launchers = profile.launchers ?? {};
		const launcher = Object.hasOwn(launchers, name) ? launchers[name] : null;
		if (!launcher || typeof launcher.text !== "string" || launcher.text === "") {
			return fail(`launcher "${name}" has no non-empty text`);
		}
		if (/[\r\n\0]/.test(launcher.text)) return fail("launcher text must be single-line");
		return make(
			{ type: "android", kind: "launcher", name, text: launcher.text, enter: Boolean(launcher.enter) },
			{ android_command: androidTextCommand(launcher.text, Boolean(launcher.enter)) },
		);
	}
	if (raw.startsWith("text:")) {
		const text = raw.slice("text:".length);
		if (text === "") return fail("text: requires non-empty literal text");
		if (/[\r\n\0]/.test(text)) return fail("text: literal must be single-line");
		return make({ type: "android", kind: "text", text }, { android_command: androidTextCommand(text, false) });
	}
	if (raw.startsWith("line:")) {
		const text = raw.slice("line:".length);
		if (text === "") return fail("line: requires non-empty literal text");
		if (/[\r\n\0]/.test(text)) return fail("line: literal must be single-line");
		return make(
			{ type: "android", kind: "line", text, enter: true },
			{ android_command: androidTextCommand(text, true) },
		);
	}
	if (raw.startsWith("mouse:")) {
		const button = raw.slice("mouse:".length);
		if (button !== "left" && button !== "right" && button !== "middle") {
			return fail(`mouse button must be left, right or middle, got "${button}"`);
		}
		return make(
			{ type: "mouse", kind: "click", button },
			{ pointer: { dx: 0, dy: 0, button } },
		);
	}
	if (raw.startsWith("hold:mouse:")) {
		const button = raw.slice("hold:mouse:".length);
		if (button !== "left" && button !== "right" && button !== "middle") {
			return fail(`hold:mouse button must be left, right or middle, got "${button}"`);
		}
		return make(
			{ type: "mouse", kind: "hold", button },
			{ pointer: { dx: 0, dy: 0, button } },
		);
	}
	if (raw.startsWith("repeat:")) {
		const innerRaw = raw.slice("repeat:".length);
		if (innerRaw === "") return fail("repeat: requires an android action");
		const inner = resolveAction(profile, innerRaw, { profileIndex, depth: depth + 1 });
		if (!inner.ok) return fail(`repeat: ${inner.error}`);
		if (!inner.action || inner.action.type !== "android") return fail("repeat: only wraps android actions");
		return make(
			{ type: "repeat", kind: "repeat", delay_ms: 300, interval_ms: 100, inner: inner.action },
			{ android_command: inner.android_command },
		);
	}
	if (raw.startsWith("seq:")) {
		const rest = raw.slice("seq:".length).trim();
		if (rest === "") return fail("seq: requires 2 or more actions");
		const tokens = rest.split(/\s+/);
		if (tokens.length < 2) return fail("seq: requires 2 or more actions");
		const actions = [];
		for (const token of tokens) {
			if (token.startsWith("seq:")) return fail("seq: cannot nest seq:");
			const resolved = resolveAction(profile, token, { profileIndex, depth: depth + 1 });
			if (!resolved.ok) return fail(`seq: ${resolved.error}`);
			if (!resolved.action) return fail("seq: empty action is not allowed");
			actions.push(resolved);
		}
		const allAndroid = actions.every((a) => a.android_command !== null);
		const allBridge = actions.every((a) => a.bridge_command !== null);
		const steps = actions.map((a) => ({
			action: a.action,
			android_command: a.android_command,
			bridge_command: a.bridge_command,
			pointer: a.pointer,
		}));
		return make(
			{ type: "sequence", kind: "seq", actions: actions.map((a) => a.action), steps },
			{
				android_command: allAndroid ? actions.map((a) => a.android_command).join("; ") : null,
				bridge_command: allBridge ? actions.map((a) => a.bridge_command).join("; ") : null,
			},
		);
	}
	if (raw.startsWith("macro:")) {
		const parsed = parseMacroSteps(raw.slice("macro:".length));
		if (parsed.error) return fail(parsed.error);
		const androidCommand = macroAndroidCommand(parsed.steps);
		if (androidCommand === null) return fail("macro contains an unknown key");
		return make(
			{ type: "macro", kind: "macro", steps: parsed.steps },
			{ android_command: androidCommand },
		);
	}
	if (raw === "mic:toggle") {
		return make({ type: "bridge", kind: "mic-toggle" }, { bridge_command: "mic toggle" });
	}
	// Bare Android aliases (key names).
	if (Object.hasOwn(ANDROID_KEYCODES, raw)) {
		const keycode = ANDROID_KEYCODES[raw];
		return make(
			{ type: "android", kind: "key", keycode, name: raw },
			{ android_command: `input keyevent ${keycode}` },
		);
	}
	return fail(`unknown action "${raw}"`);
}

function isForbiddenLongAction(action) {
	if (!action) return false;
	if (action.type === "profile" || action.type === "repeat" || action.kind === "hold") return true;
	if (Array.isArray(action.actions)) return action.actions.some((inner) => isForbiddenLongAction(inner));
	return false;
}

function validateLongAction(profile, control, rawLong, profileIndex) {
	if (rawLong === "") return { ok: true, long: null };
	const resolved = resolveAction(profile, rawLong, { profileIndex });
	if (!resolved.ok) return { ok: false, error: resolved.error };
	if (!resolved.action) return { ok: true, long: null };
	if (isForbiddenLongAction(resolved.action)) {
		return { ok: false, error: `_long cannot be profile:, repeat: or hold: (got "${rawLong}")` };
	}
	return { ok: true, long: resolved };
}

/** Validate all populated profile tables (including inactive ones); returns errors list. */
function validateMappings(profile) {
	const errors = [];
	for (let p = 0; p < 5; p++) {
		const map = profile.all_profile_maps?.[p] ?? profile.profile_maps?.[p] ?? {};
		const keys = Object.keys(map);
		if (keys.length === 0) continue;
		const controls = new Set(keys.map((k) => (k.endsWith("_long") ? k.slice(0, -"_long".length) : k)));
		const profileIndex = Math.min(p, profile.profiles - 1);
		for (const control of controls) {
			const rawBase = map[control] ?? "";
			let baseResolved = null;
			if (rawBase !== "") {
				baseResolved = resolveAction(profile, rawBase, { profileIndex });
				if (!baseResolved.ok) {
					errors.push({ profile: p + 1, control, message: baseResolved.error });
					continue;
				}
			}
			// base repeat:/hold: ignore _long entirely (even if the _long action is invalid)
			if (isRepeatOrHold(baseResolved?.action)) continue;
			const rawLong = map[`${control}_long`];
			if (rawLong !== undefined && rawLong !== "") {
				const longCheck = validateLongAction(profile, control, rawLong, profileIndex);
				if (!longCheck.ok) errors.push({ profile: p + 1, control: `${control}_long`, message: longCheck.error });
			}
		}
	}
	return errors;
}

/** Parse a TOML profile and validate everything. Returns {ok, profile?, errors}. */
export function parseProfileToml(text) {
	const toml = parseTomlSubset(text);
	const errors = [...toml.errors];
	if (errors.length > 0) return { ok: false, errors };
	const validated = validateRawProfile(toml, errors);
	if (errors.length > 0) return { ok: false, errors };
	const profile = validated.profile;
	const mappingErrors = validateMappings(profile);
	if (mappingErrors.length > 0) {
		return {
			ok: false,
			errors: mappingErrors.map((e) => profileError(`profile ${e.profile} ${e.control}: ${e.message}`, 0)),
		};
	}
	return { ok: true, profile, errors: [] };
}

export function loadProfile(path) {
	const text = fs.readFileSync(path, "utf8");
	return parseProfileToml(text);
}

export function defaultProfile() {
	const result = parseProfileToml("");
	if (!result.ok) throw new Error("default profile failed to parse");
	return result.profile;
}

export function profileSummary(profile, active = 0) {
	return {
		name: profile.name ?? "android",
		profiles: profile.profiles,
		active,
		buttons: PROFILE_CONTROLS.length,
	};
}

export function profileCheckSummary(profile) {
	const mappingCounts = profile.profile_maps.map((map) => Object.keys(map).filter((k) => !k.endsWith("_long")).length);
	return {
		name: profile.name ?? "android",
		profiles: profile.profiles,
		long_press_ms: profile.long_press_ms,
		buttons: PROFILE_CONTROLS.length,
		mappings: mappingCounts,
		lightbar: profile.lightbar,
		profile_lightbar: profile.profile_lightbar,
		launchers: Object.keys(profile.launchers),
		touchpad: profile.touchpad,
		stick_mouse: profile.stick_mouse,
		scroll: profile.scroll,
		gyro: profile.gyro,
		rumble: profile.rumble,
	};
}

/** Resolve a control mapping (base + optional _long) for a profile index. */
export function resolveControlMapping(profile, control, profileIndex = 0) {
	const map = profile.profile_maps[profileIndex] ?? {};
	const hasBase = Object.prototype.hasOwnProperty.call(map, control);
	// Contract: PS default is profile:next unless explicitly mapped (including ps = "").
	const rawBase = hasBase ? map[control] : control === "ps" ? "profile:next" : "";
	const rawLong = map[`${control}_long`] ?? "";
	const base = rawBase === "" ? { ok: true, action: null, android_command: null, bridge_command: null, pointer: null } : resolveAction(profile, rawBase, { profileIndex });
	if (!base.ok) return { ok: false, error: base.error };
	let long = null;
	let longIgnored = false;
	if (rawLong !== "") {
		if (isRepeatOrHold(base.action)) {
			longIgnored = true;
		} else {
			const check = validateLongAction(profile, control, rawLong, profileIndex);
			if (!check.ok) return { ok: false, error: check.error };
			long = check.long;
		}
	}
	return { ok: true, base, long, longIgnored };
}

/** Stateless press/release resolution (Android `press(control, event, durationMs)` parity). */
export function resolvePress(profile, control, event, durationMs = 0, { profileIndex = 0, nowMs = 0 } = {}) {
	if (event !== "press" && event !== "release") {
		return { ok: false, code: "E_ARGUMENT", message: `event must be press or release, got "${event}"` };
	}
	if (!CONTROL_SET.has(control)) {
		return { ok: false, code: "E_ARGUMENT", message: `unknown control "${control}"` };
	}
	if (!Number.isInteger(profileIndex) || profileIndex < 0 || profileIndex >= profile.profiles) {
		return { ok: false, code: "E_ARGUMENT", message: `profileIndex must be 0..${profile.profiles - 1}` };
	}
	const idx = profileIndex;
	const mapping = resolveControlMapping(profile, control, idx);
	if (!mapping.ok) return { ok: false, code: "E_PROFILE", message: mapping.error };
	const base = mapping.base;
	const long = mapping.long;
	const hold = durationMs ?? 0;
	const result = (resolved, fields = {}) => ({
		ok: true,
		control,
		event,
		profile: idx + 1,
		action: resolved?.action ?? null,
		android_command: resolved?.android_command ?? null,
		bridge_command: resolved?.bridge_command ?? null,
		pointer: resolved?.pointer ?? null,
		...fields,
	});
	if (!base.action && !long) return result(null, { unmapped: true });
	if (event === "press") {
		if (long && hold >= profile.long_press_ms) {
			return result(long, { long: true, fires_on_release: false });
		}
		if (long) {
			return result(base, { fires_on_release: true, pending_long: true });
		}
		if (isProfileSwitchAction(base.action)) {
			return result(base, { fires_on_release: false });
		}
		if (base.action.type === "repeat") {
			return result(base, { fires_on_release: false, repeat: { delay_ms: 300, interval_ms: 100 } });
		}
		return result(base, { fires_on_release: false });
	}
	// release
	if (long) {
		if (hold >= profile.long_press_ms) {
			return result(null, { consumed_by_long: true });
		}
		return result(base, { fired_on_release: true });
	}
	if (base.action?.kind === "hold") {
		return result(base, { hold_release: true });
	}
	if (base.action?.type === "repeat") {
		return result(null, { repeat_release: true });
	}
	return result(null, { fired_on_press: true });
}

// ── Stateful long-press / repeat / profile switching ─────────────────────────────

export class ProfileSession {
	constructor(profile, { active = 0, nowMs = 0 } = {}) {
		this.profile = profile;
		this.active = Math.max(0, Math.min(profile.profiles - 1, active));
		this.nowMs = nowMs;
		this.slots = new Map();
		this.touchpadPointer = new TouchpadPointer(profile.touchpad);
		this.stickMouse = new StickMouse(profile.stick_mouse);
		this.scroll = new ScrollMapper(profile.scroll);
		this.gyro = new GyroMapper(profile.gyro);
	}

	get profileCount() {
		return this.profile.profiles;
	}

	_mapping(control) {
		return resolveControlMapping(this.profile, control, this.active);
	}

	profileState() {
		const index = this.active;
		const mask = PLAYER_LED_MASKS[index] ?? PLAYER_LED_MASKS[0];
		const override = this.profile.profile_lightbar?.[index];
		const lightbar = override
			? { red: override[0], green: override[1], blue: override[2] }
			: { ...this.profile.lightbar };
		return { active: index, profile: index + 1, player_leds_mask: mask, lightbar };
	}

	_switchProfile(action) {
		let next = this.active;
		if (action.kind === "next") next = (this.active + 1) % this.profile.profiles;
		else if (action.kind === "prev") next = (this.active + this.profile.profiles - 1) % this.profile.profiles;
		else if (action.kind === "select") {
			const idx = action.profile - 1;
			if (idx < 0 || idx >= this.profile.profiles) return { changed: false };
			next = idx;
		}
		if (next === this.active) return { changed: false };
		this.active = next;
		this.slots.clear();
		const state = this.profileState();
		const sideEffects = {
			profile_switched: true,
			player_leds_mask: state.player_leds_mask,
			lightbar: state.lightbar,
			bridge_command: this.profile.rumble?.on_profile_switch ? "rumble 0 96 60" : null,
		};
		return { changed: true, sideEffects };
	}

	_result(control, event, resolved, extra = {}) {
		return {
			ok: true,
			control,
			event,
			profile: this.active + 1,
			action: resolved?.action ?? null,
			android_command: resolved?.android_command ?? null,
			bridge_command: resolved?.bridge_command ?? null,
			pointer: resolved?.pointer ?? null,
			...extra,
		};
	}

	press(control, nowMs = this.nowMs) {
		this.nowMs = nowMs;
		const mapping = this._mapping(control);
		if (!mapping.ok) return { ok: false, code: "E_PROFILE", message: mapping.error };
		const base = mapping.base;
		const long = mapping.long;
		const slot = { down: true, startedMs: nowMs, longFired: false, base, long, repeat: null, holdActive: false };
		this.slots.set(control, slot);
		if (!base.action && !long) return this._result(control, "press", null, { fired: false, unmapped: true });
		if (long) {
			if (nowMs - slot.startedMs >= this.profile.long_press_ms) {
				slot.longFired = true;
				return this._result(control, "long", long, { fired: true, long: true });
			}
			return this._result(control, "press", base, { fired: false, pending_long: true });
		}
		if (isProfileSwitchAction(base.action)) {
			const switched = this._switchProfile(base.action);
			return this._result(control, "press", base, {
				fired: switched.changed,
				...(switched.changed ? { side_effects: switched.sideEffects } : {}),
			});
		}
		if (isRepeatOrHold(base.action)) {
			if (base.action.kind === "hold") {
				slot.holdActive = true;
				return this._result(control, "press", base, { fired: true });
			}
			// repeat: first repeat is on the next update frame, then 300/100 ms
			slot.repeat = { startedMs: nowMs, confirmed: false, pressedAt: null, lastFiredAt: null };
			return this._result(control, "press", base, { fired: false, repeat_pending: true });
		}
		return this._result(control, "press", base, { fired: true });
	}

	release(control, nowMs = this.nowMs) {
		this.nowMs = nowMs;
		const slot = this.slots.get(control);
		if (!slot) return this._result(control, "release", null, { fired: false });
		slot.down = false;
		if (slot.holdActive) {
			slot.holdActive = false;
			this.slots.delete(control);
			return this._result(control, "release", slot.base, { fired: true, hold_release: true });
		}
		if (slot.repeat) {
			slot.repeat = null;
			this.slots.delete(control);
			return this._result(control, "release", null, { fired: false, repeat_release: true });
		}
		if (slot.long) {
			this.slots.delete(control);
			if (slot.longFired) {
				return this._result(control, "release", null, { fired: false, consumed_by_long: true });
			}
			if (nowMs - slot.startedMs >= this.profile.long_press_ms) {
				// Threshold passed without an intervening update tick: the long action wins once.
				slot.longFired = true;
				return this._result(control, "long", slot.long, { fired: true, long: true, fired_on_release: true });
			}
			if (isProfileSwitchAction(slot.base.action)) {
				const switched = this._switchProfile(slot.base.action);
				return this._result(control, "release", slot.base, {
					fired: switched.changed,
					fired_on_release: true,
					...(switched.changed ? { side_effects: switched.sideEffects } : {}),
				});
			}
			const hasBase = Boolean(slot.base.action);
			return this._result(control, "release", slot.base, {
				fired: hasBase,
				fired_on_release: hasBase,
			});
		}
		this.slots.delete(control);
		return this._result(control, "release", null, { fired: false, fired_on_press: true });
	}

	/** Advance long-press and repeat timers; returns fired results. */
	update(nowMs = this.nowMs) {
		this.nowMs = nowMs;
		const fired = [];
		for (const [control, slot] of this.slots) {
			if (!slot.down) continue;
			if (slot.long && !slot.longFired && nowMs - slot.startedMs >= this.profile.long_press_ms) {
				slot.longFired = true;
				fired.push(this._result(control, "long", slot.long, { fired: true, long: true }));
			}
			if (slot.repeat) {
				const inner =
					slot.base.action?.inner ? { ...slot.base, action: slot.base.action.inner } : slot.base;
				const repeat = slot.repeat;
				if (!repeat.confirmed) {
					// Second frame confirms the press only; the first repeat is at 300 ms.
					repeat.confirmed = true;
					repeat.pressedAt = repeat.startedMs;
				}
				const sincePress = nowMs - repeat.pressedAt;
				const sinceLast = repeat.lastFiredAt === null ? null : nowMs - repeat.lastFiredAt;
				if (sincePress >= 300 && (sinceLast === null || sinceLast >= 100)) {
					repeat.lastFiredAt = nowMs;
					fired.push(this._result(control, "repeat", inner, { fired: true, repeat: true }));
				}
			}
		}
		return fired;
	}

	feedTouchpad(contacts, { click = false, nowMs = this.nowMs } = {}) {
		this.nowMs = nowMs;
		return this.touchpadPointer.feed(contacts, { click, nowMs });
	}

	feedSticks(lx, ly) {
		return this.stickMouse.feed(lx, ly);
	}

	feedScroll(rx, ry, nowMs = this.nowMs) {
		this.nowMs = nowMs;
		return this.scroll.feed(rx, ry, nowMs);
	}

	feedGyro(gyro, { nowMs = this.nowMs, activateDown = true } = {}) {
		this.nowMs = nowMs;
		return this.gyro.feed(gyro, { nowMs, activateDown });
	}
}

// ── omegag pointer math ──────────────────────────────────────────────────────────

function clamp(v, min, max) {
	return Math.min(max, Math.max(min, v));
}

export class TouchpadPointer {
	constructor(config = DEFAULT_TOUCHPAD) {
		this.config = { ...DEFAULT_TOUCHPAD, ...config };
		this.prevTouch = null;
		this.suppressionFrames = 0;
		this.accelX = 0;
		this.accelY = 0;
		this.speed = 0;
		this.lastMs = null;
	}

	reset() {
		this.prevTouch = null;
		this.accelX = 0;
		this.accelY = 0;
		this.speed = 0;
		this.lastMs = null;
	}

	/**
	 * Feed the two hardware slots ([{active,x,y},{active,x,y}]) and click bit.
	 * Returns {dx,dy} or null. First contact emits no motion; click suppresses that frame + 2 after.
	 */
	feed(contacts, { click = false, nowMs = 0 } = {}) {
		if (!this.config.enabled) {
			this.reset();
			this.suppressionFrames = 0;
			return null;
		}
		if (click) this.suppressionFrames = 3;
		else this.suppressionFrames = Math.max(0, this.suppressionFrames - 1);
		let slots;
		if (Array.isArray(contacts) && contacts.some((c) => c && typeof c.slot === "number")) {
			slots = [null, null];
			for (const c of contacts) {
				if (c && (c.slot === 0 || c.slot === 1)) slots[c.slot] = c;
			}
		} else {
			slots = [contacts?.[0] ?? null, contacts?.[1] ?? null];
		}
		let slot = null;
		if (this.prevTouch !== null && slots[this.prevTouch.slot]?.active) slot = this.prevTouch.slot;
		else if (slots[0]?.active) slot = 0;
		else if (slots[1]?.active) slot = 1;
		if (slot === null) {
			this.reset();
			return null;
		}
		if (this.prevTouch === null || this.prevTouch.slot !== slot) this.reset();
		const point = slots[slot];
		let dx = 0;
		let dy = 0;
		if (this.prevTouch !== null && this.suppressionFrames === 0) {
			const rawDx = point.x - this.prevTouch.x;
			const rawDy = point.y - this.prevTouch.y;
			if (this.config.acceleration) {
				const dt = this.lastMs !== null ? (nowMs - this.lastMs) / 1000 : 0;
				if (dt > 0) {
					const distance = Math.hypot(rawDx, rawDy);
					const speed = distance / dt;
					this.speed = this.speed === 0 ? speed : 0.5 * speed + 0.5 * this.speed;
				}
				const t = clamp((this.speed - 300) / (4000 - 300), 0, 1);
				const smoothstep = t * t * (3 - 2 * t);
				const gain = this.config.sensitivity * (0.35 + 1.25 * smoothstep);
				this.accelX += rawDx * gain;
				this.accelY += rawDy * gain;
				dx = Math.trunc(this.accelX);
				dy = Math.trunc(this.accelY);
				this.accelX -= dx;
				this.accelY -= dy;
			} else {
				dx = Math.trunc(rawDx * this.config.sensitivity);
				dy = Math.trunc(rawDy * this.config.sensitivity);
			}
		}
		this.prevTouch = { slot, x: point.x, y: point.y };
		this.lastMs = nowMs;
		if (dx !== 0 || dy !== 0) return { dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy };
		return null;
	}
}

export class StickMouse {
	constructor(config = DEFAULT_STICK_MOUSE) {
		this.config = { ...DEFAULT_STICK_MOUSE, ...config };
		this.accX = 0;
		this.accY = 0;
	}

	feed(lx, ly) {
		if (!this.config.enabled) return null;
		let dxRaw = lx - 128;
		let dyRaw = ly - 128;
		if (Math.abs(dxRaw) < this.config.dead_zone) dxRaw = 0;
		if (Math.abs(dyRaw) < this.config.dead_zone) dyRaw = 0;
		if (dxRaw === 0 && dyRaw === 0) {
			this.accX = 0;
			this.accY = 0;
			return null;
		}
		const nx = clamp(dxRaw / 127, -1, 1);
		const ny = clamp(dyRaw / 127, -1, 1);
		const curve = (n) => Math.sign(n) * Math.abs(clamp(n, -1, 1)) ** 1.7;
		this.accX = Math.fround(this.accX + curve(nx) * this.config.sensitivity);
		this.accY = Math.fround(this.accY + curve(ny) * this.config.sensitivity);
		const dx = Math.trunc(this.accX);
		const dy = Math.trunc(this.accY);
		if (dx !== 0 || dy !== 0) {
			this.accX = Math.fround(this.accX - dx);
			this.accY = Math.fround(this.accY - dy);
			return { dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy };
		}
		return null;
	}
}

export class ScrollMapper {
	constructor(config = DEFAULT_SCROLL) {
		this.config = { ...DEFAULT_SCROLL, ...config };
		this.lastScrollAt = null;
	}

	feed(rx, ry, nowMs) {
		let dx = rx - 128;
		let dy = ry - 128;
		if (Math.abs(dx) < this.config.dead_zone) dx = 0;
		if (Math.abs(dy) < this.config.dead_zone) dy = 0;
		if (!this.config.horizontal) dx = 0;
		if (dx === 0 && dy === 0) {
			this.lastScrollAt = null;
			return null;
		}
		const maxDeflection = Math.min(Math.max(Math.abs(dx), Math.abs(dy)) / 127, 1);
		const intervalMs = 200 - Math.trunc(170 * maxDeflection);
		if (this.lastScrollAt !== null && nowMs - this.lastScrollAt < intervalMs) return null;
		const vertical = dy === 0 ? 0 : Math.trunc(clamp(dy / -127, -1, 1) * this.config.sensitivity * 120);
		const horizontal = dx === 0 ? 0 : Math.trunc(clamp(dx / 127, -1, 1) * this.config.sensitivity * 120);
		if (vertical !== 0 || horizontal !== 0) {
			this.lastScrollAt = nowMs;
			return { horizontal: horizontal === 0 ? 0 : horizontal, vertical: vertical === 0 ? 0 : vertical };
		}
		return null;
	}
}

export class GyroMapper {
	constructor(config = DEFAULT_GYRO) {
		this.config = { ...DEFAULT_GYRO, ...config };
		this.lastMs = null;
		this.accX = 0;
		this.accY = 0;
	}

	feed(gyro, { nowMs = 0, activateDown = true } = {}) {
		const cfg = this.config;
		if (!cfg.enabled || !gyro) {
			this.lastMs = null;
			this.accX = 0;
			this.accY = 0;
			return null;
		}
		const [pitch, yaw] = gyro;
		const active =
			((pitch !== 0 && Math.abs(pitch) >= cfg.dead_zone) || (yaw !== 0 && Math.abs(yaw) >= cfg.dead_zone)) &&
			(cfg.activate === "" || activateDown);
		if (!active) {
			this.lastMs = null;
			this.accX = 0;
			this.accY = 0;
			return null;
		}
		const previous = this.lastMs;
		this.lastMs = nowMs;
		if (previous === null) return null;
		const dt = (nowMs - previous) / 1000;
		const yawEff = Math.abs(yaw) < cfg.dead_zone ? 0 : yaw;
		const pitchEff = Math.abs(pitch) < cfg.dead_zone ? 0 : pitch;
		const signX = cfg.invert_x ? 1 : -1;
		const signY = cfg.invert_y ? -1 : 1;
		this.accX += yawEff * dt * cfg.sensitivity * signX;
		this.accY += pitchEff * dt * cfg.sensitivity * signY;
		const dx = Math.trunc(this.accX);
		const dy = Math.trunc(this.accY);
		if (dx !== 0 || dy !== 0) {
			this.accX -= dx;
			this.accY -= dy;
			return { dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy };
		}
		return null;
	}
}
