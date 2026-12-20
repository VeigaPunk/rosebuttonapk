import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import {
	appendCrc32,
	buildBtFullWireFromUsb,
	calibrateImu,
	checkCrc32,
	checkFeatureCrc,
	crc32,
	crc32Seeded,
	decodeInputReport,
	decodeInputWire,
	decodeTouchPoint,
	dualSenseBatteryKernel,
	fromHex,
	loadCalibrationFile,
	parseCalibration,
	parseFixtureText,
	parseWireInput,
	toHex,
	PS_FEATURE_CRC_SEED,
	PS_INPUT_CRC_SEED,
	PS_OUTPUT_CRC_SEED,
} from "../src/reports.mjs";
import { sampleFromInput } from "../src/physics.mjs";
import { fixture, FIXTURES_DIR } from "./helpers.mjs";

test("crc32 standard vector and seeded helper", () => {
	const featureBody = new Uint8Array(37);
	featureBody[0] = 0x05;
	const featureWithCrc = appendCrc32(PS_FEATURE_CRC_SEED, featureBody);
	assert.equal(featureWithCrc.length, 41);
	assert.equal(checkFeatureCrc(featureWithCrc).ok, true);
	assert.equal(checkFeatureCrc(featureWithCrc.subarray(0, 37)).ok, false);
	const bytes = new TextEncoder().encode("123456789");
	assert.equal(crc32(bytes), 0xcbf43926);
	const seeded = crc32Seeded(0xa1, bytes);
	assert.equal(seeded, crc32(Uint8Array.of(0xa1, ...bytes)));
	const withCrc = appendCrc32(PS_INPUT_CRC_SEED, bytes);
	assert.equal(withCrc.length, bytes.length + 4);
	assert.equal(checkCrc32(PS_INPUT_CRC_SEED, withCrc).ok, true);
	withCrc[0] ^= 0xff;
	assert.equal(checkCrc32(PS_INPUT_CRC_SEED, withCrc).ok, false);
	assert.notEqual(PS_INPUT_CRC_SEED, PS_OUTPUT_CRC_SEED);
	assert.notEqual(PS_OUTPUT_CRC_SEED, PS_FEATURE_CRC_SEED);
});

test("rest fixture decodes USB 0x01 golden fields", () => {
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	assert.equal(wires.length, 50);
	assert.equal(wires[0].length, 64);
	const calibration = loadCalibrationFile(fixture("calibration.hex"));
	const parsed = parseWireInput(wires[0]);
	assert.equal(parsed.reportId, 0x01);
	assert.equal(parsed.framing, "usb");
	const input = decodeInputWire(wires[0], { calibration });
	assert.equal(input.decoder, "dualsense-usb-0x01");
	assert.equal(input.model, "dualsense");
	assert.equal(input.transport, "usb");
	assert.equal(input.seq, 247);
	assert.deepEqual(input.buttons, []);
	assert.deepEqual(input.touch, []);
	assert.equal(input.touchpad_click, false);
	assert.equal(input.status.battery_percent, 100);
	assert.equal(input.status.battery_status, "full");
	assert.equal(input.sticks.lx, 0);
	assert.ok(Math.abs(input.sticks.rx - -0.015625) < 1e-12);
	assert.ok(Math.abs(input.sticks.ry - -0.0234375) < 1e-12);
	assert.ok(Math.abs(input.sticks.ry_up - 0.0234375) < 1e-12);
	assert.equal(input.raw.gyro.length, 3);
	assert.equal(input.raw.accel.length, 3);
	assert.equal(input.fields["buttons0.hat_direction"], "released");
	assert.equal(input.fields["buttons2.edge_bits_reported_by_kernel"], false);
	assert.equal(input.fields.calibration_applied, true);
	assert.ok(Number.isFinite(input.fields["accel_y.calibrated_g"]));
	assert.ok(Number.isFinite(input.fields["gyro_x.calibrated_kernel_dps"]));
	// controls map uses rosebutton canonical ids
	assert.equal(input.controls["face.bottom"], 0);
	assert.equal(input.controls["axis.lx"], input.sticks.lx);
	assert.equal(input.controls["trigger.l2.value"], 0);
	assert.equal(input.controls["touch.0.active"], 0);
	assert.equal(input.controls["imu.accel.y"], input.raw.accel[1]);
	assert.equal(input.controls["imu.accel.y.calibrated"], input.fields["accel_y.calibrated_g"]);
	assert.equal(input.controls["status.battery"], 100);
});

