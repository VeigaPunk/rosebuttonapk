import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { decodeInputWire, loadCalibrationFile, parseFixtureText } from "../src/reports.mjs";
import { sampleFromInput } from "../src/physics.mjs";
import {
	buildSnapshot,
	capText,
	clampWindow,
	directionOf,
	dpadDirection,
	filterSamplesByWindow,
	fixed,
	formatSpatialText,
	isStale,
	navDirection,
	orientationQuaternion,
	response,
	STALE_AFTER_MS,
	sampleAgeMs,
	stickState,
	touchInfo,
	yawDeltaDeg,
} from "../src/spatial.mjs";
import { FIXTURES_DIR, fixture, runCli, scratchDir } from "./helpers.mjs";

const EXPECTED_PATH = path.join(FIXTURES_DIR, "spatial", "expected.json");
const calibration = loadCalibrationFile(fixture("calibration.hex"));

function loadExpected() {
	return JSON.parse(fs.readFileSync(EXPECTED_PATH, "utf8"));
}

function decodeFixture(name, cal = calibration) {
	const file = name.endsWith(".hex") ? name : `${name}.hex`;
	const wires = parseFixtureText(fs.readFileSync(fixture(file), "utf8"), file);
	const inputs = wires.map((wire) => decodeInputWire(wire, { calibration: cal }));
	const samples = inputs.map(sampleFromInput).filter(Boolean);
	return { wires, inputs, samples, latestInput: inputs[inputs.length - 1] };
}

function stripExtensions(snapshot) {
	const { extensions, ...base } = snapshot;
	return base;
}

function assertParity(actual, expected, where) {
	if (typeof expected === "number") {
		assert.equal(typeof actual, "number", `${where} type`);
		if (Number.isInteger(expected)) {
			assert.equal(actual, expected, `${where} exact integer`);
		} else {
			assert.ok(Math.abs(actual - expected) <= 1e-9, `${where}: ${actual} != ${expected}`);
		}
		return;
	}
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual), `${where} array`);
		assert.equal(actual.length, expected.length, `${where} length`);
		for (let i = 0; i < expected.length; i++) assertParity(actual[i], expected[i], `${where}[${i}]`);
		return;
	}
	if (expected !== null && typeof expected === "object") {
		assert.ok(actual !== null && typeof actual === "object", `${where} object`);
		assert.deepEqual(Object.keys(actual), Object.keys(expected), `${where} keys`);
		for (const key of Object.keys(expected)) assertParity(actual[key], expected[key], `${where}.${key}`);
		return;
	}
	assert.equal(actual, expected, where);
}

test("all 39 fixtures match committed golden text and details (zero mismatches)", () => {
	const expected = loadExpected();
	const names = Object.keys(expected);
	assert.equal(names.length, 39);
	const fixtureNames = fs
		.readdirSync(FIXTURES_DIR)
		.filter((f) => f.endsWith(".hex") && f !== "calibration.hex")
		.map((f) => f.slice(0, -4))
		.sort();
	assert.deepEqual([...names].sort(), fixtureNames);
	const extensionsKeys = [
		"tilt_from_flat_deg",
		"yaw_delta_deg",
		"orientation_quaternion",
		"motion_magnitude_g",
		"rotation_magnitude_dps",
	];
	let mismatches = 0;
	for (const name of names) {
		const golden = expected[name];
		const { inputs, samples, latestInput } = decodeFixture(name);
		const snapshot = buildSnapshot(latestInput, samples);
		assert.ok(snapshot, `${name} snapshot`);
		const text = formatSpatialText(snapshot);
		assert.equal(text, golden.text, `${name} text`);
		const base = stripExtensions(snapshot);
		assert.deepEqual(Object.keys(base), Object.keys(golden.details), `${name} key order`);
		assertParity(base, golden.details, name);
		assert.deepEqual(Object.keys(snapshot.extensions), extensionsKeys, `${name} extensions keys`);
		const quat = snapshot.extensions.orientation_quaternion;
		assert.equal(quat.length, 4);
		assert.ok(Math.abs(Math.hypot(...quat) - 1) < 1e-12, `${name} quaternion norm`);
		assert.ok(Number.isFinite(snapshot.extensions.tilt_from_flat_deg));
		assert.ok(Number.isFinite(snapshot.extensions.yaw_delta_deg));
		assert.ok(Number.isFinite(snapshot.extensions.motion_magnitude_g));
		assert.ok(Number.isFinite(snapshot.extensions.rotation_magnitude_dps));
		assert.ok(text.length <= 600);
		assert.equal(typeof snapshot.window_ms, "number");
		assert.equal(snapshot.window_ms, 200);
		assert.equal(snapshot.transport, "usb");
		assert.equal(snapshot.reports, 50);
		assert.ok(Math.abs(snapshot.rate_hz - 249.66499034458863) < 1e-9);
		const res = response(snapshot);
		assert.deepEqual(Object.keys(res), ["ok", "text", "spatial"]);
		assert.equal(res.ok, true);
		assert.equal(res.text, text);
		assert.equal(res.spatial, snapshot);
		assert.ok(!text.includes("extensions") && !text.includes("quaternion"));
		mismatches += text === golden.text ? 0 : 1;
	}
	assert.equal(mismatches, 0);
});

