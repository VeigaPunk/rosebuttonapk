// DualSense output reports, trigger effect blocks, valid flags, force state and output parser.
// Normative source: CONTRACT.md §1 "Output reports and force component".
import { appendCrc32, asBytes, checkCrc32, fromHex, PS_OUTPUT_CRC_SEED, toHex } from "./reports.mjs";
import { formatCommand, parseCommand } from "./commands.mjs";

export const COMMON_BYTES = 47;
export const USB_OUTPUT_BYTES = 48;
export const BT_OUTPUT_BYTES = 78;
export const TRIGGER_BLOCK_BYTES = 11;

export const COMMON_OFFSET = Object.freeze({
	valid_flag0: 0,
	valid_flag1: 1,
	motor_right: 2,
	motor_left: 3,
	headphone_volume: 4,
	speaker_volume: 5,
	mic_volume: 6,
	audio_control: 7,
	mute_button_led: 8,
	power_save_control: 9,
	r2_trigger_effect: 10,
	l2_trigger_effect: 21,
	haptic_power_level: 36,
	audio_control2: 37,
	valid_flag2: 38,
	lightbar_setup: 41,
	led_brightness: 42,
	player_leds: 43,
	lightbar_red: 44,
	lightbar_green: 45,
	lightbar_blue: 46,
});

export const FLAG0 = Object.freeze({
	RUMBLE_V1: 0x01,
	RUMBLE_V2_SELECT: 0x02,
	R2_TRIGGER: 0x04,
	L2_TRIGGER: 0x08,
	SPEAKER_VOLUME: 0x20,
	MIC_VOLUME: 0x40,
	AUDIO_CONTROL: 0x80,
});

export const FLAG1 = Object.freeze({
	MIC_MUTE_LED: 0x01,
	POWER_SAVE: 0x02,
	LIGHTBAR: 0x04,
	RELEASE_LEDS: 0x08,
	PLAYER_LEDS: 0x10,
	PLAYER_LEDS_INSTANT: 0x20,
	HAPTIC_POWER: 0x40,
	AUDIO_CONTROL2: 0x80,
});

export const FLAG2 = Object.freeze({
	LIGHTBAR_SETUP: 0x02,
	RUMBLE_V2: 0x04,
});

export const TRIGGER_MODE = Object.freeze({
	off: 0x05,
	feedback: 0x21,
	weapon: 0x25,
	vibration: 0x26,
	"simple-feedback": 0x01,
	"simple-weapon": 0x02,
});

export const TRIGGER_MODE_NAMES = Object.freeze({
	0x05: "off",
	0x21: "feedback",
	0x25: "weapon",
	0x26: "vibration",
	0x01: "simple-feedback",
	0x02: "simple-weapon",
});

function packZones(zones) {
	let value = 0;
	for (let i = 0; i < 10; i++) value |= (zones[i] & 0x07) << (3 * i);
	return [
		value & 0xff,
		(value >>> 8) & 0xff,
		(value >>> 16) & 0xff,
		(value >>> 24) & 0x3f,
	];
}

function unpackZones(bytes, offset) {
	const value =
		(bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | ((bytes[offset + 3] & 0x3f) << 24)) >>> 0;
	const zones = [];
	for (let i = 0; i < 10; i++) zones.push((value >>> (3 * i)) & 0x07);
	return zones;
}