test("calibration feature 0x05 parses with and without id", () => {
	const text = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const bytes = fromHex(text, "calibration");
	assert.equal(bytes.length, 41);
	assert.equal(bytes[0], 0x05);
	const withId = parseCalibration(bytes);
	const withoutId = parseCalibration(bytes.subarray(1));
	assert.deepEqual(withId, withoutId);
	assert.equal(withId.gyroPitchBias, 0);
	assert.equal(withId.gyroYawBias, -3);
	assert.equal(withId.gyroRollBias, 0);
	assert.equal(withId.gyroSpeedPlus, 0x021c);
	assert.equal(withId.gyroSpeedMinus, 0x021c);
	assert.equal(withId.accXPlus, 0x200a);
	assert.equal(withId.accZMinus, -0x2025);
	assert.throws(() => parseCalibration(new Uint8Array(41).fill(0x06)), /report id 0x05/);
	assert.throws(() => parseCalibration(new Uint8Array(39)), /expected 41 bytes/);
	assert.throws(() => parseCalibration("not hex"), /invalid hex/);
});

test("calibration feature 0x05 validates optional Bluetooth CRC", () => {
	const fixtureBytes = fromHex(fs.readFileSync(fixture("calibration.hex"), "utf8").trim(), "calibration");
	assert.deepEqual(fixtureBytes.subarray(37), new Uint8Array(4));
	const expected = parseCalibration(fixtureBytes);
	assert.deepEqual(parseCalibration(fixtureBytes.subarray(1)), expected);

	const featureBody = new Uint8Array(37);
	featureBody[0] = 0x05;
	featureBody.set(fixtureBytes.subarray(1, 37), 1);
	const withCrc = appendCrc32(PS_FEATURE_CRC_SEED, featureBody);
	assert.equal(withCrc.length, 41);
	assert.deepEqual(parseCalibration(withCrc), expected);
	const badPayload = new Uint8Array(withCrc);
	badPayload[10] ^= 0x01;
	assert.throws(() => parseCalibration(badPayload), /CRC mismatch/);
	const badCrc = new Uint8Array(withCrc);
	badCrc[40] ^= 0x01;
	assert.throws(() => parseCalibration(badCrc), /CRC mismatch/);

	const payloadBody = featureBody.subarray(1);
	const withoutIdCrc = new Uint8Array(40);
	withoutIdCrc.set(payloadBody, 0);
	const crc = crc32Seeded(PS_FEATURE_CRC_SEED, Uint8Array.of(0x05), payloadBody);
	withoutIdCrc[36] = crc & 0xff;
	withoutIdCrc[37] = (crc >>> 8) & 0xff;
	withoutIdCrc[38] = (crc >>> 16) & 0xff;
	withoutIdCrc[39] = (crc >>> 24) & 0xff;
	assert.equal(withoutIdCrc.length, 40);
	assert.deepEqual(parseCalibration(withoutIdCrc), expected);
	const badWithoutId = new Uint8Array(withoutIdCrc);
	badWithoutId[5] ^= 0x01;
	assert.throws(() => parseCalibration(badWithoutId), /CRC mismatch/);
	const badWithoutIdCrc = new Uint8Array(withoutIdCrc);
	badWithoutIdCrc[39] ^= 0x01;
	assert.throws(() => parseCalibration(badWithoutIdCrc), /CRC mismatch/);

	// All-zero trailing bytes are accepted as unknown/unused USB tail.
	const zeroTail = new Uint8Array(41);
	zeroTail[0] = 0x05;
	zeroTail.set(payloadBody, 1);
	assert.deepEqual(parseCalibration(zeroTail), expected);
});