test("live capture fixture matches golden (live-50.hex)", () => {
	const golden = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, "spatial", "live-50.expected.json"), "utf8"));
	const { samples, latestInput } = decodeFixture(path.join("spatial", "live-50.hex"));
	assert.equal(samples.length, 50);
	const snapshot = buildSnapshot(latestInput, samples);
	assert.ok(snapshot);
	assert.equal(formatSpatialText(snapshot), golden.text);
	assert.deepEqual(Object.keys(stripExtensions(snapshot)), Object.keys(golden.details));
	assertParity(stripExtensions(snapshot), golden.details, "live-50");
});

test("snapshot guards unusable input and empty samples", () => {
	const { latestInput, samples } = decodeFixture("rest");
	assert.equal(buildSnapshot(null, samples), null);
	assert.equal(buildSnapshot(latestInput, []), null);
	assert.equal(buildSnapshot({ ...latestInput, decoder: "dualsense-bt-simple-0x01" }, samples), null);
	assert.equal(buildSnapshot({ ...latestInput, simple: true }, samples), null);
	assert.equal(buildSnapshot({ ...latestInput, audio_variant: true }, samples), null);
	assert.equal(buildSnapshot({ ...latestInput, timestamp_ticks: 0 }, samples), null);
});

test("window clamp matches JS Math.round and never overflows", () => {
	assert.equal(clampWindow(undefined), 200);
	assert.equal(clampWindow(null), 200);
	assert.equal(clampWindow(NaN), 200);
	assert.equal(clampWindow(Infinity), 200);
	assert.equal(clampWindow(-Infinity), 200);
	for (const value of [1, 19.4, 19.5, 19.6, 20, 20.4, -5, 0, -0.5]) {
		assert.equal(clampWindow(value), 20, `clamp ${value}`);
	}
	assert.equal(clampWindow(20.5), 21);
	assert.equal(clampWindow(5000), 2000);
	assert.equal(clampWindow(1e20), 2000);
	assert.equal(clampWindow(-1e20), 20);

	const { latestInput, samples } = decodeFixture("rest");
	assert.equal(buildSnapshot(latestInput, samples).window_ms, 200);
	assert.equal(buildSnapshot(latestInput, samples, 1e20).window_ms, 2000);
	assert.equal(buildSnapshot(latestInput, samples, 5000).window_ms, 2000);
	assert.equal(buildSnapshot(latestInput, samples, 1).window_ms, 20);
	assert.equal(buildSnapshot(latestInput, samples, NaN).window_ms, 200);
	assert.equal(buildSnapshot(latestInput, samples, Infinity).window_ms, 200);
});

