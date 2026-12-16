// Derives the rb_pad and rb_spatial fixtures from the captured rest window and the captured calibration.
// Run from the repository root with the sibling checkout selected:
//   RB_ROSEBUTTON_DIR=/home/vgpnk/Projects/rosebutton bun src/pad/fixtures/generate.ts
import * as fs from "node:fs";
import { join } from "node:path";
import { DUALSENSE_PRODUCT_ID, SONY_VENDOR_ID } from "../constants.ts";
import { parseHex, parseReportLines, parseWireReport } from "../device.ts";
import { pitchRollDeg, tiltWords } from "../measure.ts";
import {
	rosebuttonHid,
	type ImuCalibration,
	type LayoutField,
	type RosebuttonHid,
	type TouchPoint,
} from "../rosebutton.ts";

const S16_MIN = -32768;
const S16_MAX = 32767;

const directory = import.meta.dir;
const rest = parseReportLines(fs.readFileSync(join(directory, "rest.hex"), "utf8"), "rest.hex");
const calibrationBytes = parseHex(fs.readFileSync(join(directory, "calibration.hex"), "utf8"), 41, "calibration.hex");
const hid = await rosebuttonHid();
const parsedCalibration = hid.parseDualSenseCalibration(calibrationBytes);
if (parsedCalibration === null) throw new Error("calibration.hex is not a DualSense feature report 0x05");
const calibration: ImuCalibration = parsedCalibration;

const usbLayout = hid.REPORT_LAYOUTS["dualsense-usb-0x01"];
if (usbLayout === undefined) throw new Error("rosebutton has no dualsense-usb-0x01 layout");
const layout: readonly LayoutField[] = usbLayout;
/** Payload offset of a report field, taken from rosebutton's own layout. */
function offsetOf(field: string): number {
	const found = layout.find((candidate) => candidate.field === field);
	if (found === undefined) throw new Error(`layout has no field ${field}`);
	return found.offset;
}

const ACCEL_OFFSETS: readonly [number, number, number] = [offsetOf("accel_x"), offsetOf("accel_y"), offsetOf("accel_z")];
const TOUCH_OFFSETS: readonly [number, number] = [offsetOf("touch0"), offsetOf("touch1")];
const TOUCH_COUNTER_OFFSET = offsetOf("touch_packet_counter");

/** Inverse of calibrateImu's accelerometer path: raw = g * range / 2 + (plus - trunc(range / 2)). */
function accelRaw(g: readonly [number, number, number]): [number, number, number] {
	const axes: readonly (readonly [number, number])[] = [
		[calibration.accXPlus, calibration.accXMinus],
		[calibration.accYPlus, calibration.accYMinus],
		[calibration.accZPlus, calibration.accZMinus],
	];
	return axes.map(([plus, minus], axis) => {
		const range = plus - minus;
		if (range === 0) throw new Error(`accelerometer axis ${axis} has a degenerate calibration range`);
		const bias = plus - Math.trunc(range / 2);
		const raw = Math.round((g[axis]! * range) / 2 + bias);
		if (raw < S16_MIN || raw > S16_MAX) throw new Error(`accelerometer axis ${axis} raw ${raw} does not fit s16`);
		return raw;
	}) as [number, number, number];
}

/**
 * Gravity in the contract frame for a nose-up pitch and right-side-up roll (yaw is unobservable).
 * Exact inverse of pitchRollDeg on the front hemisphere: atan2(-z, y) = pitch, atan2(x, y) = roll.
 */
function gravityAt(pitchDeg: number, rollDeg: number): [number, number, number] {
	const pitch = (pitchDeg * Math.PI) / 180;
	const roll = (rollDeg * Math.PI) / 180;
	const x = Math.sin(roll) * Math.cos(pitch);
	const y = Math.cos(roll) * Math.cos(pitch);
	const z = -Math.sin(pitch) * Math.cos(roll);
	const norm = Math.hypot(x, y, z);
	return [x / norm, y / norm, z / norm];
}

function writeS16(payload: Uint8Array, offset: number, value: number): void {
	payload[offset] = value & 0xff;
	payload[offset + 1] = (value >> 8) & 0xff;
}

/** Copies every rest report and lets the callback rewrite its 63-byte payload. */
function withPayload(rewrite: (payload: Uint8Array, index: number) => void): Uint8Array[] {
	return rest.map((report, index) => {
		const copy = Uint8Array.from(report);
		rewrite(copy.subarray(1), index);
		return copy;
	});
}