test("calibrateImu kernel/sdl/accel formulas and degenerate fallbacks", () => {
	const cal = {
		gyroPitchBias: 10,
		gyroPitchPlus: 110,
		gyroPitchMinus: -90,
		gyroYawBias: 0,
		gyroYawPlus: 0,
		gyroYawMinus: 0,
		gyroRollBias: 5,
		gyroRollPlus: 105,
		gyroRollMinus: 5,
		gyroSpeedPlus: 1000,
		gyroSpeedMinus: 1000,
		accXPlus: 8192,
		accXMinus: -8192,
		accYPlus: 8192,
		accYMinus: -8192,
		accZPlus: 8192,
		accZMinus: -8192,
	};
	const result = calibrateImu([20, 0, 10], [8192, -8192, 0], cal);
	// pitch: denom = |110-10| + |-90-10| = 200, speed2x = 2000 => 20*2000/200 = 200
	assert.equal(result.gyroKernelDps[0], 200);
	// yaw degenerate denom 0 => fallback raw * 2048/32767
	assert.equal(result.gyroKernelDps[1], 0);
	assert.equal(result.gyroSdlDps[1], null);
	// roll: denom = |105-5|+|5-5| = 100 => 10*2000/100 = 200
	assert.equal(result.gyroKernelDps[2], 200);
	// sdl pitch: (20-10)*2000/(110-(-90)) = 100
	assert.equal(result.gyroSdlDps[0], 100);
	// accel: range 16384, bias = 8192 - 8192 = 0 => 8192*2/16384 = 1
	assert.deepEqual(result.accelG, [1, -1, 0]);
	const zero = {
		gyroPitchBias: 0,
		gyroPitchPlus: 0,
		gyroPitchMinus: 0,
		gyroYawBias: 0,
		gyroYawPlus: 0,
		gyroYawMinus: 0,
		gyroRollBias: 0,
		gyroRollPlus: 0,
		gyroRollMinus: 0,
		gyroSpeedPlus: 0,
		gyroSpeedMinus: 0,
		accXPlus: 0,
		accXMinus: 0,
		accYPlus: 0,
		accYMinus: 0,
		accZPlus: 0,
		accZMinus: 0,
	};
	const fallback = calibrateImu([32767, -32767, 0], [32767, 0, -32767], zero);
	assert.ok(Math.abs(fallback.gyroKernelDps[0] - 2048) < 1e-9);
	assert.ok(Math.abs(fallback.gyroKernelDps[1] + 2048) < 1e-9);
	assert.ok(Math.abs(fallback.accelG[0] - 4) < 1e-9);
	assert.ok(Math.abs(fallback.accelG[2] + 4) < 1e-9);
	assert.equal(fallback.gyroSdlDps[0], null);
});

test("BT 0x31 full roundtrip, CRC validation and audio-variant flag", () => {
	const restWire = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];
	const extra = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
	const btWire = buildBtFullWireFromUsb(restWire, { btHeader: 0x30, extra9: extra });
	assert.equal(btWire.length, 78);
	assert.equal(btWire[0], 0x31);
	const calibration = loadCalibrationFile(fixture("calibration.hex"));
	const input = decodeInputWire(btWire, { calibration });
	assert.equal(input.decoder, "dualsense-bt-0x31");
	assert.equal(input.transport, "bt");
	assert.equal(input.seq, 247);
	assert.deepEqual(input.buttons, []);
	assert.equal(input.fields.bt_header, 0x30);
	assert.equal(input.fields["bt_header.seq_nibble"], 3);
	assert.equal(input.fields["bt_header.low_nibble"], 0);
	assert.equal(input.fields["bt_header.audio_variant_community"], false);
	assert.equal(input.fields.bt_extra_9, "010203040506070809");
	assert.equal(input.fields.crc32, checkCrc32(PS_INPUT_CRC_SEED, btWire).stored);
	assert.equal(input.fields["crc32.ok"], true);
	assert.equal(input.fields["accel_y.calibrated_g"], decodeInputWire(restWire, { calibration }).fields["accel_y.calibrated_g"]);

	const bad = new Uint8Array(btWire);
	bad[20] ^= 0x01;
	assert.throws(() => decodeInputWire(bad, { calibration }), /CRC mismatch/);
	assert.throws(() => parseWireInput(bad), /CRC mismatch/);

	const audioWire = buildBtFullWireFromUsb(restWire, { btHeader: 0x02, extra9: extra });
	const audio = decodeInputWire(audioWire, { calibration });
	assert.equal(audio.decoder, "dualsense-bt-0x31");
	assert.equal(audio.audio_variant, true);
	assert.equal(audio.fields["bt_header.audio_variant_community"], true);
	assert.equal(audio.fields.audio_frame.length, 144);
	assert.deepEqual(audio.buttons, []);
	assert.deepEqual(audio.controls, {});
});