test("direction sectors, deadzone and stick clipping", () => {
	assert.equal(directionOf(0.2, 0), "none");
	assert.equal(directionOf(0, -0.2), "none");
	assert.equal(directionOf(0.2000000001, 0), "right");
	assert.equal(directionOf(NaN, 0), "none");
	assert.equal(directionOf(0.5, 0.5, Infinity), "none");

	const centers = [
		[0, "right"],
		[45, "up-right"],
		[90, "up"],
		[135, "up-left"],
		[180, "left"],
		[-135, "down-left"],
		[-90, "down"],
		[-45, "down-right"],
	];
	for (const [deg, expected] of centers) {
		const rad = (deg * Math.PI) / 180;
		assert.equal(directionOf(Math.cos(rad), Math.sin(rad)), expected, `center ${deg}`);
	}
	const at = (deg) => directionOf(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
	assert.equal(at(22.5), "up-right");
	assert.equal(at(-22.5), "right");
	assert.equal(at(67.5), "up");
	assert.equal(at(-67.5), "down-right");
	assert.equal(at(22.4), "right");
	assert.equal(at(22.6), "up-right");

	const diagonal = stickState(1, 1);
	assert.deepEqual(diagonal, { dir: "up-right", magnitude: 1, x: 1, y: 1 });
	const nan = stickState(NaN, 0.5);
	assert.deepEqual(nan, { dir: "none", magnitude: 0, x: 0, y: 0 });
	const cleanZero = stickState(0, -0);
	assert.ok(Object.is(cleanZero.y, 0), "negative zero normalized");
	const huge = stickState(Number.MAX_VALUE, Number.MAX_VALUE);
	assert.equal(huge.dir, "none");
	assert.equal(huge.magnitude, 1);
});

test("d-pad direction and nav priority", () => {
	const none = { up: false, down: false, left: false, right: false };
	assert.equal(dpadDirection(none), "none");
	assert.equal(dpadDirection({ ...none, up: true }), "up");
	assert.equal(dpadDirection({ ...none, down: true }), "down");
	assert.equal(dpadDirection({ ...none, left: true }), "left");
	assert.equal(dpadDirection({ ...none, right: true }), "right");
	assert.equal(dpadDirection({ ...none, up: true, right: true }), "up-right");
	assert.equal(dpadDirection({ ...none, up: true, left: true }), "up-left");
	assert.equal(dpadDirection({ ...none, down: true, right: true }), "down-right");
	assert.equal(dpadDirection({ ...none, down: true, left: true }), "down-left");
	assert.equal(dpadDirection({ up: true, down: true, left: true, right: true }), "up-right");

	assert.equal(navDirection("none", "left", "right"), "left");
	assert.equal(navDirection("none", "none", "right"), "right");
	assert.equal(navDirection("none", "none", "none"), "none");
	assert.equal(navDirection("down", "left", "right"), "down");
});

test("touch grid boundaries, zones and out-of-panel values", () => {
	const b640 = touchInfo(0, 2, 640, 360);
	assert.equal(b640.cell_x, 1);
	assert.equal(b640.cell_y, 1);
	assert.equal(b640.zone, "center");
	assert.equal(b640.norm_x, 640 / 1920);
	assert.equal(b640.norm_y, 360 / 1080);
	assert.deepEqual(Object.keys(b640), [
		"slot",
		"id",
		"raw_x",
		"raw_y",
		"norm_x",
		"norm_y",
		"cell_x",
		"cell_y",
		"zone",
	]);
	const b1280 = touchInfo(0, 2, 1280, 720);
	assert.equal(b1280.cell_x, 2);
	assert.equal(b1280.cell_y, 2);
	assert.equal(b1280.zone, "bottom-right");
	assert.equal(touchInfo(0, 1, 639, 359).cell_x, 0);
	assert.equal(touchInfo(0, 1, 639, 359).cell_y, 0);
	assert.equal(touchInfo(0, 1, 1279, 719).cell_x, 1);
	assert.equal(touchInfo(0, 1, 1279, 719).cell_y, 1);
	assert.equal(touchInfo(0, 1, 1919, 1079).cell_x, 2);
	assert.equal(touchInfo(0, 1, 1919, 1079).cell_y, 2);
	const negative = touchInfo(0, 1, -100, -100);
	assert.equal(negative.cell_x, 0);
	assert.equal(negative.cell_y, 0);
	assert.equal(negative.zone, "top-left");
	assert.equal(negative.norm_x, -100 / 1920);
	assert.equal(negative.norm_y, -100 / 1080);
	const high = touchInfo(1, 127, 4095, 4095);
	assert.equal(high.cell_x, 2);
	assert.equal(high.cell_y, 2);
	assert.equal(high.zone, "bottom-right");
	assert.equal(high.norm_x, 4095 / 1920);
	const zones = [
		["top-left", "top", "top-right"],
		["left", "center", "right"],
		["bottom-left", "bottom", "bottom-right"],
	];
	for (let cy = 0; cy < 3; cy++) {
		for (let cx = 0; cx < 3; cx++) {
			const info = touchInfo(0, 1, cx * 640 + 10, cy * 360 + 10);
			assert.equal(info.cell_x, cx);
			assert.equal(info.cell_y, cy);
			assert.equal(info.zone, zones[cy][cx]);
		}
	}
	assert.throws(() => touchInfo(0, 1, NaN, 0), /touch coordinates must be finite/);
});

test("fixed matches JS toFixed quirks", () => {
	assert.equal(fixed(-0.001, 2), "0.00");
	assert.equal(fixed(-0.004, 2), "0.00");
	assert.equal(fixed(-0.005, 2), "-0.01");
	assert.equal(fixed(1.005, 2), "1.00");
	assert.equal(fixed(2.675, 2), "2.67");
	assert.equal(fixed(-0.9375, 3), "-0.938");
	assert.equal(fixed(0.125, 2), "0.13");
	assert.equal(fixed(-0.125, 2), "-0.13");
	assert.equal(fixed(-0, 2), "0.00");
	assert.equal(fixed(0, 3), "0.000");
	assert.equal(fixed(NaN, 2), "NaN");
	assert.equal(fixed(Infinity, 2), "Infinity");
	assert.equal(fixed(-Infinity, 2), "-Infinity");
});

test("format text handles non-finite values and caps length", () => {
	const snapshot = {
		window_ms: 200,
		transport: "usb",
		rate_hz: NaN,
		reports: 1,
		pose: { pitch_deg: NaN, roll_deg: Infinity, tilt: "flat face up" },
		nav: "none",
		sticks: {
			left: { dir: "none", magnitude: 0, x: 0, y: 0 },
			right: { dir: "none", magnitude: 0, x: 0, y: 0 },
		},
		dpad: "none",
		touches: [],
	};
	const text = formatSpatialText(snapshot);
	assert.ok(text.startsWith("space NaN Hz, 1 reports"));
	assert.ok(text.includes("pose pitch NaN roll Infinity deg"));
	assert.ok(text.endsWith("| touch none"));
	assert.equal(capText("a".repeat(601)).length, 600);
	const emoji = capText("😀".repeat(400));
	assert.ok(emoji.length <= 600 && emoji.endsWith("…"));
	for (const ch of emoji) assert.ok(ch.length === 2 || ch === "…");
});

test("extensions are deterministic, physics-derived and use trapezoidal yaw", () => {
	const { latestInput, samples } = decodeFixture("rest");
	const snapshot = buildSnapshot(latestInput, samples);
	const ext = snapshot.extensions;
	const restYaw = ext.yaw_delta_deg;
	assert.ok(Math.abs(restYaw - -0.0632641118644068) < 1e-9, `rest yaw ${restYaw}`);
	assert.ok(ext.tilt_from_flat_deg > 9 && ext.tilt_from_flat_deg < 11);
	const quaternion = ext.orientation_quaternion;
	assert.ok(Math.abs(Math.hypot(...quaternion) - 1) < 1e-12);
	assert.ok(Math.abs(quaternion[0] - 0.9963021113565104) < 1e-9);

	const synthetic = [
		{ transport: "usb", sensorTicks: 0xfffff000, gyroDps: [0, 90, 0], accelG: [0, 1, 0] },
		{ transport: "usb", sensorTicks: (0xfffff000 + 12000) >>> 0, gyroDps: [0, 90, 0], accelG: [0, 1, 0] },
	];
	const sync = buildSnapshot(latestInput, synthetic, 200);
	assert.ok(Math.abs(sync.extensions.yaw_delta_deg - (90 * 12000) / 3_000_000) < 1e-12);
	assert.equal(sync.extensions.tilt_from_flat_deg, 0);
	assert.equal(sync.extensions.motion_magnitude_g, 1);
	assert.equal(sync.extensions.rotation_magnitude_dps, 90);
	assert.deepEqual(sync.extensions.orientation_quaternion, [1, 0, 0, 0]);
	assert.equal(sync.pose.tilt, "flat face up");

	const ramp = [
		{ sensorTicks: 1000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] },
		{ sensorTicks: 13000, gyroDps: [0, 90, 0], accelG: [0, 1, 0] },
		{ sensorTicks: 25000, gyroDps: [0, 90, 0], accelG: [0, 1, 0] },
		{ sensorTicks: 37000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] },
	];
	assert.ok(Math.abs(yawDeltaDeg(ramp) - 0.72) < 1e-12);
	assert.equal(yawDeltaDeg([]), 0);
	assert.equal(yawDeltaDeg([ramp[0]]), 0);

	const zeroAccel = [
		{ sensorTicks: 1000, gyroDps: [0, 0, 0], accelG: [0, 0, 0] },
		{ sensorTicks: 13000, gyroDps: [0, 0, 0], accelG: [0, 0, 0] },
	];
	const zeroSnap = buildSnapshot(latestInput, zeroAccel, 200);
	assert.equal(zeroSnap.extensions.tilt_from_flat_deg, 0);
	assert.equal(zeroSnap.extensions.motion_magnitude_g, 0);
	assert.equal(zeroSnap.extensions.yaw_delta_deg, 0);

	const tilt = [
		{ sensorTicks: 1000, gyroDps: [0, 0, 0], accelG: [0, 0, 1] },
		{ sensorTicks: 13000, gyroDps: [0, 0, 0], accelG: [0, 0, 1] },
	];
	assert.ok(Math.abs(buildSnapshot(latestInput, tilt).extensions.tilt_from_flat_deg - 90) < 1e-9);
});