function poseFixture(pitchDeg: number, rollDeg: number): Uint8Array[] {
	const raw = accelRaw(gravityAt(pitchDeg, rollDeg));
	return withPayload((payload) => {
		ACCEL_OFFSETS.forEach((offset, axis) => writeS16(payload, offset, raw[axis]!));
	});
}

function stickUpFixture(): Uint8Array[] {
	const x = offsetOf("left_stick_x");
	const y = offsetOf("left_stick_y");
	return withPayload((payload) => {
		payload[x] = 128;
		payload[y] = 0;
	});
}

function stickUpRightFixture(): Uint8Array[] {
	const x = offsetOf("left_stick_x");
	const y = offsetOf("left_stick_y");
	return withPayload((payload) => {
		payload[x] = 255;
		payload[y] = 0;
	});
}

function r2HalfFixture(): Uint8Array[] {
	const offset = offsetOf("right_trigger");
	return withPayload((payload) => {
		payload[offset] = 128;
	});
}

/** Writes both touch slots explicitly; null leaves that slot inactive at the origin. */
function touchSlotsFixture(
	slot0: TouchPoint | null,
	slot1: TouchPoint | null,
	counterStart?: number,
): Uint8Array[] {
	const inactive: TouchPoint = { active: false, id: 0, x: 0, y: 0 };
	const points = [hid.encodeTouchPoint(slot0 ?? inactive), hid.encodeTouchPoint(slot1 ?? inactive)] as const;
	return withPayload((payload, index) => {
		payload.set(points[0], TOUCH_OFFSETS[0]);
		payload.set(points[1], TOUCH_OFFSETS[1]);
		if (counterStart !== undefined) payload[TOUCH_COUNTER_OFFSET] = (counterStart + index) & 0xff;
	});
}

function touchCentreFixture(): Uint8Array[] {
	return touchSlotsFixture({ active: true, id: 0, x: 960, y: 540 }, null);
}

function touchCounterFixture(): Uint8Array[] {
	return touchSlotsFixture({ active: true, id: 1, x: 700, y: 500 }, null, 0x20);
}

function touchWindowChangeFixture(): Uint8Array[] {
	const slot0Early = hid.encodeTouchPoint({ active: true, id: 3, x: 100, y: 200 });
	const slot1Inactive = hid.encodeTouchPoint({ active: false, id: 0, x: 0, y: 0 });
	const slot0Stale = hid.encodeTouchPoint({ active: false, id: 9, x: 1200, y: 800 });
	const slot1Late = hid.encodeTouchPoint({ active: true, id: 7, x: 1800, y: 1000 });
	return withPayload((payload, index) => {
		if (index < 25) {
			payload.set(slot0Early, TOUCH_OFFSETS[0]);
			payload.set(slot1Inactive, TOUCH_OFFSETS[1]);
		} else {
			payload.set(slot0Stale, TOUCH_OFFSETS[0]);
			payload.set(slot1Late, TOUCH_OFFSETS[1]);
		}
		payload[TOUCH_COUNTER_OFFSET] = (0x80 + index) & 0xff;
	});
}

function dpadUpRightFixture(): Uint8Array[] {
	const offset = offsetOf("buttons0");
	return withPayload((payload) => {
		payload[offset] = (payload[offset]! & 0xf0) | 0x01;
	});
}

function crossPressedFixture(): Uint8Array[] {
	const offset = offsetOf("buttons0");
	return withPayload((payload) => {
		payload[offset] = payload[offset]! | 0x20;
	});
}

interface DecodedEntry {
	fields: Record<string, unknown>;
	accelG: [number, number, number];
}

function decodeAll(reports: readonly Uint8Array[], hidModule: RosebuttonHid, name: string): DecodedEntry[] {
	if (reports.length !== 50) throw new Error(`${name}: expected 50 reports, got ${reports.length}`);
	return reports.map((wire, index) => {
		const framed = parseWireReport(wire);
		const report = hidModule.decodeSonyReport(SONY_VENDOR_ID, DUALSENSE_PRODUCT_ID, framed.reportId, framed.payload);
		if (report === null) throw new Error(`${name}[${index}]: generated report does not decode`);
		const number = (field: string): number => {
			const value = report.fields[field];
			if (typeof value !== "number") throw new Error(`${name}[${index}]: decoded report has no field ${field}`);
			return value;
		};
		const calibrated = hidModule.calibrateImu(
			[number("gyro_x"), number("gyro_y"), number("gyro_z")],
			[number("accel_x"), number("accel_y"), number("accel_z")],
			calibration,
		);
		return { fields: report.fields, accelG: calibrated.accelG };
	});
}