test("BT simple 0x01 10-byte report decodes sticks/buttons/triggers", () => {
	const highBitsWire = Uint8Array.from([0x01, 0x80, 0x80, 0x80, 0x80, 0x08, 0x00, 0x54, 0x00, 0x00]);
	const highBits = decodeInputWire(highBitsWire);
	assert.deepEqual(highBits.buttons, []);
	assert.equal(highBits.controls.mute, undefined);
	assert.equal(highBits.controls["edge.fn1"], undefined);
	assert.equal(highBits.controls["edge.paddle.left"], undefined);
	assert.equal(highBits.fields["buttons2.high_bits_unknown"], 0x15);
	const wire = Uint8Array.from([0x01, 0x7d, 0x7e, 0x83, 0x82, 0x28, 0x00, 0x01, 0xff, 0x00]);
	const parsed = parseWireInput(wire);
	assert.equal(parsed.framing, "bt-simple");
	const input = decodeInputWire(wire);
	assert.equal(input.decoder, "dualsense-bt-simple-0x01");
	assert.equal(input.transport, "bt");
	assert.equal(input.seq, 0);
	assert.equal(input.timestamp_ticks, 0);
	assert.ok(input.buttons.includes("cross"));
	assert.ok(input.buttons.includes("ps"));
	assert.equal(input.triggers.l2, 1);
	assert.equal(input.triggers.r2, 0);
	assert.deepEqual(input.touch, []);
	assert.equal(input.touchpad_click, false);
	assert.equal(input.raw.sensor_timestamp, 0);
	assert.equal(input.status.battery_status, "unknown");
	assert.equal(input.fields["buttons2.high_bits_unknown"], 0);
	assert.equal(input.controls["face.bottom"], 1);
	assert.equal(input.controls["trigger.l2.value"], 1);
});

test("decoding without calibration omits calibrated fields and controls, physics uses raw fallback", () => {
	const restWire = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];
	const input = decodeInputWire(restWire);
	assert.equal(input.fields.calibration_applied, false);
	assert.equal(Object.hasOwn(input.fields, "gyro_x.calibrated_kernel_dps"), false);
	assert.equal(Object.hasOwn(input.fields, "accel_y.calibrated_g"), false);
	assert.equal(input.controls["imu.gyro.x.calibrated"], undefined);
	assert.equal(input.controls["imu.accel.y.calibrated"], undefined);
	const sample = sampleFromInput(input);
	assert.equal(sample.gyroDps.length, 3);
	assert.ok(sample.accelG.every((v) => Number.isFinite(v)));
	assert.ok(Math.abs(sample.accelG[1] - input.raw.accel[1] * (4 / 32767)) < 1e-12);
});

test("Edge product id exposes Fn/paddle bits", () => {
	const restWire = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];
	const payload = new Uint8Array(restWire.subarray(1));
	payload[9] = 0x10 | 0x40; // fn1 + left paddle
	const input = decodeInputReport(0x01, payload, { productId: 0x0df2 });
	for (const [reportId, length] of [[0x01, 10], [0x01, 62], [0x01, 64], [0x31, 76], [0x31, 78]]) {
		assert.throws(
			() => decodeInputReport(reportId, new Uint8Array(length)),
			/unsupported input report/,
			`reportId=0x${reportId.toString(16)} length=${length}`,
		);
	}
	const viaWire = decodeInputWire(Uint8Array.of(0x01, ...payload), { productId: 0x0df2 });
	assert.equal(viaWire.model, "dualsense-edge");
	assert.equal(viaWire.controls["edge.fn1"], 1);
	assert.equal(input.model, "dualsense-edge");
	assert.ok(input.buttons.includes("fn1"));
	assert.ok(input.buttons.includes("paddle-left"));
	assert.equal(input.fields["buttons2.edge_bits_reported_by_kernel"], true);
	assert.equal(input.controls["edge.fn1"], 1);
	assert.equal(input.controls["edge.paddle.left"], 1);
});

test("battery kernel states", () => {
	assert.deepEqual(dualSenseBatteryKernel(0x29), { percent: 100, status: "full" });
	assert.deepEqual(dualSenseBatteryKernel(0x05), { percent: 55, status: "discharging" });
	assert.deepEqual(dualSenseBatteryKernel(0x15), { percent: 55, status: "charging" });
	assert.deepEqual(dualSenseBatteryKernel(0xa0), { percent: 0, status: "not-charging" });
	assert.deepEqual(dualSenseBatteryKernel(0xb0), { percent: 0, status: "not-charging" });
	assert.deepEqual(dualSenseBatteryKernel(0x30), { percent: 0, status: "unknown" });
	assert.deepEqual(dualSenseBatteryKernel(0x0c), { percent: 100, status: "discharging" });
});