test("orientation quaternion uses R = R_x(pitch) * R_z(roll) with zero yaw", () => {
	assert.deepEqual(orientationQuaternion(0, 0), [1, 0, 0, 0]);
	const pitch = orientationQuaternion(60, 0);
	assert.ok(Math.abs(pitch[0] - Math.cos(Math.PI / 6)) < 1e-12);
	assert.ok(Math.abs(pitch[1] - Math.sin(Math.PI / 6)) < 1e-12);
	assert.equal(pitch[2], 0);
	assert.equal(pitch[3], 0);
	const roll = orientationQuaternion(0, 45);
	assert.ok(Math.abs(roll[0] - Math.cos(Math.PI / 8)) < 1e-12);
	assert.equal(roll[1], 0);
	assert.equal(roll[2], 0);
	assert.ok(Math.abs(roll[3] - Math.sin(Math.PI / 8)) < 1e-12);
	const combined = orientationQuaternion(30, 45);
	const hp = (30 * Math.PI) / 360;
	const hr = (45 * Math.PI) / 360;
	const expected = [
		Math.cos(hp) * Math.cos(hr),
		Math.sin(hp) * Math.cos(hr),
		-Math.sin(hp) * Math.sin(hr),
		Math.cos(hp) * Math.sin(hr),
	];
	for (let i = 0; i < 4; i++) assert.ok(Math.abs(combined[i] - expected[i]) < 1e-12);
	assert.ok(Math.abs(Math.hypot(...combined) - 1) < 1e-12);
	assert.deepEqual(orientationQuaternion(NaN, 0), [1, 0, 0, 0]);
});