function expectNear(actual: number, expected: number, tolerance: number, label: string): void {
	if (Math.abs(actual - expected) > tolerance) {
		throw new Error(`${label}: got ${actual}, expected ${expected} ± ${tolerance}`);
	}
}

function writeFixture(name: string, reports: Uint8Array[]): void {
	fs.writeFileSync(join(directory, name), reports.map((report) => Buffer.from(report).toString("hex")).join("\n") + "\n");
}

/** Round-trips every report through the decoder so the tool is known to report the intended pose. */
function verifyPose(name: string, reports: Uint8Array[], expectedWords: string, pitchDeg?: number, rollDeg?: number): void {
	const decoded = decodeAll(reports, hid, name);
	decoded.forEach((entry, index) => {
		const pose = pitchRollDeg(entry.accelG);
		const magnitude = Math.hypot(...entry.accelG);
		expectNear(magnitude, 1, 0.002, `${name}[${index}] |a|`);
		if (pitchDeg !== undefined) expectNear(pose.pitchDeg, pitchDeg, 0.1, `${name}[${index}] pitch`);
		if (rollDeg !== undefined) expectNear(pose.rollDeg, rollDeg, 0.1, `${name}[${index}] roll`);
		const words = tiltWords(pose.pitchDeg, pose.rollDeg, entry.accelG[1] / magnitude);
		if (!words.startsWith(expectedWords)) {
			throw new Error(`${name}[${index}]: tilt "${words}" does not start with "${expectedWords}"`);
		}
	});
}

function verifyFields(name: string, reports: Uint8Array[], check: (fields: Record<string, unknown>, index: number) => void): DecodedEntry[] {
	const decoded = decodeAll(reports, hid, name);
	decoded.forEach((entry, index) => check(entry.fields, index));
	return decoded;
}

function expectFieldNumber(fields: Record<string, unknown>, field: string, expected: number, label: string): void {
	const actual = fields[field];
	if (actual !== expected) throw new Error(`${label}: ${field} is ${String(actual)}, expected ${String(expected)}`);
}

function expectTouch(
	fields: Record<string, unknown>,
	slot: 0 | 1,
	expected: TouchPoint,
	label: string,
): void {
	const prefix = `touch${slot}`;
	if (fields[`${prefix}.active`] !== expected.active) throw new Error(`${label}: ${prefix}.active mismatch`);
	expectFieldNumber(fields, `${prefix}.id`, expected.id, label);
	expectFieldNumber(fields, `${prefix}.x`, expected.x, label);
	expectFieldNumber(fields, `${prefix}.y`, expected.y, label);
}

const fixtures = new Map<string, Uint8Array[]>();
fixtures.set("roll-right-45.hex", poseFixture(0, 45));
fixtures.set("roll-left-45.hex", poseFixture(0, -45));
fixtures.set("nose-up-60.hex", poseFixture(60, 0));
fixtures.set("upside-down.hex", poseFixture(180, 0));
fixtures.set("left-stick-up.hex", stickUpFixture());
fixtures.set("r2-half.hex", r2HalfFixture());
fixtures.set("touch-centre.hex", touchCentreFixture());
fixtures.set("cross-pressed.hex", crossPressedFixture());
fixtures.set("pitch-roll-30-45.hex", poseFixture(30, 45));
fixtures.set("nose-down-60.hex", poseFixture(-60, 0));
fixtures.set("touch-top-left.hex", touchSlotsFixture({ active: true, id: 0, x: 0, y: 0 }, null));
fixtures.set("touch-bottom-right.hex", touchSlotsFixture(null, { active: true, id: 7, x: 1919, y: 1079 }));
fixtures.set(
	"touch-two.hex",
	touchSlotsFixture({ active: true, id: 3, x: 100, y: 200 }, { active: true, id: 7, x: 1800, y: 1000 }),
);
fixtures.set("stick-up-right.hex", stickUpRightFixture());
fixtures.set("dpad-up-right.hex", dpadUpRightFixture());

