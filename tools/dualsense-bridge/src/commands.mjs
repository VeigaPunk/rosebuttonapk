// Strict bridge command grammar (CONTRACT.md §1). ASCII lowercase keywords, decimal integers,
// whitespace-separated tokens, entire line must match.
// Errors: {ok:false, code:"E_EMPTY"|"E_SYNTAX"|"E_UNKNOWN"|"E_RANGE"|"E_ARGUMENT", message}.

export const COMMAND_ERROR_CODES = Object.freeze([
	"E_EMPTY",
	"E_SYNTAX",
	"E_UNKNOWN",
	"E_RANGE",
	"E_ARGUMENT",
]);

function fail(code, message) {
	return { ok: false, code, message };
}

function parseInteger(token, name, min, max) {
	if (!/^-?\d+$/.test(token)) {
		return { error: fail("E_SYNTAX", `${name} must be a decimal integer, got "${token}"`) };
	}
	const value = Number(token);
	if (!Number.isSafeInteger(value)) {
		return { error: fail("E_RANGE", `${name} out of range ${min}..${max}: ${token}`) };
	}
	if (value < min || value > max) {
		return { error: fail("E_RANGE", `${name} out of range ${min}..${max}: ${token}`) };
	}
	return { value };
}

function checkArity(tokens, min, max, usage) {
	if (tokens.length < min || tokens.length > max) {
		return fail("E_SYNTAX", `expected: ${usage}`);
	}
	return null;
}