test("CLI spatial fixture, inline hex, window clamp and errors", () => {
	const expected = loadExpected();
	const restJson = runCli(["spatial", "--input", fixture("rest.hex"), "--calibration", fixture("calibration.hex"), "--json"]);
	assert.equal(restJson.status, 0, restJson.stderr);
	const body = JSON.parse(restJson.stdout);
	assert.equal(body.ok, true);
	assert.equal(body.text, expected.rest.text);
	assert.deepEqual(Object.keys(body), ["ok", "text", "spatial"]);
	assertParity(stripExtensions(body.spatial), expected.rest.details, "cli-rest");
	assert.deepEqual(Object.keys(body.spatial.extensions), [
		"tilt_from_flat_deg",
		"yaw_delta_deg",
		"orientation_quaternion",
		"motion_magnitude_g",
		"rotation_magnitude_dps",
	]);

	const textMode = runCli(["spatial", "--input", `@${fixture("touch-two.hex")}`, "--json"]);
	assert.equal(textMode.status, 0, textMode.stderr);
	const touchBody = JSON.parse(textMode.stdout);
	assert.equal(touchBody.text, expected["touch-two"].text);
	assertParity(stripExtensions(touchBody.spatial), expected["touch-two"].details, "cli-touch-two");

	const plainText = runCli(["spatial", "--input", fixture("rest.hex")]);
	assert.equal(plainText.status, 0, plainText.stderr);
	assert.equal(plainText.stdout.trimEnd(), expected.rest.text);

	// Literal `@hex` inline form and raw single-report hex.
	const firstLine = fs.readFileSync(fixture("rest.hex"), "utf8").split(/\r?\n/)[0].trim();
	const single = runCli(["spatial", "--input", firstLine, "--json"]);
	assert.equal(single.status, 0, single.stderr);
	const singleBody = JSON.parse(single.stdout);
	assert.equal(singleBody.spatial.reports, 1);
	assert.equal(singleBody.spatial.rate_hz, 0);
	assert.equal(singleBody.spatial.window_ms, 200);
	assert.ok(singleBody.text.startsWith("space 0 Hz, 1 reports"));
	const atHex = runCli(["spatial", "--input", `@${firstLine}`, "--json"]);
	assert.equal(atHex.status, 0, atHex.stderr);
	assert.equal(JSON.parse(atHex.stdout).text, singleBody.text);

	// Window is clamped first and then applied as a sensor-tick tail filter (see dedicated test).
	const smallWindow = runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "1", "--json"]);
	assert.equal(smallWindow.status, 0, smallWindow.stderr);
	const smallBody = JSON.parse(smallWindow.stdout);
	assert.equal(smallBody.spatial.window_ms, 20);
	assert.equal(smallBody.spatial.reports, 5);
	const bigWindow = runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "5000", "--json"]);
	assert.equal(bigWindow.status, 0, bigWindow.stderr);
	assert.equal(JSON.parse(bigWindow.stdout).spatial.window_ms, 2000);
	const roundWindow = runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "20.5", "--json"]);
	assert.equal(roundWindow.status, 0, roundWindow.stderr);
	assert.equal(JSON.parse(roundWindow.stdout).spatial.window_ms, 21);

	// Calibration as plain file path and default calibration match explicit @file.
	const plainCal = runCli(["spatial", "--input", fixture("rest.hex"), "--calibration", fixture("calibration.hex"), "--json"]);
	assert.equal(plainCal.status, 0, plainCal.stderr);
	assert.equal(JSON.parse(plainCal.stdout).text, expected.rest.text);
	const defaultCal = runCli(["spatial", "--input", fixture("rest.hex"), "--json"]);
	assert.equal(defaultCal.status, 0, defaultCal.stderr);
	assert.equal(JSON.parse(defaultCal.stdout).text, expected.rest.text);

	// Usage and data errors.
	assert.equal(runCli(["spatial"]).status, 2);
	assert.equal(runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "abc"]).status, 2);
	assert.equal(runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "Infinity"]).status, 2);
	assert.equal(runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms="]).status, 2);
	assert.equal(runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms=   "]).status, 2);
	assert.equal(runCli(["spatial", "--input", fixture("rest.hex"), "--window-ms", "   "]).status, 2);
	const missing = runCli(["spatial", "--input", "/nonexistent/spatial.hex", "--json"]);
	assert.equal(missing.status, 1);
	assert.equal(JSON.parse(missing.stdout).ok, false);

	const dir = scratchDir("spatial-cli-");
	const emptyFile = path.join(dir, "empty.hex");
	fs.writeFileSync(emptyFile, "\n\n");
	const empty = runCli(["spatial", "--input", emptyFile, "--json"]);
	assert.equal(empty.status, 1);
	assert.equal(JSON.parse(empty.stdout).ok, false);
	assert.match(JSON.parse(empty.stdout).message, /no reports/);

	const simpleHex = `01${"00".repeat(9)}`;
	const simple = runCli(["spatial", "--input", simpleHex, "--json"]);
	assert.equal(simple.status, 1);
	const simpleBody = JSON.parse(simple.stdout);
	assert.equal(simpleBody.ok, false);
	assert.equal(simpleBody.code, "E_NO_DATA");
	assert.match(simpleBody.message, /Bluetooth simple/);

	// Mixed simple + full fixture: simple frame is skipped; latest full report drives the snapshot.
	const mixedFile = path.join(dir, "mixed.hex");
	fs.writeFileSync(mixedFile, `${simpleHex}\n${firstLine}\n`);
	const mixed = runCli(["spatial", "--input", mixedFile, "--json"]);
	assert.equal(mixed.status, 0, mixed.stderr);
	const mixedBody = JSON.parse(mixed.stdout);
	assert.equal(mixedBody.spatial.reports, 1);
	assert.equal(mixedBody.text, singleBody.text);

	// Zero-timestamp reports carry no usable IMU sample and are skipped in any position,
	// matching Kotlin SpatialComputer.isUsableInput + BridgeRuntime frame ingestion.
	const zeroBytes = Buffer.from(firstLine, "hex");
	zeroBytes.fill(0, 28, 32);
	const zeroLine = zeroBytes.toString("hex");
	const restText = fs.readFileSync(fixture("rest.hex"), "utf8");
	const zeroFirst = path.join(dir, "zero-first.hex");
	fs.writeFileSync(zeroFirst, `${zeroLine}\n${restText}\n`);
	const zeroLast = path.join(dir, "zero-last.hex");
	fs.writeFileSync(zeroLast, `${restText.trimEnd()}\n${zeroLine}\n`);
	for (const [label, file] of [["zero-first", zeroFirst], ["zero-last", zeroLast]]) {
		const run = runCli(["spatial", "--input", file, "--calibration", fixture("calibration.hex"), "--json"]);
		assert.equal(run.status, 0, `${label}: ${run.stderr}`);
		const parsed = JSON.parse(run.stdout);
		assert.equal(parsed.text, expected.rest.text, `${label} text`);
		assert.equal(parsed.spatial.reports, 50, `${label} reports`);
		assertParity(stripExtensions(parsed.spatial), expected.rest.details, label);
	}
	const zeroOnly = path.join(dir, "zero-only.hex");
	fs.writeFileSync(zeroOnly, `${zeroLine}\n`);
	const zeroRun = runCli(["spatial", "--input", zeroOnly, "--json"]);
	assert.equal(zeroRun.status, 1);
	assert.equal(JSON.parse(zeroRun.stdout).code, "E_NO_DATA");
});