// Back-hemisphere poses, tie and deadzone boundary.
fixtures.set("nose-up-95.hex", poseFixture(95, 0));
fixtures.set("nose-up-120.hex", poseFixture(120, 0));
fixtures.set("nose-up-134.hex", poseFixture(134, 0));
fixtures.set("nose-up-135.hex", poseFixture(135, 0));
fixtures.set("roll-right-100.hex", poseFixture(0, 100));
fixtures.set("roll-right-95.hex", poseFixture(0, 95));
fixtures.set("roll-right-120.hex", poseFixture(0, 120));
fixtures.set("roll-left-120.hex", poseFixture(0, -120));
fixtures.set("roll-right-135.hex", poseFixture(0, 135));
fixtures.set("tilt-60-60.hex", poseFixture(60, 60));
fixtures.set("flat-14-5.hex", poseFixture(14.5, 0));
fixtures.set("nose-up-16.hex", poseFixture(16, 0));

// Remaining touch grid zones, exact cell boundaries, max id, stale inactive slot, counter and window change.
fixtures.set("touch-top.hex", touchSlotsFixture({ active: true, id: 0, x: 960, y: 0 }, null));
fixtures.set("touch-top-right.hex", touchSlotsFixture({ active: true, id: 0, x: 1919, y: 0 }, null));
fixtures.set("touch-left.hex", touchSlotsFixture({ active: true, id: 0, x: 0, y: 540 }, null));
fixtures.set("touch-right.hex", touchSlotsFixture({ active: true, id: 0, x: 1919, y: 540 }, null));
fixtures.set("touch-bottom.hex", touchSlotsFixture({ active: true, id: 0, x: 960, y: 1079 }, null));
fixtures.set("touch-boundary-640-360.hex", touchSlotsFixture({ active: true, id: 2, x: 640, y: 360 }, null));
fixtures.set("touch-boundary-1280-720.hex", touchSlotsFixture({ active: true, id: 2, x: 1280, y: 720 }, null));
fixtures.set("touch-id-127.hex", touchSlotsFixture({ active: true, id: 127, x: 100, y: 200 }, null));
fixtures.set(
	"touch-stale-slot.hex",
	touchSlotsFixture({ active: true, id: 5, x: 200, y: 900 }, { active: false, id: 9, x: 1200, y: 800 }),
);
fixtures.set("touch-counter.hex", touchCounterFixture());
fixtures.set("touch-window-change.hex", touchWindowChangeFixture());

for (const [name, reports] of fixtures) writeFixture(name, reports);

verifyPose("roll-right-45.hex", fixtures.get("roll-right-45.hex")!, "tilted right", 0, 45);
verifyPose("roll-left-45.hex", fixtures.get("roll-left-45.hex")!, "tilted left", 0, -45);
verifyPose("nose-up-60.hex", fixtures.get("nose-up-60.hex")!, "nose up", 60, 0);
verifyPose("upside-down.hex", fixtures.get("upside-down.hex")!, "upside down");
verifyPose("pitch-roll-30-45.hex", fixtures.get("pitch-roll-30-45.hex")!, "tilted right", 30, 45);
verifyPose("nose-down-60.hex", fixtures.get("nose-down-60.hex")!, "nose down", -60, 0);
verifyPose("nose-up-95.hex", fixtures.get("nose-up-95.hex")!, "nose up 95", 95, 0);
verifyPose("nose-up-120.hex", fixtures.get("nose-up-120.hex")!, "nose up 120", 120, 0);
verifyPose("nose-up-134.hex", fixtures.get("nose-up-134.hex")!, "nose up 134", 134, 0);
verifyPose("nose-up-135.hex", fixtures.get("nose-up-135.hex")!, "upside down", 135, 0);
verifyPose("roll-right-100.hex", fixtures.get("roll-right-100.hex")!, "on its side 100", 0, 100);
verifyPose("roll-right-95.hex", fixtures.get("roll-right-95.hex")!, "on its side 95", 0, 95);
verifyPose("roll-right-120.hex", fixtures.get("roll-right-120.hex")!, "on its side 120", 0, 120);
verifyPose("roll-left-120.hex", fixtures.get("roll-left-120.hex")!, "on its side 120", 0, -120);
verifyPose("roll-right-135.hex", fixtures.get("roll-right-135.hex")!, "upside down", 0, 135);
verifyPose("tilt-60-60.hex", fixtures.get("tilt-60-60.hex")!, "on its side 60", 60, 60);
verifyPose("flat-14-5.hex", fixtures.get("flat-14-5.hex")!, "flat face up", 14.5, 0);
verifyPose("nose-up-16.hex", fixtures.get("nose-up-16.hex")!, "nose up 16", 16, 0);