export function parseCommand(line) {
	if (typeof line !== "string") return fail("E_SYNTAX", "command must be a string");
	const trimmed = line.trim();
	if (trimmed === "") return fail("E_EMPTY", "command is empty");
	const tokens = trimmed.split(/\s+/);
	const keyword = tokens[0];

	if (keyword === "rumble") {
		if (tokens.length >= 2 && tokens[1] === "stop") {
			if (tokens.length !== 2) return fail("E_SYNTAX", "expected: rumble stop");
			return {
				ok: true,
				command: { name: "rumble", args: { stop: true }, duration_ms: 0 },
			};
		}
		const arity = checkArity(tokens, 4, 5, "rumble <left 0..255> <right 0..255> <duration_ms 1..65535> [v1|v2]");
		if (arity) return arity;
		const left = parseInteger(tokens[1], "left", 0, 255);
		if (left.error) return left.error;
		const right = parseInteger(tokens[2], "right", 0, 255);
		if (right.error) return right.error;
		const duration = parseInteger(tokens[3], "duration_ms", 1, 65535);
		if (duration.error) return duration.error;
		let variant = "v2";
		if (tokens.length === 5) {
			if (tokens[4] !== "v1" && tokens[4] !== "v2") {
				return fail("E_ARGUMENT", `rumble variant must be v1 or v2, got "${tokens[4]}"`);
			}
			variant = tokens[4];
		}
		return {
			ok: true,
			command: {
				name: "rumble",
				args: { left: left.value, right: right.value, variant },
				duration_ms: duration.value,
			},
		};
	}

	if (keyword === "trigger") {
		if (tokens.length < 3) return fail("E_SYNTAX", "expected: trigger <l2|r2> <mode> ...");
		const side = tokens[1];
		if (side !== "l2" && side !== "r2") {
			return fail("E_ARGUMENT", `trigger side must be l2 or r2, got "${side}"`);
		}
		const mode = tokens[2];
		if (mode === "off") {
			if (tokens.length !== 3) return fail("E_SYNTAX", "expected: trigger <l2|r2> off");
			return { ok: true, command: { name: "trigger", args: { side, mode: "off" } } };
		}
		if (mode === "feedback") {
			const arity = checkArity(tokens, 5, 5, "trigger <l2|r2> feedback <mask 0..1023> <strength 0..7>");
			if (arity) return arity;
			const mask = parseInteger(tokens[3], "mask", 0, 1023);
			if (mask.error) return mask.error;
			const strength = parseInteger(tokens[4], "strength", 0, 7);
			if (strength.error) return strength.error;
			return {
				ok: true,
				command: { name: "trigger", args: { side, mode: "feedback", mask: mask.value, strength: strength.value } },
			};
		}
		if (mode === "weapon") {
			const arity = checkArity(tokens, 6, 6, "trigger <l2|r2> weapon <start 0..9> <end 0..9> <strength 1..8>");
			if (arity) return arity;
			const start = parseInteger(tokens[3], "start", 0, 9);
			if (start.error) return start.error;
			const end = parseInteger(tokens[4], "end", 0, 9);
			if (end.error) return end.error;
			const strength = parseInteger(tokens[5], "strength", 1, 8);
			if (strength.error) return strength.error;
			return {
				ok: true,
				command: {
					name: "trigger",
					args: { side, mode: "weapon", start: start.value, end: end.value, strength: strength.value },
				},
			};
		}
		if (mode === "vibration") {
			const arity = checkArity(
				tokens,
				6,
				6,
				"trigger <l2|r2> vibration <mask 0..1023> <amplitude 0..7> <frequency 0..255>",
			);
			if (arity) return arity;
			const mask = parseInteger(tokens[3], "mask", 0, 1023);
			if (mask.error) return mask.error;
			const amplitude = parseInteger(tokens[4], "amplitude", 0, 7);
			if (amplitude.error) return amplitude.error;
			const frequency = parseInteger(tokens[5], "frequency", 0, 255);
			if (frequency.error) return frequency.error;
			return {
				ok: true,
				command: {
					name: "trigger",
					args: {
						side,
						mode: "vibration",
						mask: mask.value,
						amplitude: amplitude.value,
						frequency: frequency.value,
					},
				},
			};
		}
		if (mode === "simple-feedback") {
			const arity = checkArity(tokens, 5, 5, "trigger <l2|r2> simple-feedback <position 0..9> <strength 0..7>");
			if (arity) return arity;
			const position = parseInteger(tokens[3], "position", 0, 9);
			if (position.error) return position.error;
			const strength = parseInteger(tokens[4], "strength", 0, 7);
			if (strength.error) return strength.error;
			return {
				ok: true,
				command: {
					name: "trigger",
					args: { side, mode: "simple-feedback", position: position.value, strength: strength.value },
				},
			};
		}
		if (mode === "simple-weapon") {
			const arity = checkArity(tokens, 6, 6, "trigger <l2|r2> simple-weapon <start 0..9> <end 0..9> <strength 0..7>");
			if (arity) return arity;
			const start = parseInteger(tokens[3], "start", 0, 9);
			if (start.error) return start.error;
			const end = parseInteger(tokens[4], "end", 0, 9);
			if (end.error) return end.error;
			const strength = parseInteger(tokens[5], "strength", 0, 7);
			if (strength.error) return strength.error;
			return {
				ok: true,
				command: {
					name: "trigger",
					args: { side, mode: "simple-weapon", start: start.value, end: end.value, strength: strength.value },
				},
			};
		}
		return fail("E_UNKNOWN", `unknown trigger mode "${mode}"`);
	}

	if (keyword === "lightbar") {
		const arity = checkArity(tokens, 4, 4, "lightbar <r 0..255> <g 0..255> <b 0..255>");
		if (arity) return arity;
		const red = parseInteger(tokens[1], "r", 0, 255);
		if (red.error) return red.error;
		const green = parseInteger(tokens[2], "g", 0, 255);
		if (green.error) return green.error;
		const blue = parseInteger(tokens[3], "b", 0, 255);
		if (blue.error) return blue.error;
		return {
			ok: true,
			command: { name: "lightbar", args: { red: red.value, green: green.value, blue: blue.value } },
		};
	}

	if (keyword === "player-leds") {
		const arity = checkArity(tokens, 2, 3, "player-leds <mask 0..31> [instant]");
		if (arity) return arity;
		const mask = parseInteger(tokens[1], "mask", 0, 31);
		if (mask.error) return mask.error;
		let instant = false;
		if (tokens.length === 3) {
			if (tokens[2] !== "instant") return fail("E_ARGUMENT", `player-leds modifier must be "instant", got "${tokens[2]}"`);
			instant = true;
		}
		return { ok: true, command: { name: "player-leds", args: { mask: mask.value, instant } } };
	}

	if (keyword === "haptic-power") {
		const arity = checkArity(tokens, 2, 2, "haptic-power <level 0..7>");
		if (arity) return arity;
		const level = parseInteger(tokens[1], "level", 0, 7);
		if (level.error) return level.error;
		return { ok: true, command: { name: "haptic-power", args: { level: level.value } } };
	}

	if (keyword === "audio") {
		if (tokens.length < 2) return fail("E_SYNTAX", "expected: audio <path|speaker-volume|headphone-volume|preamp> ...");
		const target = tokens[1];
		if (target === "path") {
			if (tokens.length !== 3) return fail("E_SYNTAX", "expected: audio path <headphones|speaker>");
			const path = tokens[2];
			if (path !== "headphones" && path !== "speaker") {
				return fail("E_ARGUMENT", `audio path must be headphones or speaker, got "${path}"`);
			}
			return { ok: true, command: { name: "audio", args: { target: "path", path } } };
		}
		if (target === "speaker-volume" || target === "headphone-volume" || target === "preamp") {
			if (tokens.length !== 3) return fail("E_SYNTAX", `expected: audio ${target} <value>`);
			const max = target === "speaker-volume" ? 255 : target === "headphone-volume" ? 127 : 7;
			const name = target === "preamp" ? "gain" : "value";
			const value = parseInteger(tokens[2], name, 0, max);
			if (value.error) return value.error;
			const args = { target, [name]: value.value };
			return { ok: true, command: { name: "audio", args } };
		}
		return fail("E_UNKNOWN", `unknown audio target "${target}"`);
	}

	if (keyword === "stop-all") {
		const arity = checkArity(tokens, 1, 1, "stop-all");
		if (arity) return arity;
		return { ok: true, command: { name: "stop-all", args: {} } };
	}

	if (keyword === "mic") {
		const arity = checkArity(tokens, 2, 2, "mic <toggle|mute|unmute>");
		if (arity) return arity;
		const action = tokens[1];
		if (action !== "toggle" && action !== "mute" && action !== "unmute") {
			return fail("E_ARGUMENT", `mic action must be toggle, mute or unmute, got "${action}"`);
		}
		return { ok: true, command: { name: "mic", args: { action } } };
	}

	return fail("E_UNKNOWN", `unknown command "${keyword}"`);
}