/** Encode an 11-byte adaptive trigger effect block from a normalized spec. */
export function encodeTriggerEffect(spec) {
	const block = new Uint8Array(TRIGGER_BLOCK_BYTES);
	if (!spec || typeof spec !== "object") throw new Error("trigger effect spec required");
	switch (spec.mode) {
		case "off":
			block[0] = TRIGGER_MODE.off;
			return block;
		case "feedback": {
			const mask = spec.mask & 0x3ff;
			block[0] = TRIGGER_MODE.feedback;
			block[1] = mask & 0xff;
			block[2] = (mask >> 8) & 0x03;
			const zones = [];
			for (let i = 0; i < 10; i++) zones.push(mask & (1 << i) ? spec.strength & 0x07 : 0);
			block.set(packZones(zones), 3);
			return block;
		}
		case "weapon":
			block[0] = TRIGGER_MODE.weapon;
			block[1] = spec.start & 0xff;
			block[2] = spec.end & 0xff;
			block[3] = (spec.strength - 1) & 0x07;
			return block;
		case "vibration": {
			const mask = spec.mask & 0x3ff;
			block[0] = TRIGGER_MODE.vibration;
			block[1] = mask & 0xff;
			block[2] = (mask >> 8) & 0x03;
			const zones = [];
			for (let i = 0; i < 10; i++) zones.push(mask & (1 << i) ? spec.amplitude & 0x07 : 0);
			block.set(packZones(zones), 3);
			block[9] = spec.frequency & 0xff;
			return block;
		}
		case "simple-feedback":
			block[0] = TRIGGER_MODE["simple-feedback"];
			block[1] = spec.position & 0xff;
			block[2] = spec.strength & 0x07;
			return block;
		case "simple-weapon":
			block[0] = TRIGGER_MODE["simple-weapon"];
			block[1] = spec.start & 0xff;
			block[2] = spec.end & 0xff;
			block[3] = spec.strength & 0x07;
			return block;
		default:
			throw new Error(`unknown trigger effect mode "${spec.mode}"`);
	}
}

/** Decode any 11-byte trigger effect block; unknown modes return {mode:"unknown", raw_hex}. */
export function decodeTriggerEffect(input) {
	const bytes = asBytes(input, "trigger effect");
	if (bytes.length !== TRIGGER_BLOCK_BYTES) {
		throw new Error(`trigger effect block must be ${TRIGGER_BLOCK_BYTES} bytes, got ${bytes.length}`);
	}
	const mode = bytes[0];
	const rawHex = toHex(bytes);
	switch (mode) {
		case TRIGGER_MODE.off:
			return { mode: "off" };
		case TRIGGER_MODE.feedback: {
			const mask = (bytes[1] | ((bytes[2] & 0x03) << 8)) & 0x3ff;
			const strengths = unpackZones(bytes, 3);
			return { mode: "feedback", mask, strengths, zones: strengths };
		}
		case TRIGGER_MODE.weapon:
			return {
				mode: "weapon",
				start: bytes[1],
				end: bytes[2],
				strength: (bytes[3] & 0x07) + 1,
			};
		case TRIGGER_MODE.vibration: {
			const mask = (bytes[1] | ((bytes[2] & 0x03) << 8)) & 0x3ff;
			const amplitudes = unpackZones(bytes, 3);
			return { mode: "vibration", mask, amplitudes, frequency: bytes[9], zones: amplitudes };
		}
		case TRIGGER_MODE["simple-feedback"]:
			return { mode: "simple-feedback", position: bytes[1], strength: bytes[2] & 0x07 };
		case TRIGGER_MODE["simple-weapon"]:
			return { mode: "simple-weapon", start: bytes[1], end: bytes[2], strength: bytes[3] & 0x07 };
		default:
			return { mode: "unknown", raw_hex: rawHex };
	}
}

export function buildUsbOutputFrame(common) {
	if (common.length !== COMMON_BYTES) throw new Error(`common block must be ${COMMON_BYTES} bytes`);
	const frame = new Uint8Array(USB_OUTPUT_BYTES);
	frame[0] = 0x02;
	frame.set(common, 1);
	return frame;
}

export function buildBtOutputFrame(common, seq = 0) {
	if (common.length !== COMMON_BYTES) throw new Error(`common block must be ${COMMON_BYTES} bytes`);
	const body = new Uint8Array(74);
	body[0] = 0x31;
	body[1] = ((seq & 0x0f) << 4) | 0x00;
	body[2] = 0x10;
	body.set(common, 3);
	// bytes 50..73 are 24 zero bytes (body already zeroed)
	return appendCrc32(PS_OUTPUT_CRC_SEED, body);
}

function readAudioPath(common) {
	const bits = (common[COMMON_OFFSET.audio_control] >> 4) & 0x03;
	return bits === 3 ? "speaker" : "headphones";
}

