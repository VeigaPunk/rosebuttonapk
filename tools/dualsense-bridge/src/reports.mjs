// DualSense / DualSense Edge wire format: CRC-32, input report decoding, feature 0x05 calibration
// and fixture parsing. Normative source: CONTRACT.md §1 and rosebutton
// src/capture/hid/dualsense.ts + crc32.ts.
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

export const SONY_VENDOR_ID = 0x054c;
export const PID_DUALSENSE = 0x0ce6;
export const PID_DUALSENSE_EDGE = 0x0df2;

export const PS_INPUT_CRC_SEED = 0xa1;
export const PS_OUTPUT_CRC_SEED = 0xa2;
export const PS_FEATURE_CRC_SEED = 0xa3;

export const USB_INPUT_BYTES = 64;
export const BT_FULL_INPUT_BYTES = 78;
export const BT_SIMPLE_INPUT_BYTES = 10;
export const FEATURE_CALIBRATION_BYTES = 41;
export const FEATURE_CALIBRATION_PAYLOAD_BYTES = 40;

export const DEFAULT_CALIBRATION_PATH = fileURLToPath(
	new URL("../../../fixtures/calibration.hex", import.meta.url),
);

export const CALIBRATION_KEYS = Object.freeze([
	"gyroPitchBias",
	"gyroYawBias",
	"gyroRollBias",
	"gyroPitchPlus",
	"gyroPitchMinus",
	"gyroYawPlus",
	"gyroYawMinus",
	"gyroRollPlus",
	"gyroRollMinus",
	"gyroSpeedPlus",
	"gyroSpeedMinus",
	"accXPlus",
	"accXMinus",
	"accYPlus",
	"accYMinus",
	"accZPlus",
	"accZMinus",
]);

const GYRO_FALLBACK_DPS = 2048 / 32767;
const ACC_FALLBACK_G = 4 / 32767;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crcUpdate(crc, bytes) {
	let c = crc;
	for (let i = 0; i < bytes.length; i++) {
		c = (CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)) >>> 0;
	}
	return c;
}