test("CLI spatial --window-ms filters tail samples by sensor ticks (APK parity)", () => {
	for (const [windowMs, expectedReports] of [[20, 5], [21, 6], [200, 50]]) {
		const run = runCli(["spatial", "--input", fixture("rest.hex"), "--calibration", fixture("calibration.hex"), "--window-ms", String(windowMs), "--json"]);
		assert.equal(run.status, 0, run.stderr);
		const body = JSON.parse(run.stdout);
		assert.equal(body.spatial.window_ms, windowMs);
		assert.equal(body.spatial.reports, expectedReports, `window ${windowMs}`);
		assert.match(body.text, new RegExp(`^space \\d+ Hz, ${expectedReports} reports`));
	}
});

test("yawDeltaDeg skips duplicate, regressed and >50ms gap intervals", () => {
	const mk = (sensorTicks, yawDps) => ({ sensorTicks: sensorTicks >>> 0, gyroDps: [0, yawDps, 0], accelG: [0, 1, 0] });
	// duplicate timestamp contributes 0
	assert.ok(Math.abs(yawDeltaDeg([mk(0, 90), mk(12000, 90), mk(12000, 90), mk(24000, 90)]) - 0.72) < 1e-12);
	// exact 50 ms max integrates; one tick beyond is skipped
	assert.ok(Math.abs(yawDeltaDeg([mk(0, 90), mk(150000, 90)]) - 4.5) < 1e-12);
	assert.equal(yawDeltaDeg([mk(0, 90), mk(150001, 90)]), 0);
	// 100 ms gap skipped
	assert.equal(yawDeltaDeg([mk(0, 90), mk(300000, 90)]), 0);
	// 1-tick regression skipped
	assert.ok(Math.abs(yawDeltaDeg([mk(0, 90), mk(12000, 90), mk(11999, 90)]) - 0.36) < 1e-12);
	assert.equal(yawDeltaDeg([mk(12000, 90), mk(11999, 90)]), 0);
	// forward 32-bit wrap <= max integrates
	assert.ok(Math.abs(yawDeltaDeg([mk(0xfffff000, 90), mk((0xfffff000 + 12000) >>> 0, 90)]) - 0.36) < 1e-12);
	// mixed sequence: duplicate + regression + 276000-tick gap skipped, exact 150000-tick interval kept
	const mixed = [
		mk(0xfffff000, 90),
		mk((0xfffff000 + 12000) >>> 0, 90),
		mk((0xfffff000 + 24000) >>> 0, 0),
		mk((0xfffff000 + 24000) >>> 0, 90),
		mk((0xfffff000 + 23999) >>> 0, 90),
		mk((0xfffff000 + 300000) >>> 0, 90),
		mk((0xfffff000 + 450000) >>> 0, 90),
	];
	assert.ok(Math.abs(yawDeltaDeg(mixed) - 5.04) < 1e-12);
});