function validFlags(common) {
	return { flag0: common[COMMON_OFFSET.valid_flag0], flag1: common[COMMON_OFFSET.valid_flag1], flag2: common[COMMON_OFFSET.valid_flag2] };
}

/** Build human-readable force-driven interpretation records from a 47-byte common block. */
export function interpretCommon(common) {
	const flags = validFlags(common);
	const records = [];
	const f0 = flags.flag0;
	const f1 = flags.flag1;
	const f2 = flags.flag2;
	const left = common[COMMON_OFFSET.motor_left];
	const right = common[COMMON_OFFSET.motor_right];
	if (f0 & (FLAG0.RUMBLE_V1 | FLAG0.RUMBLE_V2_SELECT) || f2 & FLAG2.RUMBLE_V2) {
		records.push({
			kind: "rumble",
			summary: `rumble motors left=${left} right=${right} (${f2 & FLAG2.RUMBLE_V2 ? "v2" : "v1"})`,
			detail: { left, right, v1: Boolean(f0 & FLAG0.RUMBLE_V1), v2: Boolean(f2 & FLAG2.RUMBLE_V2) },
		});
	}
	if (f0 & FLAG0.R2_TRIGGER) {
		const effect = decodeTriggerEffect(common.subarray(10, 21));
		records.push({ kind: "trigger", summary: `trigger r2 ${effect.mode}`, detail: { side: "r2", effect } });
	}
	if (f0 & FLAG0.L2_TRIGGER) {
		const effect = decodeTriggerEffect(common.subarray(21, 32));
		records.push({ kind: "trigger", summary: `trigger l2 ${effect.mode}`, detail: { side: "l2", effect } });
	}
	if (f1 & FLAG1.LIGHTBAR || f2 & FLAG2.LIGHTBAR_SETUP) {
		const red = common[COMMON_OFFSET.lightbar_red];
		const green = common[COMMON_OFFSET.lightbar_green];
		const blue = common[COMMON_OFFSET.lightbar_blue];
		records.push({
			kind: "lightbar",
			summary: `lightbar rgb(${red},${green},${blue})`,
			detail: { red, green, blue, setup: common[COMMON_OFFSET.lightbar_setup] },
		});
	}
	if (f1 & FLAG1.PLAYER_LEDS) {
		const raw = common[COMMON_OFFSET.player_leds];
		const mask = raw & 0x1f;
		const instant = Boolean(raw & 0x20);
		records.push({
			kind: "player-leds",
			summary: `player-leds mask=0x${mask.toString(16).padStart(2, "0")}${instant ? " instant" : ""}`,
			detail: { mask, instant },
		});
	}
	if (f1 & FLAG1.HAPTIC_POWER) {
		const level = common[COMMON_OFFSET.haptic_power_level] & 0x07;
		records.push({ kind: "haptic-power", summary: `haptic power level ${level}`, detail: { level } });
	}
	if (f0 & FLAG0.AUDIO_CONTROL) {
		const path = readAudioPath(common);
		records.push({
			kind: "audio",
			summary: `audio path ${path}, headphone volume ${common[COMMON_OFFSET.headphone_volume]}`,
			detail: { path, headphone_volume: common[COMMON_OFFSET.headphone_volume] },
		});
	}
	if (f0 & FLAG0.SPEAKER_VOLUME) {
		records.push({
			kind: "audio",
			summary: `speaker volume ${common[COMMON_OFFSET.speaker_volume]}`,
			detail: { speaker_volume: common[COMMON_OFFSET.speaker_volume] },
		});
	}
	if (f1 & FLAG1.AUDIO_CONTROL2) {
		records.push({
			kind: "audio",
			summary: `audio preamp gain ${common[COMMON_OFFSET.audio_control2] & 0x07}`,
			detail: { preamp_gain: common[COMMON_OFFSET.audio_control2] & 0x07 },
		});
	}
	if (f1 & FLAG1.POWER_SAVE || f0 & FLAG0.MIC_VOLUME) {
		const muted = Boolean(common[COMMON_OFFSET.power_save_control] & 0x10);
		const micVolume = common[COMMON_OFFSET.mic_volume];
		records.push({
			kind: "mic",
			summary: `mic ${muted ? "muted" : "unmuted"} (mic_volume=${micVolume})`,
			detail: { muted, mic_volume: micVolume, power_save_control: common[COMMON_OFFSET.power_save_control] },
		});
	}
	return records;
}