/** Standard CRC-32 (IEEE reflected, poly 0xEDB88320, init 0xFFFFFFFF, final xor). */
export function crc32(bytes) {
	return (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

/** CRC-32 over `[seed, ...chunks]`. */
export function crc32Seeded(seed, ...chunks) {
	let c = crcUpdate(0xffffffff, Uint8Array.of(seed & 0xff));
	for (const chunk of chunks) c = crcUpdate(c, chunk);
	return (c ^ 0xffffffff) >>> 0;
}

/** Append CRC-32 little-endian over `[seed, ...prefix]` to a copy of prefix. */
export function appendCrc32(seed, ...chunks) {
	const total = chunks.reduce((n, c) => n + c.length, 0);
	const out = new Uint8Array(total + 4);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	const crc = crc32Seeded(seed, ...chunks);
	out[offset] = crc & 0xff;
	out[offset + 1] = (crc >>> 8) & 0xff;
	out[offset + 2] = (crc >>> 16) & 0xff;
	out[offset + 3] = (crc >>> 24) & 0xff;
	return out;
}

/** Verify a CRC stored in the last 4 bytes (u32le) against `[seed, ...body]`. */
export function checkCrc32(seed, bodyWithCrc) {
	if (bodyWithCrc.length < 4) return { stored: 0, computed: 0, ok: false };
	const end = bodyWithCrc.length - 4;
	const stored =
		(bodyWithCrc[end] | (bodyWithCrc[end + 1] << 8) | (bodyWithCrc[end + 2] << 16) | (bodyWithCrc[end + 3] << 24)) >>> 0;
	const computed = crc32Seeded(seed, bodyWithCrc.subarray(0, end));
	return { stored, computed, ok: stored === computed };
}

export function u16le(bytes, offset) {
	return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

export function s16le(bytes, offset) {
	const v = bytes[offset] | (bytes[offset + 1] << 8);
	return v >= 0x8000 ? v - 0x10000 : v;
}

export function u32le(bytes, offset) {
	return (
		(bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
	);
}

export function toHex(bytes) {
	let out = "";
	for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
	return out;
}

export function fromHex(text, label = "hex") {
	const clean = String(text).replace(/\s+/g, "");
	if (clean.length % 2 !== 0) throw new Error(`${label}: odd hex length ${clean.length}`);
	if (!/^[0-9a-fA-F]*$/.test(clean)) throw new Error(`${label}: invalid hex`);
	const out = new Uint8Array(clean.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
	return out;
}

export function asBytes(input, label = "hex") {
	if (input instanceof Uint8Array) return input;
	if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
	if (typeof input === "string") return fromHex(input, label);
	throw new Error(`${label}: expected Uint8Array or hex string`);
}

/** Read a hex value or `@path` file and return the trimmed text. */
export function readHexSpec(spec, label = "hex") {
	if (typeof spec !== "string") throw new Error(`${label}: expected hex string or @file`);
	if (spec.startsWith("@")) return fs.readFileSync(spec.slice(1), "utf8").trim();
	return spec.trim();
}

export function normalizeStick(v) {
	return v >= 128 ? (v - 128) / 127 : (v - 128) / 128;
}

export function normalizeTrigger(v) {
	return v / 255;
}

const HAT_DIRECTIONS = [
	{ up: true, down: false, left: false, right: false },
	{ up: true, down: false, left: false, right: true },
	{ up: false, down: false, left: false, right: true },
	{ up: false, down: true, left: false, right: true },
	{ up: false, down: true, left: false, right: false },
	{ up: false, down: true, left: true, right: false },
	{ up: false, down: false, left: true, right: false },
	{ up: true, down: false, left: true, right: false },
];

export function hatToDpad(hat) {
	const h = hat & 0x0f;
	if (h <= 7) return { ...HAT_DIRECTIONS[h] };
	return { up: false, down: false, left: false, right: false };
}

export function decodeTouchPoint(bytes, offset = 0) {
	const contact = bytes[offset];
	const active = (contact & 0x80) === 0;
	const id = contact & 0x7f;
	const x = bytes[offset + 1] | ((bytes[offset + 2] & 0x0f) << 8);
	const y = (bytes[offset + 2] >> 4) | (bytes[offset + 3] << 4);
	return { active, id, x, y };
}

export function dualSenseBatteryKernel(status0) {
	const capacity = status0 & 0x0f;
	switch (status0 >> 4) {
		case 0x0:
			return { percent: Math.min(capacity * 10 + 5, 100), status: "discharging" };
		case 0x1:
			return { percent: Math.min(capacity * 10 + 5, 100), status: "charging" };
		case 0x2:
			return { percent: 100, status: "full" };
		case 0xa:
		case 0xb:
			return { percent: 0, status: "not-charging" };
		default:
			return { percent: 0, status: "unknown" };
	}
}

export function dualSenseBatteryDs4Windows(status0, status1) {
	return {
		percent: Math.min(((status0 & 0x0f) * 100) / 8, 100),
		full: (status0 & 0x20) !== 0,
		charging: (status1 & 0x08) !== 0,
	};
}

/** Parse DualSense feature report 0x05 calibration; accepts 41 bytes with id or 40 without. */
export function parseCalibration(input) {
	const bytes = asBytes(input, "calibration");
	let base;
	if (bytes.length === FEATURE_CALIBRATION_BYTES) {
		if (bytes[0] !== 0x05) throw new Error(`calibration: expected report id 0x05, got 0x${bytes[0].toString(16)}`);
		base = 1;
	} else if (bytes.length === FEATURE_CALIBRATION_PAYLOAD_BYTES) {
		base = 0;
	} else {
		throw new Error(
			`calibration: expected ${FEATURE_CALIBRATION_BYTES} bytes (with id 0x05) or ${FEATURE_CALIBRATION_PAYLOAD_BYTES} bytes (without id), got ${bytes.length}`,
		);
	}
	const tailStart = base + 36;
	if (bytes[tailStart] !== 0 || bytes[tailStart + 1] !== 0 || bytes[tailStart + 2] !== 0 || bytes[tailStart + 3] !== 0) {
		const stored = u32le(bytes, tailStart);
		const computed = crc32Seeded(
			PS_FEATURE_CRC_SEED,
			Uint8Array.of(0x05),
			bytes.subarray(base, tailStart),
		);
		if (stored !== computed) throw new Error("calibration: feature report CRC mismatch");
	}
	const out = {};
	CALIBRATION_KEYS.forEach((key, i) => {
		out[key] = s16le(bytes, base + i * 2);
	});
	return out;
}

export function calibrateImu(gyro, accel, calibration) {
	if (!calibration) {
		const kernel = gyro.map((v) => v * GYRO_FALLBACK_DPS);
		const accelG = accel.map((v) => v * ACC_FALLBACK_G);
		return { gyroKernelDps: kernel, gyroSdlDps: [null, null, null], accelG };
	}
	const speed2x = calibration.gyroSpeedPlus + calibration.gyroSpeedMinus;
	const axes = [
		[calibration.gyroPitchBias, calibration.gyroPitchPlus, calibration.gyroPitchMinus],
		[calibration.gyroYawBias, calibration.gyroYawPlus, calibration.gyroYawMinus],
		[calibration.gyroRollBias, calibration.gyroRollPlus, calibration.gyroRollMinus],
	];
	const kernel = axes.map(([bias, plus, minus], i) => {
		const denom = Math.abs(plus - bias) + Math.abs(minus - bias);
		return denom === 0 ? gyro[i] * GYRO_FALLBACK_DPS : (gyro[i] * speed2x) / denom;
	});
	const sdl = axes.map(([bias, plus, minus], i) => {
		const denom = plus - minus;
		return denom === 0 ? null : ((gyro[i] - bias) * speed2x) / denom;
	});
	const accAxes = [
		[calibration.accXPlus, calibration.accXMinus],
		[calibration.accYPlus, calibration.accYMinus],
		[calibration.accZPlus, calibration.accZMinus],
	];
	const accelG = accAxes.map(([plus, minus], i) => {
		const range = plus - minus;
		if (range === 0) return accel[i] * ACC_FALLBACK_G;
		const bias = plus - Math.trunc(range / 2);
		return ((accel[i] - bias) * 2) / range;
	});
	return { gyroKernelDps: kernel, gyroSdlDps: sdl, accelG };
}

export function loadCalibrationFile(path = DEFAULT_CALIBRATION_PATH) {
	return parseCalibration(fs.readFileSync(path, "utf8"));
}

/** Verify the optional Bluetooth feature-report CRC (seed 0xA3, last 4 bytes). */
export function checkFeatureCrc(input) {
	const bytes = asBytes(input, "feature report");
	return checkCrc32(PS_FEATURE_CRC_SEED, bytes);
}

export function calibrationFromSpec(spec) {
	if (spec === undefined || spec === null) return null;
	const text = readHexSpec(spec, "calibration");
	return parseCalibration(fromHex(text, "calibration"));
}

/** Parse a fixture text file: one wire report per non-empty line (64/78/10 bytes). */
export function parseFixtureText(text, label = "fixture") {
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	if (lines.length === 0) throw new Error(`${label}: no reports`);
	return lines.map((line, index) => {
		const where = `${label}: line ${index + 1}`;
		const clean = line.replace(/\s+/g, "");
		if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) throw new Error(`${where}: invalid hex`);
		const bytes = clean.length / 2;
		if (bytes !== USB_INPUT_BYTES && bytes !== BT_FULL_INPUT_BYTES && bytes !== BT_SIMPLE_INPUT_BYTES) {
			throw new Error(
				`${where}: expected ${USB_INPUT_BYTES} (USB 0x01), ${BT_FULL_INPUT_BYTES} (BT 0x31) or ${BT_SIMPLE_INPUT_BYTES} (BT simple 0x01) bytes of hex, got ${bytes}`,
			);
		}
		const wire = fromHex(clean, where);
		const expectedId = bytes === BT_FULL_INPUT_BYTES ? 0x31 : 0x01;
		if (wire[0] !== expectedId) {
			throw new Error(
				`${where}: report id 0x${wire[0].toString(16)} does not match ${bytes}-byte framing (expected 0x${expectedId.toString(16)})`,
			);
		}
		return wire;
	});
}

export function readFixtureWires(path) {
	let text;
	try {
		text = fs.readFileSync(path, "utf8");
	} catch (error) {
		throw new Error(`fixture ${path} is not readable: ${error.code ?? error.message}`);
	}
	return parseFixtureText(text, path);
}

/** Validate DualSense wire framing and strip the report id. */
export function parseWireInput(input) {
	const wire = asBytes(input, "input report");
	if (wire.length === USB_INPUT_BYTES && wire[0] === 0x01) {
		return { wire, reportId: 0x01, payload: wire.subarray(1), framing: "usb", crcOk: undefined };
	}
	if (wire.length === BT_FULL_INPUT_BYTES && wire[0] === 0x31) {
		const crc = checkCrc32(PS_INPUT_CRC_SEED, wire);
		if (!crc.ok) throw new Error("DualSense Bluetooth 0x31 payload: CRC mismatch");
		return { wire, reportId: 0x31, payload: wire.subarray(1), framing: "bt", crcOk: true };
	}
	if (wire.length === BT_SIMPLE_INPUT_BYTES && wire[0] === 0x01) {
		return { wire, reportId: 0x01, payload: wire.subarray(1), framing: "bt-simple", crcOk: undefined };
	}
	if (wire.length === USB_INPUT_BYTES || wire.length === BT_FULL_INPUT_BYTES || wire.length === BT_SIMPLE_INPUT_BYTES) {
		throw new Error(`input report id 0x${wire[0].toString(16)} does not match ${wire.length}-byte framing`);
	}
	throw new Error(
		`input report is ${wire.length} bytes, expected ${USB_INPUT_BYTES} (USB 0x01), ${BT_FULL_INPUT_BYTES} (BT 0x31) or ${BT_SIMPLE_INPUT_BYTES} (BT simple 0x01)`,
	);
}

const BUTTON_ORDER = [
	"cross",
	"circle",
	"square",
	"triangle",
	"l1",
	"r1",
	"l2",
	"r2",
	"create",
	"options",
	"l3",
	"r3",
	"ps",
	"touchpad",
	"mute",
	"fn1",
	"fn2",
	"paddle-left",
	"paddle-right",
	"dpad-up",
	"dpad-down",
	"dpad-left",
	"dpad-right",
];

function buildButtonsView(b0, b1, b2, includeEdge, includeMute) {
	const dpad = hatToDpad(b0);
	const pressed = new Set();
	if (b0 & 0x20) pressed.add("cross");
	if (b0 & 0x40) pressed.add("circle");
	if (b0 & 0x10) pressed.add("square");
	if (b0 & 0x80) pressed.add("triangle");
	if (b1 & 0x01) pressed.add("l1");
	if (b1 & 0x02) pressed.add("r1");
	if (b1 & 0x04) pressed.add("l2");
	if (b1 & 0x08) pressed.add("r2");
	if (b1 & 0x10) pressed.add("create");
	if (b1 & 0x20) pressed.add("options");
	if (b1 & 0x40) pressed.add("l3");
	if (b1 & 0x80) pressed.add("r3");
	if (b2 & 0x01) pressed.add("ps");
	if (b2 & 0x02) pressed.add("touchpad");
	if (includeMute && b2 & 0x04) pressed.add("mute");
	if (includeEdge) {
		if (b2 & 0x10) pressed.add("fn1");
		if (b2 & 0x20) pressed.add("fn2");
		if (b2 & 0x40) pressed.add("paddle-left");
		if (b2 & 0x80) pressed.add("paddle-right");
	}
	if (dpad.up) pressed.add("dpad-up");
	if (dpad.down) pressed.add("dpad-down");
	if (dpad.left) pressed.add("dpad-left");
	if (dpad.right) pressed.add("dpad-right");
	return { dpad, buttons: BUTTON_ORDER.filter((name) => pressed.has(name)) };
}

function addControls(
	controls,
	{ b0, b1, b2, lx, ly, rx, ry, l2, r2, dpad, touch, gyro, accel, calibrated, status, includeMute = true, includeEdge = true },
) {
	const b01 = (v) => (v ? 1 : 0);
	controls["face.bottom"] = b01(b0 & 0x20);
	controls["face.right"] = b01(b0 & 0x40);
	controls["face.left"] = b01(b0 & 0x10);
	controls["face.top"] = b01(b0 & 0x80);
	controls["shoulder.l1"] = b01(b1 & 0x01);
	controls["shoulder.r1"] = b01(b1 & 0x02);
	controls["trigger.l2"] = b01(b1 & 0x04);
	controls["trigger.r2"] = b01(b1 & 0x08);
	controls["meta.create"] = b01(b1 & 0x10);
	controls["meta.options"] = b01(b1 & 0x20);
	controls["stick.l3"] = b01(b1 & 0x40);
	controls["stick.r3"] = b01(b1 & 0x80);
	controls["dpad.up"] = b01(dpad.up);
	controls["dpad.down"] = b01(dpad.down);
	controls["dpad.left"] = b01(dpad.left);
	controls["dpad.right"] = b01(dpad.right);
	controls["meta.ps"] = b01(b2 & 0x01);
	controls["touchpad.click"] = b01(b2 & 0x02);
	if (includeMute) controls["mute"] = b01(b2 & 0x04);
	if (includeEdge) {
		controls["edge.fn1"] = b01(b2 & 0x10);
		controls["edge.fn2"] = b01(b2 & 0x20);
		controls["edge.paddle.left"] = b01(b2 & 0x40);
		controls["edge.paddle.right"] = b01(b2 & 0x80);
	}
	controls["axis.lx"] = normalizeStick(lx);
	controls["axis.ly"] = normalizeStick(ly);
	controls["axis.rx"] = normalizeStick(rx);
	controls["axis.ry"] = normalizeStick(ry);
	controls["trigger.l2.value"] = normalizeTrigger(l2);
	controls["trigger.r2.value"] = normalizeTrigger(r2);
	for (const t of touch) {
		controls[`touch.${t.slot}.active`] = t.active ? 1 : 0;
		controls[`touch.${t.slot}.id`] = t.id;
		controls[`touch.${t.slot}.x`] = t.x;
		controls[`touch.${t.slot}.y`] = t.y;
	}
	if (gyro && accel) {
		["x", "y", "z"].forEach((axis, i) => {
			controls[`imu.gyro.${axis}`] = gyro[i];
			controls[`imu.accel.${axis}`] = accel[i];
		});
		if (calibrated) {
			["x", "y", "z"].forEach((axis, i) => {
				controls[`imu.gyro.${axis}.calibrated`] = calibrated.gyroKernelDps[i];
				controls[`imu.accel.${axis}.calibrated`] = calibrated.accelG[i];
			});
		}
	}
	if (status) {
		controls["status.battery"] = status.battery_percent;
		controls["status.charging"] = status.charging_state ?? 0;
		controls["status.headphone"] = b01(status.headphone);
		controls["status.mic"] = b01(status.mic);
		controls["status.mic_muted"] = b01(status.muted);
	}
}

function decodeCommon(common, { productId, calibration, bt }) {
	const isEdge = productId === PID_DUALSENSE_EDGE;
	const model = isEdge ? "dualsense-edge" : "dualsense";
	const lx = common[0];
	const ly = common[1];
	const rx = common[2];
	const ry = common[3];
	const l2Raw = common[4];
	const r2Raw = common[5];
	const seq = common[6];
	const b0 = common[7];
	const b1 = common[8];
	const b2 = common[9];
	const b3 = common[10];
	const packetSequence = u32le(common, 11);
	const gyro = [s16le(common, 15), s16le(common, 17), s16le(common, 19)];
	const accel = [s16le(common, 21), s16le(common, 23), s16le(common, 25)];
	const sensorTimestamp = u32le(common, 27);
	const sensorTemp = common[31];
	const touch0Raw = common.subarray(32, 36);
	const touch1Raw = common.subarray(36, 40);
	const touch0 = decodeTouchPoint(common, 32);
	const touch1 = decodeTouchPoint(common, 36);
	const touchPacketCounter = common[40];
	const r2Status = common[41];
	const l2Status = common[42];
	const triggerReserved = common.subarray(43, 47);
	const triggerEffectTypePair = common[47];
	const timer2 = u32le(common, 48);
	const status0 = common[52];
	const status1 = common[53];
	const status2 = common[54];
	const reserved4 = common.subarray(55, 63);
	const battery = dualSenseBatteryKernel(status0);
	const batteryDw = dualSenseBatteryDs4Windows(status0, status1);
	const state = status0 >> 4;
	const chargingNames = {
		0x0: "discharging",
		0x1: "charging",
		0x2: "full",
		0xa: "voltage-or-temperature-out-of-range",
		0xb: "temperature-error",
		0xf: "charging-error",
	};
	const calibrated = calibration !== null ? calibrateImu(gyro, accel, calibration) : null;
	const dpad = hatToDpad(b0);
	const { buttons } = buildButtonsView(b0, b1, b2, true, true);
	const touchAll = [
		{ slot: 0, ...touch0, nx: touch0.x / 1920, ny: touch0.y / 1080 },
		{ slot: 1, ...touch1, nx: touch1.x / 1920, ny: touch1.y / 1080 },
	];
	const activeTouch = touchAll.filter((t) => t.active);

	const fields = {
		left_stick_x: lx,
		left_stick_y: ly,
		right_stick_x: rx,
		right_stick_y: ry,
		left_trigger: l2Raw,
		right_trigger: r2Raw,
		seq_number: seq,
		buttons0: b0,
		buttons1: b1,
		buttons2: b2,
		buttons3: b3,
		"buttons0.hat": b0 & 0x0f,
		"buttons0.hat_direction": (b0 & 0x0f) <= 7 ? ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][b0 & 0x0f] : "released",
		"buttons0.square": Boolean(b0 & 0x10),
		"buttons0.cross": Boolean(b0 & 0x20),
		"buttons0.circle": Boolean(b0 & 0x40),
		"buttons0.triangle": Boolean(b0 & 0x80),
		"buttons1.l1": Boolean(b1 & 0x01),
		"buttons1.r1": Boolean(b1 & 0x02),
		"buttons1.l2_digital": Boolean(b1 & 0x04),
		"buttons1.r2_digital": Boolean(b1 & 0x08),
		"buttons1.create": Boolean(b1 & 0x10),
		"buttons1.options": Boolean(b1 & 0x20),
		"buttons1.l3": Boolean(b1 & 0x40),
		"buttons1.r3": Boolean(b1 & 0x80),
		"buttons2.ps_home": Boolean(b2 & 0x01),
		"buttons2.touchpad_click": Boolean(b2 & 0x02),
		"buttons2.mic_mute": Boolean(b2 & 0x04),
		"buttons2.b3_unknown": Boolean(b2 & 0x08),
		"buttons2.edge_fn1": Boolean(b2 & 0x10),
		"buttons2.edge_fn2": Boolean(b2 & 0x20),
		"buttons2.edge_left_paddle": Boolean(b2 & 0x40),
		"buttons2.edge_right_paddle": Boolean(b2 & 0x80),
		"buttons2.edge_bits_reported_by_kernel": isEdge,
		packet_sequence: packetSequence,
		gyro_x: gyro[0],
		gyro_y: gyro[1],
		gyro_z: gyro[2],
		accel_x: accel[0],
		accel_y: accel[1],
		accel_z: accel[2],
		sensor_timestamp: sensorTimestamp,
		"sensor_timestamp.us": sensorTimestamp / 3,
		sensor_temp: sensorTemp,
		touch0: toHex(touch0Raw),
		touch1: toHex(touch1Raw),
		"touch0.active": touch0.active,
		"touch0.id": touch0.id,
		"touch0.x": touch0.x,
		"touch0.y": touch0.y,
		"touch1.active": touch1.active,
		"touch1.id": touch1.id,
		"touch1.x": touch1.x,
		"touch1.y": touch1.y,
		touch_packet_counter: touchPacketCounter,
		r2_trigger_status: r2Status,
		l2_trigger_status: l2Status,
		"r2_trigger_status.state_nibble": r2Status & 0x0f,
		"r2_trigger_status.active": Boolean(r2Status & 0x10),
		"r2_trigger_status.high_bits_unknown": r2Status >> 5,
		"l2_trigger_status.state_nibble": l2Status & 0x0f,
		"l2_trigger_status.active": Boolean(l2Status & 0x10),
		"l2_trigger_status.high_bits_unknown": l2Status >> 5,
		trigger_reserved: toHex(triggerReserved),
		trigger_effect_type_pair: triggerEffectTypePair,
		"trigger_effect_type_pair.r2_nibble_unverified": triggerEffectTypePair & 0x0f,
		"trigger_effect_type_pair.l2_nibble_unverified": triggerEffectTypePair >> 4,
		timer2,
		"timer2.ticks_after_sensor_timestamp": (timer2 - sensorTimestamp) >>> 0,
		status0,
		status1,
		status2,
		"status0.capacity": status0 & 0x0f,
		"status0.charging_state": state,
		"status0.charging_state_name": chargingNames[state] ?? "unknown",
		"status0.battery_kernel": battery,
		"status0.battery_ds4windows": batteryDw,
		"status1.headphone": Boolean(status1 & 0x01),
		"status1.mic": Boolean(status1 & 0x02),
		"status1.mic_muted": Boolean(status1 & 0x04),
		"status1.charging_community": Boolean(status1 & 0x08),
		"status1.high_bits_unknown": status1 >> 4,
		reserved4: toHex(reserved4),
		calibration_applied: calibration !== null,
	};
	if (calibrated) {
		fields["gyro_x.calibrated_kernel_dps"] = calibrated.gyroKernelDps[0];
		fields["gyro_y.calibrated_kernel_dps"] = calibrated.gyroKernelDps[1];
		fields["gyro_z.calibrated_kernel_dps"] = calibrated.gyroKernelDps[2];
		fields["gyro_x.calibrated_sdl_dps"] = calibrated.gyroSdlDps[0];
		fields["gyro_y.calibrated_sdl_dps"] = calibrated.gyroSdlDps[1];
		fields["gyro_z.calibrated_sdl_dps"] = calibrated.gyroSdlDps[2];
		fields["accel_x.calibrated_g"] = calibrated.accelG[0];
		fields["accel_y.calibrated_g"] = calibrated.accelG[1];
		fields["accel_z.calibrated_g"] = calibrated.accelG[2];
	}
	if (bt) {
		fields.bt_extra_9 = null; // filled by caller
	}

	const controls = {};
	addControls(controls, {
		b0,
		b1,
		b2,
		lx,
		ly,
		rx,
		ry,
		l2: l2Raw,
		r2: r2Raw,
		dpad,
		touch: touchAll,
		gyro,
		accel,
		calibrated,
		status: {
			battery_percent: battery.percent,
			charging_state: state,
			headphone: Boolean(status1 & 0x01),
			mic: Boolean(status1 & 0x02),
			muted: Boolean(status1 & 0x04),
		},
	});

	const input = {
		decoder: bt ? "dualsense-bt-0x31" : "dualsense-usb-0x01",
		model,
		transport: bt ? "bt" : "usb",
		seq,
		timestamp_ticks: sensorTimestamp,
		timestamp_us: sensorTimestamp / 3,
		sticks: {
			lx: normalizeStick(lx),
			ly: normalizeStick(ly),
			rx: normalizeStick(rx),
			ry: normalizeStick(ry),
			ly_up: -normalizeStick(ly),
			ry_up: -normalizeStick(ry),
		},
		triggers: { l2: normalizeTrigger(l2Raw), r2: normalizeTrigger(r2Raw) },
		dpad,
		buttons,
		touch: activeTouch,
		touchpad_click: (b2 & 0x02) !== 0,
		status: {
			battery_percent: battery.percent,
			battery_status: battery.status,
			headphone: Boolean(status1 & 0x01),
			mic: Boolean(status1 & 0x02),
			muted: Boolean(status1 & 0x04),
		},
		raw: { gyro, accel, sensor_timestamp: sensorTimestamp },
		fields,
		controls,
	};
	return input;
}

function decodeSimple(payload, { productId }) {
	const isEdge = productId === PID_DUALSENSE_EDGE;
	const lx = payload[0];
	const ly = payload[1];
	const rx = payload[2];
	const ry = payload[3];
	const b0 = payload[4];
	const b1 = payload[5];
	const b2 = payload[6];
	const l2Raw = payload[7];
	const r2Raw = payload[8];
	const dpad = hatToDpad(b0);
	const { buttons } = buildButtonsView(b0, b1, b2, false, false);
	const touch = [];
	const controls = {};
	addControls(controls, {
		b0,
		b1,
		b2,
		lx,
		ly,
		rx,
		ry,
		l2: l2Raw,
		r2: r2Raw,
		dpad,
		touch,
		gyro: null,
		accel: null,
		calibrated: null,
		status: null,
		includeMute: false,
		includeEdge: false,
	});
	const fields = {
		left_stick_x: lx,
		left_stick_y: ly,
		right_stick_x: rx,
		right_stick_y: ry,
		buttons0: b0,
		buttons1: b1,
		buttons2: b2,
		left_trigger: l2Raw,
		right_trigger: r2Raw,
		"buttons0.hat": b0 & 0x0f,
		"buttons0.hat_direction": (b0 & 0x0f) <= 7 ? ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][b0 & 0x0f] : "released",
		"buttons0.square": Boolean(b0 & 0x10),
		"buttons0.cross": Boolean(b0 & 0x20),
		"buttons0.circle": Boolean(b0 & 0x40),
		"buttons0.triangle": Boolean(b0 & 0x80),
		"buttons1.l1": Boolean(b1 & 0x01),
		"buttons1.r1": Boolean(b1 & 0x02),
		"buttons1.l2_digital": Boolean(b1 & 0x04),
		"buttons1.r2_digital": Boolean(b1 & 0x08),
		"buttons1.create": Boolean(b1 & 0x10),
		"buttons1.options": Boolean(b1 & 0x20),
		"buttons1.l3": Boolean(b1 & 0x40),
		"buttons1.r3": Boolean(b1 & 0x80),
		"buttons2.ps_home": Boolean(b2 & 0x01),
		"buttons2.touchpad_click": Boolean(b2 & 0x02),
		"buttons2.high_bits_unknown": b2 >> 2,
		"buttons2.edge_bits_reported_by_kernel": isEdge,
	};
	return {
		decoder: "dualsense-bt-simple-0x01",
		model: isEdge ? "dualsense-edge" : "dualsense",
		transport: "bt",
		seq: 0,
		timestamp_ticks: 0,
		timestamp_us: 0,
		sticks: {
			lx: normalizeStick(lx),
			ly: normalizeStick(ly),
			rx: normalizeStick(rx),
			ry: normalizeStick(ry),
			ly_up: -normalizeStick(ly),
			ry_up: -normalizeStick(ry),
		},
		triggers: { l2: normalizeTrigger(l2Raw), r2: normalizeTrigger(r2Raw) },
		dpad,
		buttons,
		touch,
		touchpad_click: (b2 & 0x02) !== 0,
		status: { battery_percent: 0, battery_status: "unknown", headphone: false, mic: false, muted: false },
		raw: { gyro: [0, 0, 0], accel: [0, 0, 0], sensor_timestamp: 0 },
		fields,
		controls,
		simple: true,
	};
}

/**
 * Decode a DualSense input report given the report id and payload WITHOUT the leading id byte.
 * Options: productId (0x0ce6 default, 0x0df2 Edge), calibration (parsed feature 0x05 or null).
 */
export function decodeInputReport(reportId, payloadInput, options = {}) {
	const payload = asBytes(payloadInput, "payload");
	const productId = options.productId ?? PID_DUALSENSE;
	const calibration = options.calibration ?? null;
	if (reportId === 0x01 && payload.length === 63) {
		return decodeCommon(payload.subarray(0, 63), { productId, calibration, bt: false });
	}
	if (reportId === 0x01 && payload.length === 9) {
		return decodeSimple(payload, { productId });
	}
	if (reportId === 0x31 && payload.length === 77) {
		const crc = checkCrc32(PS_INPUT_CRC_SEED, Uint8Array.of(0x31, ...payload.subarray(0, 77)));
		if (!crc.ok) throw new Error("DualSense Bluetooth 0x31 payload: CRC mismatch");
		const header = payload[0];
		const extra = payload.subarray(64, 73);
		if ((header & 0x02) !== 0) {
			const fields = {
				bt_header: header,
				"bt_header.seq_nibble": header >> 4,
				"bt_header.low_nibble": header & 0x0f,
				"bt_header.audio_variant_community": true,
				crc32: crc.stored,
				"crc32.computed": crc.computed,
				"crc32.ok": true,
				audio_frame: toHex(payload.subarray(1, 73)),
			};
			return {
				decoder: "dualsense-bt-0x31",
				model: productId === PID_DUALSENSE_EDGE ? "dualsense-edge" : "dualsense",
				transport: "bt",
				audio_variant: true,
				seq: 0,
				timestamp_ticks: 0,
				timestamp_us: 0,
				sticks: { lx: 0, ly: 0, rx: 0, ry: 0, ly_up: 0, ry_up: 0 },
				triggers: { l2: 0, r2: 0 },
				dpad: { up: false, down: false, left: false, right: false },
				buttons: [],
				touch: [],
				touchpad_click: false,
				status: { battery_percent: 0, battery_status: "unknown", headphone: false, mic: false, muted: false },
				raw: { gyro: [0, 0, 0], accel: [0, 0, 0], sensor_timestamp: 0 },
				fields,
				controls: {},
			};
		}
		const common = payload.subarray(1, 64);
		const input = decodeCommon(common, { productId, calibration, bt: true });
		input.fields.bt_header = header;
		input.fields["bt_header.seq_nibble"] = header >> 4;
		input.fields["bt_header.low_nibble"] = header & 0x0f;
		input.fields["bt_header.audio_variant_community"] = false;
		input.fields.bt_extra_9 = toHex(extra);
		input.fields.crc32 = crc.stored;
		input.fields["crc32.computed"] = crc.computed;
		input.fields["crc32.ok"] = true;
		return input;
	}
	throw new Error(
		`unsupported input report: report id 0x${Number(reportId).toString(16)}, payload ${payload.length} bytes`,
	);
}

/** Parse wire framing, validate CRC and decode. */
export function decodeInputWire(input, options = {}) {
	const parsed = parseWireInput(input);
	const inputView = decodeInputReport(parsed.reportId, parsed.payload, options);
	return inputView;
}

/** Build a BT 0x31 wire report from a 63-byte USB common payload (helper for tests). */
export function buildBtFullWireFromUsb(usbWire, { btHeader = 0x00, extra9 = new Uint8Array(9) } = {}) {
	const wire = asBytes(usbWire, "usb wire");
	if (wire.length !== USB_INPUT_BYTES || wire[0] !== 0x01) throw new Error("expected 64-byte USB 0x01 report");
	const body = new Uint8Array(74);
	body[0] = 0x31;
	body[1] = btHeader & 0xff;
	body.set(wire.subarray(1, 64), 2);
	body.set(extra9.subarray(0, 9), 65);
	const out = appendCrc32(PS_INPUT_CRC_SEED, body);
	return out;
}