export function isBridgeCommand(line) {
	return parseCommand(line).ok;
}

/** Reconstruct the canonical command line from a parsed command object. */
export function formatCommand(command) {
	if (!command || typeof command !== "object" || typeof command.name !== "string") return "";
	const { name, args = {} } = command;
	switch (name) {
		case "rumble":
			if (args.stop) return "rumble stop";
			return `rumble ${args.left} ${args.right} ${command.duration_ms ?? 0}${args.variant === "v1" ? " v1" : ""}`;
		case "trigger": {
			switch (args.mode) {
				case "off":
					return `trigger ${args.side} off`;
				case "feedback":
					return `trigger ${args.side} feedback ${args.mask} ${args.strength}`;
				case "weapon":
					return `trigger ${args.side} weapon ${args.start} ${args.end} ${args.strength}`;
				case "vibration":
					return `trigger ${args.side} vibration ${args.mask} ${args.amplitude} ${args.frequency}`;
				case "simple-feedback":
					return `trigger ${args.side} simple-feedback ${args.position} ${args.strength}`;
				case "simple-weapon":
					return `trigger ${args.side} simple-weapon ${args.start} ${args.end} ${args.strength}`;
				default:
					return `trigger ${args.side} ${args.mode}`;
			}
		}
		case "lightbar":
			return `lightbar ${args.red} ${args.green} ${args.blue}`;
		case "player-leds":
			return `player-leds ${args.mask}${args.instant ? " instant" : ""}`;
		case "haptic-power":
			return `haptic-power ${args.level}`;
		case "audio":
			if (args.target === "path") return `audio path ${args.path}`;
			if (args.target === "preamp") return `audio preamp ${args.gain}`;
			return `audio ${args.target} ${args.value}`;
		case "stop-all":
			return "stop-all";
		case "mic":
			return `mic ${args.action}`;
		default:
			return name;
	}
}