function outputView(common, extra) {
	const flags = validFlags(common);
	return {
		valid_flags: flags,
		motors: { left: common[COMMON_OFFSET.motor_left], right: common[COMMON_OFFSET.motor_right] },
		triggers: {
			l2: decodeTriggerEffect(common.subarray(21, 32)),
			r2: decodeTriggerEffect(common.subarray(10, 21)),
		},
		lightbar: {
			red: common[COMMON_OFFSET.lightbar_red],
			green: common[COMMON_OFFSET.lightbar_green],
			blue: common[COMMON_OFFSET.lightbar_blue],
		},
		player_leds: {
			mask: common[COMMON_OFFSET.player_leds] & 0x1f,
			instant: Boolean(common[COMMON_OFFSET.player_leds] & 0x20),
		},
		haptic_power_level: common[COMMON_OFFSET.haptic_power_level] & 0x07,
		audio: {
			path: readAudioPath(common),
			speaker_volume: common[COMMON_OFFSET.speaker_volume],
			headphone_volume: common[COMMON_OFFSET.headphone_volume],
			preamp_gain: common[COMMON_OFFSET.audio_control2] & 0x07,
			mic_volume: common[COMMON_OFFSET.mic_volume],
			audio_control: common[COMMON_OFFSET.audio_control],
			audio_control2: common[COMMON_OFFSET.audio_control2],
		},
		lightbar_setup: common[COMMON_OFFSET.lightbar_setup],
		led_brightness: common[COMMON_OFFSET.led_brightness],
		interpretations: interpretCommon(common),
		...extra,
	};
}

/** Parse a USB 48..63 B output report or BT 78 B output report. */
export function parseOutputReport(input) {
	const bytes = asBytes(input, "output report");
	if (bytes.length === BT_OUTPUT_BYTES) {
		if (bytes[0] !== 0x31) throw new Error(`BT output report id 0x${bytes[0].toString(16)} is not 0x31`);
		const crc = checkCrc32(PS_OUTPUT_CRC_SEED, bytes);
		if (!crc.ok) throw new Error("Bluetooth output 0x31 payload: CRC mismatch");
		// Kernel/SDL header is [seq_tag (high nibble), 0x10]; DS4Windows header is [0x02].
		const dwFraming = bytes[1] === 0x02;
		const base = dwFraming ? 2 : 3;
		const common = bytes.subarray(base, base + 47);
		const trailing = bytes.subarray(base + 47, 74);
		return outputView(common, {
			transport: "bt",
			length: bytes.length,
			framing: dwFraming ? "ds4windows" : "kernel-sdl",
			seq_tag: dwFraming ? 0 : (bytes[1] >> 4) & 0x0f,
			seq_low_nibble: dwFraming ? 0 : bytes[1] & 0x0f,
			tag: dwFraming ? 0 : bytes[2],
			crc_ok: true,
			common_hex: toHex(common),
			reserved_hex: toHex(trailing),
		});
	}
	if (bytes.length >= USB_OUTPUT_BYTES && bytes.length <= 63) {
		if (bytes[0] !== 0x02) throw new Error(`USB output report id 0x${bytes[0].toString(16)} is not 0x02`);
		const common = bytes.subarray(1, 48);
		const extra = bytes.length > USB_OUTPUT_BYTES ? toHex(bytes.subarray(USB_OUTPUT_BYTES)) : undefined;
		return outputView(common, {
			transport: "usb",
			length: bytes.length,
			common_hex: toHex(common),
			...(extra === undefined ? {} : { trailing_hex: extra }),
		});
	}
	throw new Error(
		`output report is ${bytes.length} bytes, expected ${USB_OUTPUT_BYTES}..63 (USB 0x02) or ${BT_OUTPUT_BYTES} (BT 0x31)`,
	);
}