test("touch point bit packing and fixture touch-two", () => {
	const b = Uint8Array.from([0x03, 0x64, 0x80, 0x32]);
	const p = decodeTouchPoint(b);
	assert.deepEqual(p, { active: true, id: 3, x: 100, y: 0x328 });
	const inactive = decodeTouchPoint(Uint8Array.from([0x80 | 9, 0xb0, 0x04, 0x32]));
	assert.equal(inactive.active, false);
	assert.equal(inactive.id, 9);
	assert.equal(inactive.x, 1200);
	assert.equal(inactive.y, 800);

	const wires = parseFixtureText(fs.readFileSync(fixture("touch-two.hex"), "utf8"), "touch-two.hex");
	const input = decodeInputWire(wires[wires.length - 1]);
	assert.equal(input.touch.length, 2);
	assert.deepEqual(
		input.touch.map((t) => ({ slot: t.slot, active: t.active, id: t.id, x: t.x, y: t.y })),
		[
			{ slot: 0, active: true, id: 3, x: 100, y: 200 },
			{ slot: 1, active: true, id: 7, x: 1800, y: 1000 },
		],
	);
	assert.ok(Math.abs(input.touch[0].nx - 100 / 1920) < 1e-12);
	assert.ok(Math.abs(input.touch[1].ny - 1000 / 1080) < 1e-12);
	assert.equal(input.controls["touch.1.x"], 1800);
});

test("parseFixtureText rejects malformed fixtures", () => {
	assert.throws(() => parseFixtureText("", "empty.hex"), /no reports/);
	assert.throws(() => parseFixtureText("zz", "bad.hex"), /invalid hex/);
	assert.throws(() => parseFixtureText("00".repeat(64), "id.hex"), /report id 0x0 does not match/);
	assert.throws(() => parseFixtureText("01" + "00".repeat(61), "short.hex"), /expected 64/);
	assert.throws(() => parseFixtureText("31" + "00".repeat(63), "len.hex"), /report id 0x31 does not match/);
	const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".hex") && f !== "calibration.hex");
	assert.equal(files.length, 39);
});

test("decoded input JSON parity flags across USB, BT, simple and audio frames", () => {
	const restWire = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];
	const calibration = loadCalibrationFile(fixture("calibration.hex"));
	for (const [label, wire] of [
		["usb", restWire],
		["bt", buildBtFullWireFromUsb(restWire, { btHeader: 0x00 })],
	]) {
		const input = decodeInputWire(wire, { calibration });
		assert.equal(typeof input.fields.calibration_applied, "boolean", label);
		assert.equal(input.fields.calibration_applied, true, label);
		assert.equal(input.fields["buttons2.edge_bits_reported_by_kernel"], false, label);
		assert.equal(Object.hasOwn(input, "simple"), false, label);
		assert.equal(Object.hasOwn(input, "audio_variant"), false, label);
	}
	const uncalibratedBt = decodeInputWire(buildBtFullWireFromUsb(restWire, { btHeader: 0x00 }));
	assert.equal(typeof uncalibratedBt.fields.calibration_applied, "boolean");
	assert.equal(uncalibratedBt.fields.calibration_applied, false);

	const simpleWire = Uint8Array.from([0x01, 0x80, 0x80, 0x80, 0x80, 0x00, 0x00, 0x54, 0x00, 0x00]);
	const simple = decodeInputWire(simpleWire);
	assert.equal(simple.simple, true);
	assert.equal(simple.fields["buttons2.edge_bits_reported_by_kernel"], false);
	assert.equal(Object.hasOwn(simple.controls, "mute"), false);
	assert.equal(simple.controls["edge.fn1"], undefined);
	assert.equal(simple.buttons.includes("mute"), false);
	const edgeSimple = decodeInputWire(simpleWire, { productId: 0x0df2 });
	assert.equal(edgeSimple.simple, true);
	assert.equal(edgeSimple.fields["buttons2.edge_bits_reported_by_kernel"], true);
	assert.equal(Object.hasOwn(edgeSimple.controls, "mute"), false);

	const audioWire = buildBtFullWireFromUsb(restWire, { btHeader: 0x02 });
	const audio = decodeInputWire(audioWire, { calibration });
	assert.equal(audio.audio_variant, true);
	assert.equal(audio.fields["bt_header.audio_variant_community"], true);
});