verifyFields("left-stick-up.hex", fixtures.get("left-stick-up.hex")!, (fields, index) => {
	expectFieldNumber(fields, "left_stick_y", 0, `left-stick-up[${index}]`);
	expectFieldNumber(fields, "left_stick_x", 128, `left-stick-up[${index}]`);
});
verifyFields("r2-half.hex", fixtures.get("r2-half.hex")!, (fields, index) => {
	expectFieldNumber(fields, "right_trigger", 128, `r2-half[${index}]`);
});
const centreInactive: TouchPoint = { active: false, id: 0, x: 0, y: 0 };
verifyFields("touch-centre.hex", fixtures.get("touch-centre.hex")!, (fields, index) => {
	expectTouch(fields, 0, { active: true, id: 0, x: 960, y: 540 }, `touch-centre[${index}]`);
	expectTouch(fields, 1, centreInactive, `touch-centre[${index}]`);
});
verifyFields("cross-pressed.hex", fixtures.get("cross-pressed.hex")!, (fields, index) => {
	if (fields["buttons0.cross"] !== true) throw new Error(`cross-pressed[${index}] does not decode as cross`);
});
verifyFields("stick-up-right.hex", fixtures.get("stick-up-right.hex")!, (fields, index) => {
	expectFieldNumber(fields, "left_stick_x", 255, `stick-up-right[${index}]`);
	expectFieldNumber(fields, "left_stick_y", 0, `stick-up-right[${index}]`);
});
verifyFields("dpad-up-right.hex", fixtures.get("dpad-up-right.hex")!, (fields, index) => {
	expectFieldNumber(fields, "buttons0.hat", 1, `dpad-up-right[${index}]`);
});

const staticTouchFixtures: readonly (readonly [string, TouchPoint, TouchPoint])[] = [
	["touch-top-left.hex", { active: true, id: 0, x: 0, y: 0 }, centreInactive],
	["touch-bottom-right.hex", centreInactive, { active: true, id: 7, x: 1919, y: 1079 }],
	[
		"touch-two.hex",
		{ active: true, id: 3, x: 100, y: 200 },
		{ active: true, id: 7, x: 1800, y: 1000 },
	],
	["touch-top.hex", { active: true, id: 0, x: 960, y: 0 }, centreInactive],
	["touch-top-right.hex", { active: true, id: 0, x: 1919, y: 0 }, centreInactive],
	["touch-left.hex", { active: true, id: 0, x: 0, y: 540 }, centreInactive],
	["touch-right.hex", { active: true, id: 0, x: 1919, y: 540 }, centreInactive],
	["touch-bottom.hex", { active: true, id: 0, x: 960, y: 1079 }, centreInactive],
	["touch-boundary-640-360.hex", { active: true, id: 2, x: 640, y: 360 }, centreInactive],
	["touch-boundary-1280-720.hex", { active: true, id: 2, x: 1280, y: 720 }, centreInactive],
	["touch-id-127.hex", { active: true, id: 127, x: 100, y: 200 }, centreInactive],
	["touch-stale-slot.hex", { active: true, id: 5, x: 200, y: 900 }, { active: false, id: 9, x: 1200, y: 800 }],
];
for (const [name, slot0, slot1] of staticTouchFixtures) {
	verifyFields(name, fixtures.get(name)!, (fields, index) => {
		expectTouch(fields, 0, slot0, `${name}[${index}]`);
		expectTouch(fields, 1, slot1, `${name}[${index}]`);
	});
}

verifyFields("touch-counter.hex", fixtures.get("touch-counter.hex")!, (fields, index) => {
	expectTouch(fields, 0, { active: true, id: 1, x: 700, y: 500 }, `touch-counter[${index}]`);
	expectTouch(fields, 1, centreInactive, `touch-counter[${index}]`);
	expectFieldNumber(fields, "touch_packet_counter", (0x20 + index) & 0xff, `touch-counter[${index}]`);
});

verifyFields("touch-window-change.hex", fixtures.get("touch-window-change.hex")!, (fields, index) => {
	if (index < 25) {
		expectTouch(fields, 0, { active: true, id: 3, x: 100, y: 200 }, `touch-window-change[${index}]`);
		expectTouch(fields, 1, centreInactive, `touch-window-change[${index}]`);
	} else {
		expectTouch(fields, 0, { active: false, id: 9, x: 1200, y: 800 }, `touch-window-change[${index}]`);
		expectTouch(fields, 1, { active: true, id: 7, x: 1800, y: 1000 }, `touch-window-change[${index}]`);
	}
	expectFieldNumber(fields, "touch_packet_counter", (0x80 + index) & 0xff, `touch-window-change[${index}]`);
});

console.log(`wrote ${fixtures.size} generated fixtures next to rest.hex and calibration.hex`);