/** Mutable bridge force state with accumulated valid flags and BT sequence counter. */
export class ForceState {
	constructor() {
		this.common = new Uint8Array(COMMON_BYTES);
		this.btSeq = 0;
		this.lastCommand = null;
		this.history = [];
		this.frames = { usb: null, bt: null };
	}

	get flag0() {
		return this.common[COMMON_OFFSET.valid_flag0];
	}
	set flag0(v) {
		this.common[COMMON_OFFSET.valid_flag0] = v & 0xff;
	}
	get flag1() {
		return this.common[COMMON_OFFSET.valid_flag1];
	}
	set flag1(v) {
		this.common[COMMON_OFFSET.valid_flag1] = v & 0xff;
	}
	get flag2() {
		return this.common[COMMON_OFFSET.valid_flag2];
	}
	set flag2(v) {
		this.common[COMMON_OFFSET.valid_flag2] = v & 0xff;
	}

	_buildFrames(advance) {
		const usb = buildUsbOutputFrame(this.common);
		const bt = buildBtOutputFrame(this.common, this.btSeq);
		if (advance) {
			this.btSeq = (this.btSeq + 1) & 0x0f;
			this.frames = { usb, bt };
		}
		return { usb, bt };
	}

	_interpret(command) {
		const { name, args = {} } = command;
		switch (name) {
			case "rumble": {
				if (args.stop) {
					return {
						kind: "rumble",
						summary: "rumble stop: motors off",
						detail: { stop: true, left: 0, right: 0 },
					};
				}
				return {
					kind: "rumble",
					summary: `rumble left=${args.left} right=${args.right} for ${command.duration_ms} ms (${args.variant})`,
					detail: { ...args, duration_ms: command.duration_ms },
				};
			}
			case "trigger": {
				const effect =
					args.mode === "off"
						? { mode: "off" }
						: {
								mode: args.mode,
								...Object.fromEntries(Object.entries(args).filter(([k]) => k !== "side" && k !== "mode")),
							};
				const detailText = Object.entries(effect)
					.filter(([k]) => k !== "mode")
					.map(([k, v]) => `${k}=${v}`)
					.join(" ");
				return {
					kind: "trigger",
					summary: `trigger ${args.side} ${args.mode}${detailText ? ` ${detailText}` : ""}`,
					detail: { side: args.side, effect },
				};
			}
			case "lightbar":
				return {
					kind: "lightbar",
					summary: `lightbar rgb(${args.red},${args.green},${args.blue})`,
					detail: { ...args },
				};
			case "player-leds":
				return {
					kind: "player-leds",
					summary: `player-leds mask=0x${args.mask.toString(16).padStart(2, "0")}${args.instant ? " instant" : ""}`,
					detail: { ...args },
				};
			case "haptic-power":
				return {
					kind: "haptic-power",
					summary: `haptic power level ${args.level}`,
					detail: { ...args },
				};
			case "audio": {
				if (args.target === "path") {
					return {
						kind: "audio",
						summary: `audio path ${args.path}`,
						detail: { ...args },
					};
				}
				if (args.target === "preamp") {
					return {
						kind: "audio",
						summary: `audio preamp gain ${args.gain}`,
						detail: { ...args },
					};
				}
				return {
					kind: "audio",
					summary: `audio ${args.target} ${args.value}`,
					detail: { ...args },
				};
			}
			case "stop-all":
				return {
					kind: "stop-all",
					summary: "stop all: motors off, triggers off",
					detail: { motors: { left: 0, right: 0 }, triggers: { l2: "off", r2: "off" } },
				};
			case "mic": {
				const muted = Boolean(this.common[COMMON_OFFSET.power_save_control] & 0x10);
				const micVolume = this.common[COMMON_OFFSET.mic_volume];
				return {
					kind: "mic",
					summary: `mic ${muted ? "muted" : "unmuted"} (mic_volume=${micVolume})`,
					detail: { action: args.action, muted, mic_volume: micVolume },
				};
			}
			default:
				return { kind: "unknown", summary: name, detail: {} };
		}
	}