test("filterSamplesByWindow ignores out-of-order regressions and keeps wrapped tails", () => {
	const mk = (sensorTicks) => ({ sensorTicks: sensorTicks >>> 0, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	const ordered = [];
	for (let i = 0; i < 600; i++) ordered.push(mk(i * 1000));
	const old = mk(500);
	const filtered = filterSamplesByWindow([...ordered, old], 200);
	assert.equal(filtered.length, 600);
	assert.equal(filtered[filtered.length - 1].sensorTicks, 599000);
	assert.equal(filtered.includes(old), false);
	assert.deepEqual(
		filtered.map((s) => s.sensorTicks),
		ordered.map((s) => s.sensorTicks),
	);

	// regression in the middle is dropped; window is computed from the retained newest
	const middle = [mk(0), mk(1000), mk(500), mk(2000)];
	assert.deepEqual(filterSamplesByWindow(middle, 200).map((s) => s.sensorTicks), [0, 1000, 2000]);

	// forward wrap around 2^32 remains ordered and accepted
	const wrapped = [];
	const start = 0xffff0000;
	for (let i = 0; i < 600; i++) wrapped.push(mk((start + i * 1000) >>> 0));
	const wrappedFiltered = filterSamplesByWindow(wrapped, 200);
	assert.equal(wrappedFiltered.length, 600);
	assert.equal(wrappedFiltered[0].sensorTicks, start);
	assert.equal(wrappedFiltered[wrappedFiltered.length - 1].sensorTicks, (start + 599000) >>> 0);
});

test("sampleAgeMs, isStale and buildSnapshot injectable clock parity", () => {
	const mk = (timeMs) => ({ timeMs, sensorTicks: 1000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	assert.equal(STALE_AFTER_MS, 1000);
	assert.equal(sampleAgeMs([], 5000), null);
	assert.equal(sampleAgeMs(null, 5000), null);
	assert.equal(sampleAgeMs([mk(1000)], Number.NaN), null);
	assert.equal(sampleAgeMs([mk(Number.NaN)], 5000), null);
	assert.equal(sampleAgeMs([{ sensorTicks: 1 }], 5000), null);
	const unordered = [mk(500), mk(1000), mk(300)];
	assert.equal(sampleAgeMs(unordered, 1250), 250);
	assert.equal(sampleAgeMs(unordered, 1000), 0);
	assert.ok(Object.is(sampleAgeMs(unordered, 1000), 0));
	assert.equal(sampleAgeMs(unordered, 900), -100);

	assert.equal(isStale([], 1000), false);
	assert.equal(isStale([mk(1000)], 2000), false);
	assert.equal(isStale([mk(1000)], 2001), true);
	assert.equal(isStale([mk(1000)], 900), false);
	assert.equal(isStale([mk(1000)], 1500, 400), true);
	assert.equal(isStale([mk(1000)], 1400, 400), false);

	const { latestInput, samples } = decodeFixture("rest");
	const base = buildSnapshot(latestInput, samples);
	const timed = samples.map((sample, i) => ({ ...sample, timeMs: 10_000 + i * 4 }));
	const newestMs = 10_000 + (samples.length - 1) * 4;
	assert.deepEqual(buildSnapshot(latestInput, timed, 200, { nowMs: newestMs + 1000 }), base);
	assert.deepEqual(buildSnapshot(latestInput, timed, 200, { nowMs: newestMs - 500 }), base);
	assert.deepEqual(buildSnapshot(latestInput, timed, 200, { nowMs: null }), base);
	assert.deepEqual(buildSnapshot(latestInput, timed), base);
	assert.equal(buildSnapshot(latestInput, timed, 200, { nowMs: newestMs + 1001 }), null);
	assert.equal(buildSnapshot(latestInput, timed, 200, { nowMs: newestMs + 100, maxAgeMs: 50 }), null);
	assert.deepEqual(buildSnapshot(latestInput, timed, 200, { nowMs: newestMs + 100, maxAgeMs: 100 }), base);
	// Samples without finite timeMs have no age and bypass staleness.
	assert.deepEqual(buildSnapshot(latestInput, samples, 200, { nowMs: 999_999 }), base);
});