	_apply(command) {
		const { name, args = {} } = command;
		switch (name) {
			case "rumble": {
				if (args.stop) {
					this.common[COMMON_OFFSET.motor_left] = 0;
					this.common[COMMON_OFFSET.motor_right] = 0;
					this.flag0 |= FLAG0.RUMBLE_V2_SELECT;
					this.flag2 |= FLAG2.RUMBLE_V2;
					return;
				}
				this.common[COMMON_OFFSET.motor_left] = args.left;
				this.common[COMMON_OFFSET.motor_right] = args.right;
				this.flag0 |= FLAG0.RUMBLE_V2_SELECT;
				if (args.variant === "v1") this.flag0 |= FLAG0.RUMBLE_V1;
				else this.flag2 |= FLAG2.RUMBLE_V2;
				return;
			}
			case "trigger": {
				const block = encodeTriggerEffect(args);
				const offset = args.side === "r2" ? COMMON_OFFSET.r2_trigger_effect : COMMON_OFFSET.l2_trigger_effect;
				this.common.set(block, offset);
				this.flag0 |= args.side === "r2" ? FLAG0.R2_TRIGGER : FLAG0.L2_TRIGGER;
				return;
			}
			case "lightbar":
				this.common[COMMON_OFFSET.lightbar_red] = args.red;
				this.common[COMMON_OFFSET.lightbar_green] = args.green;
				this.common[COMMON_OFFSET.lightbar_blue] = args.blue;
				this.common[COMMON_OFFSET.lightbar_setup] = 0x02;
				this.flag1 |= FLAG1.LIGHTBAR;
				this.flag2 |= FLAG2.LIGHTBAR_SETUP;
				return;
			case "player-leds":
				this.common[COMMON_OFFSET.player_leds] = (args.mask & 0x1f) | (args.instant ? 0x20 : 0);
				this.flag1 |= FLAG1.PLAYER_LEDS;
				if (args.instant) this.flag1 |= FLAG1.PLAYER_LEDS_INSTANT;
				return;
			case "haptic-power":
				this.common[COMMON_OFFSET.haptic_power_level] = args.level & 0x07;
				this.flag1 |= FLAG1.HAPTIC_POWER;
				return;
			case "audio":
				if (args.target === "path") {
					const bits = args.path === "speaker" ? 0x30 : 0x00;
					this.common[COMMON_OFFSET.audio_control] = (this.common[COMMON_OFFSET.audio_control] & ~0x30) | bits;
					this.flag0 |= FLAG0.AUDIO_CONTROL;
				} else if (args.target === "speaker-volume") {
					this.common[COMMON_OFFSET.speaker_volume] = args.value;
					this.flag0 |= FLAG0.SPEAKER_VOLUME;
				} else if (args.target === "headphone-volume") {
					this.common[COMMON_OFFSET.headphone_volume] = args.value;
					this.flag0 |= FLAG0.AUDIO_CONTROL;
				} else if (args.target === "preamp") {
					this.common[COMMON_OFFSET.audio_control2] =
						(this.common[COMMON_OFFSET.audio_control2] & ~0x07) | (args.gain & 0x07);
					this.flag1 |= FLAG1.AUDIO_CONTROL2;
				}
				return;
			case "stop-all":
				this.common[COMMON_OFFSET.motor_left] = 0;
				this.common[COMMON_OFFSET.motor_right] = 0;
				this.common.set(encodeTriggerEffect({ mode: "off" }), COMMON_OFFSET.r2_trigger_effect);
				this.common.set(encodeTriggerEffect({ mode: "off" }), COMMON_OFFSET.l2_trigger_effect);
				this.flag0 &= ~(FLAG0.RUMBLE_V1 | FLAG0.RUMBLE_V2_SELECT | FLAG0.R2_TRIGGER | FLAG0.L2_TRIGGER);
				this.flag2 &= ~FLAG2.RUMBLE_V2;
				return;
			case "mic": {
				const currentlyMuted = Boolean(this.common[COMMON_OFFSET.power_save_control] & 0x10);
				const muted = args.action === "mute" ? true : args.action === "unmute" ? false : !currentlyMuted;
				this.common[COMMON_OFFSET.power_save_control] = (this.common[COMMON_OFFSET.power_save_control] & ~0x10) | (muted ? 0x10 : 0);
				this.common[COMMON_OFFSET.mic_volume] = muted ? 0 : 64;
				this.flag1 |= FLAG1.POWER_SAVE;
				this.flag0 |= FLAG0.MIC_VOLUME;
				return;
			}
			default:
				throw new Error(`unknown command "${name}"`);
		}
	}

	/** Apply a parsed command object or raw command line; returns the contract command result. */
	applyCommand(input) {
		let parsed;
		let rawLine;
		if (typeof input === "string") {
			rawLine = input.trim();
			parsed = parseCommand(input);
		} else if (input && typeof input === "object") {
			if (input.ok === false) return input;
			const candidate = input.command !== undefined ? input.command : input;
			if (typeof candidate === "string") {
				rawLine = candidate.trim();
				parsed = parseCommand(candidate);
			} else if (candidate && typeof candidate === "object") {
				let line;
				try {
					line = formatCommand(candidate);
				} catch {
					line = "";
				}
				parsed = parseCommand(line);
				rawLine = line;
			} else {
				return { ok: false, code: "E_SYNTAX", message: "command must be a string or parsed command" };
			}
		} else {
			return { ok: false, code: "E_SYNTAX", message: "command must be a string or parsed command" };
		}
		if (!parsed.ok) return parsed;
		this._apply(parsed.command);
		const frames = this._buildFrames(true);
		const result = {
			ok: true,
			command: parsed.command,
			interpretation: this._interpret(parsed.command),
			wire_hex: toHex(frames.usb),
			wire_bt_hex: toHex(frames.bt),
			valid_flags: { flag0: this.flag0, flag1: this.flag1, flag2: this.flag2 },
		};
		this.lastCommand = result;
		this.history.push({
			command: rawLine,
			wire_hex: result.wire_hex,
			timestamp_ms: Date.now(),
		});
		if (this.history.length > 200) this.history.splice(0, this.history.length - 200);
		return result;
	}

	view() {
		const frames = this.frames.usb && this.frames.bt ? this.frames : this._buildFrames(false);
		return {
			valid_flags: { flag0: this.flag0, flag1: this.flag1, flag2: this.flag2 },
			motors: {
				left: this.common[COMMON_OFFSET.motor_left],
				right: this.common[COMMON_OFFSET.motor_right],
			},
			triggers: {
				l2: decodeTriggerEffect(this.common.subarray(21, 32)),
				r2: decodeTriggerEffect(this.common.subarray(10, 21)),
			},
			lightbar: {
				red: this.common[COMMON_OFFSET.lightbar_red],
				green: this.common[COMMON_OFFSET.lightbar_green],
				blue: this.common[COMMON_OFFSET.lightbar_blue],
			},
			player_leds: {
				mask: this.common[COMMON_OFFSET.player_leds] & 0x1f,
				instant: Boolean(this.common[COMMON_OFFSET.player_leds] & 0x20),
			},
			haptic_power_level: this.common[COMMON_OFFSET.haptic_power_level] & 0x07,
			audio: {
				path: readAudioPath(this.common),
				speaker_volume: this.common[COMMON_OFFSET.speaker_volume],
				headphone_volume: this.common[COMMON_OFFSET.headphone_volume],
				preamp_gain: this.common[COMMON_OFFSET.audio_control2] & 0x07,
			},
			mic: {
				muted: Boolean(this.common[COMMON_OFFSET.power_save_control] & 0x10),
				mic_volume: this.common[COMMON_OFFSET.mic_volume],
				power_save_control: this.common[COMMON_OFFSET.power_save_control],
			},
			frame_usb: toHex(frames.usb),
			frame_bt: toHex(frames.bt),
			last_command: this.lastCommand,
			history: this.history.map((entry) => ({ ...entry })),
		};
	}
}

export { fromHex };
