import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	buildLiveSchedule,
	createHidrawIo,
	DEFAULT_POST_MS,
	DEFAULT_PRE_MS,
	LiveCaptureError,
	resolveLiveDevice,
	runLiveCapture,
} from "../src/live.mjs";
import { measureCorrelate } from "../src/correlate.mjs";
import { ForceState } from "../src/force.mjs";
import { appendCrc32, buildBtFullWireFromUsb, fromHex, parseCalibration, PS_OUTPUT_CRC_SEED, toHex } from "../src/reports.mjs";
import { fixture, hasAft, hasFfmpeg, runCli, scratchDir, writePulseWav } from "./helpers.mjs";

function writeS16(bytes, offset, value) {
	const v = Math.max(-32768, Math.min(32767, Math.round(value)));
	bytes.writeInt16LE(v, offset);
}

function makeUsbInputReport({ sensorTicks = 0, gyro = [0, 0, 0], accel = [0, 0, 0], seq = 0 } = {}) {
	const bytes = Buffer.alloc(64);
	bytes[0] = 0x01; // USB 0x01 input framing, 63-byte common block follows
	bytes[1 + 6] = seq & 0xff; // common[6] seq_number
	bytes[1 + 7] = 0x08; // buttons0 hat released
	writeS16(bytes, 1 + 15, gyro[0]);
	writeS16(bytes, 1 + 17, gyro[1]);
	writeS16(bytes, 1 + 19, gyro[2]);
	writeS16(bytes, 1 + 21, accel[0]);
	writeS16(bytes, 1 + 23, accel[1]);
	writeS16(bytes, 1 + 25, accel[2]);
	bytes.writeUInt32LE(sensorTicks >>> 0, 1 + 27);
	return new Uint8Array(bytes);
}

function expectedFrame(common) {
	const usb = new Uint8Array(48);
	usb[0] = 0x02;
	usb.set(common, 1);
	return usb;
}

function expectedBtFrame(common, seq) {
	const body = new Uint8Array(74);
	body[0] = 0x31;
	body[1] = ((seq & 0x0f) << 4) | 0x00;
	body[2] = 0x10;
	body.set(common, 3);
	return appendCrc32(PS_OUTPUT_CRC_SEED, body);
}

function makeV2Common(left, right) {
	const common = new Uint8Array(47);
	common[0] = 0x02; // valid_flag0: haptics select/rumble
	common[2] = right; // motor_right (weak)
	common[3] = left; // motor_left (strong)
	common[38] = 0x04; // valid_flag2: compatible vibration v2
	return common;
}

/**
 * Fake hidraw device driven by injectable clock/wait/read/write callbacks.
 * Motion is coupled to the actual written output frames (motor_left/motor_right), not to the
 * requested schedule, so frame/timing bugs change the reported correlation.
 */
function makeFakeDevice(rumble, { preMs, postMs }) {
	let now = 0;
	let lastPollAt = null;
	let seq = 0;
	let motors = { left: 0, right: 0 };
	const writes = [];
	const scheduleMs = rumble.cycles * (rumble.on_ms + rumble.off_ms);
	const read = (relMs) => {
		if (lastPollAt === relMs) return null;
		lastPollAt = relMs;
		const scheduleT = relMs - preMs;
		const on = motors.left + motors.right > 0;
		const osc = on ? 2500 * Math.sin((2 * Math.PI * scheduleT) / 20) : 0;
		return makeUsbInputReport({
			sensorTicks: Math.round(now * 3000),
			gyro: [on ? 300 : 0, 0, 0],
			accel: [osc, 8192, 0],
			seq: seq++ & 0xff,
		});
	};
	let closed = false;
	const io = {
		read,
		write(frame) {
			const bytes = new Uint8Array(frame);
			writes.push(bytes);
			if (bytes.length >= 48 && bytes[0] === 0x02) {
				motors = { right: bytes[3], left: bytes[4] };
			}
		},
		close() {
			closed = true;
		},
	};
	return {
		read,
		write: io.write,
		io,
		writes,
		motors: () => ({ ...motors }),
		isClosed: () => closed,
		wait: (ms) => {
			now += ms;
		},
		clock: () => now,
		getNow: () => now,
		timelineMs: preMs + scheduleMs + postMs,
	};
}

function makeScaledCalibration() {
	const bytes = Buffer.alloc(41);
	bytes[0] = 0x05;
	writeS16(bytes, 7, 1000); // gyroPitchPlus
	writeS16(bytes, 9, -1000); // gyroPitchMinus
	writeS16(bytes, 19, 10000); // gyroSpeedPlus
	writeS16(bytes, 21, 10000); // gyroSpeedMinus
	return new Uint8Array(bytes);
}

test("live schedule builds exact v2 frames with motors, flags, BT CRC and stop frames", () => {
	const preMs = 100;
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const schedule = buildLiveSchedule(rumble, { preMs });
	assert.equal(schedule.length, 5);
	assert.deepEqual(
		schedule.map((e) => [e.at_ms, e.kind, e.command]),
		[
			[100, "on", "rumble 200 120 200 v2"],
			[300, "off", "rumble stop"],
			[500, "on", "rumble 200 120 200 v2"],
			[700, "off", "rumble stop"],
			[900, "stop", "rumble stop"],
		],
	);
	const onCommon = makeV2Common(200, 120);
	const stopCommon = makeV2Common(0, 0);
	const expectedCommons = [onCommon, stopCommon, onCommon, stopCommon, stopCommon];
	for (let i = 0; i < schedule.length; i++) {
		const event = schedule[i];
		const usb = expectedFrame(expectedCommons[i]);
		const bt = expectedBtFrame(expectedCommons[i], i);
		assert.deepEqual([...event.usb], [...usb], `usb frame ${i}`);
		assert.deepEqual([...event.bt], [...bt], `bt frame ${i}`);
		assert.equal(event.wire_hex, toHex(usb));
		assert.equal(event.wire_bt_hex, toHex(bt));
		assert.deepEqual(event.valid_flags, { flag0: 0x02, flag1: 0, flag2: 0x04 });
	}
	// Independent ForceState parity for the same commands.
	const force = new ForceState();
	for (let i = 0; i < schedule.length; i++) {
		const result = force.applyCommand(schedule[i].command);
		assert.equal(schedule[i].wire_hex, result.wire_hex);
		assert.equal(schedule[i].wire_bt_hex, result.wire_bt_hex);
	}
	// off_ms=0 omits off-window frames but still writes a final stop frame.
	const noOff = buildLiveSchedule({ left: 1, right: 2, cycles: 2, on_ms: 50, off_ms: 0 }, { preMs: 10 });
	assert.deepEqual(
		noOff.map((e) => [e.at_ms, e.kind]),
		[
			[10, "on"],
			[60, "on"],
			[110, "stop"],
		],
	);
});

test("runLiveCapture drives exact schedule frames, timing and 4 ms polled samples", () => {
	const preMs = 100;
	const postMs = 100;
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs, postMs });
	const writes = [];
	const capture = runLiveCapture({
		rumble,
		preMs,
		postMs,
		calibration: null,
		read: fake.read,
		write: (frame, event) => {
			fake.write(frame, event);
			writes.push({ frame: new Uint8Array(frame), event, at: fake.clock() });
		},
		wait: fake.wait,
		clock: fake.clock,
	});
	assert.equal(capture.timeline_ms, 1000);
	assert.equal(capture.pre_ms, 100);
	assert.equal(capture.post_ms, 100);
	assert.equal(capture.schedule_ms, 800);
	assert.equal(capture.poll_ms, 4);
	assert.equal(capture.reports, 251); // one report every 4 ms over 0..1000 ms
	assert.equal(capture.samples.length, 251);
	assert.equal(capture.simple_reports, 0);
	assert.equal(capture.decode_errors.length, 0);
	assert.equal(capture.started_at_ms, 0);
	assert.equal(capture.ended_at_ms, 1000);
	// schedule-relative sample timestamps: pre_ms samples are negative, last sample at schedule end
	assert.equal(capture.samples[0].t_ms, -100);
	assert.equal(capture.samples.at(-1).t_ms, 900);
	assert.equal(capture.samples[1].t_ms, -96);
	assert.equal(capture.writes.length, 5);
	assert.deepEqual(
		writes.map((w) => [w.event.at_ms, w.event.kind]),
		[
			[100, "on"],
			[300, "off"],
			[500, "on"],
			[700, "off"],
			[900, "stop"],
		],
	);
	assert.deepEqual(writes.map((w) => w.at), [100, 300, 500, 700, 900]);
	// frames actually drove the fake motors: last stop frame zeroed both motors.
	assert.deepEqual(fake.motors(), { left: 0, right: 0 });
	const onCommon = makeV2Common(200, 120);
	const stopCommon = makeV2Common(0, 0);
	const expectedCommons = [onCommon, stopCommon, onCommon, stopCommon, stopCommon];
	for (let i = 0; i < writes.length; i++) {
		assert.deepEqual([...writes[i].frame], [...expectedFrame(expectedCommons[i])], `written usb ${i}`);
		assert.deepEqual([...writes[i].event.bt], [...expectedBtFrame(expectedCommons[i], i)], `written bt ${i}`);
		assert.equal(writes[i].event.wire_bt_hex, toHex(expectedBtFrame(expectedCommons[i], i)));
	}
});

test("runLiveCapture synthetic motion correlates with the rumble schedule", () => {
	const preMs = 100;
	const postMs = 100;
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs, postMs });
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 2,
		on_ms: 200,
		off_ms: 200,
		pre_ms: preMs,
		post_ms: postMs,
		device: "auto",
		liveDeps: {
			discoverDevices: () => [{ path: "/dev/hidraw-fake", transport: "usb", model: "dualsense", productId: 0x0ce6 }],
			verifyDevice: () => ({ vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" }),
			readFeature: () => {
				throw new Error("feature 0x05 ioctl failed");
			},
			openIo: () => fake.io,
			wait: fake.wait,
			clock: fake.clock,
			pollMs: 4,
		},
	});
	assert.equal(report.schema, "rosebutton.correlation.v1");
	assert.equal(report.source, "live");
	assert.equal(report.motion.samples, 251);
	assert.ok(fake.isClosed());
	const gyro = report.motion.components.gyro_magnitude_dps;
	const variance = report.motion.components.accel_variance_g2;
	assert.ok(gyro.r > 0.8, `gyro_magnitude_dps r=${gyro.r}`);
	assert.ok(variance.r > 0.8, `accel_variance_g2 r=${variance.r}`);
	assert.equal(gyro.lag_ms % 5, 0);
	assert.ok(Math.abs(gyro.lag_ms) <= 100);
	assert.ok(gyro.pulse_mean > gyro.baseline_mean);
	assert.ok(variance.pulse_mean > variance.baseline_mean);
	assert.ok(report.notes.some((n) => n.includes("live capture from /dev/hidraw-fake")));
	assert.ok(report.notes.some((n) => n.includes("feature 0x05 read failed") && n.includes("fallback to default fixture calibration")));
	assert.ok(report.notes.some((n) => n.includes("251 reports, 251 IMU samples over 1000 ms")));
	assert.ok(report.notes.some((n) => n.includes("time-weighted average of normalized motor level")));
});

test("measureCorrelate live path feature calibration and explicit device resolution", () => {
	const dir = scratchDir("live-device-");
	const fakeNode = path.join(dir, "hidraw99");
	fs.writeFileSync(fakeNode, "");
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs: 100, postMs: 100 });
	const calibrationBytes = makeScaledCalibration();
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 2,
		on_ms: 200,
		off_ms: 200,
		pre_ms: 100,
		post_ms: 100,
		device: fakeNode,
		liveDeps: {
			discoverDevices: () => {
				throw new Error("explicit path must not auto-discover");
			},
			verifyDevice: (devicePath) => {
				assert.equal(devicePath, fakeNode);
				return { vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" };
			},
			readFeature: () => calibrationBytes,
			openIo: () => fake.io,
			wait: fake.wait,
			clock: fake.clock,
		},
	});
	assert.equal(report.source, "live");
	assert.equal(report.motion.samples, 251);
	assert.ok(fake.isClosed());
	assert.ok(report.notes.some((n) => n.includes("calibration from device feature 0x05")));
	assert.ok(report.motion.components.gyro_magnitude_dps.r > 0.8);
	// Scaled calibration must be applied: raw gyro 300 -> 300*20000/2000 = 3000 dps when ON.
	assert.ok(report.motion.components.gyro_magnitude_dps.pulse_mean > 1000);
});

test("measureCorrelate feature 0x05 failure falls back to supplied --calibration", () => {
	const dir = scratchDir("live-fallback-");
	const fakeNode = path.join(dir, "hidraw98");
	fs.writeFileSync(fakeNode, "");
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs: 100, postMs: 100 });
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 2,
		on_ms: 200,
		off_ms: 200,
		pre_ms: 100,
		post_ms: 100,
		device: fakeNode,
		calibration: parseCalibration(makeScaledCalibration()),
		liveDeps: {
			verifyDevice: () => ({ vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" }),
			readFeature: () => {
				throw new Error("feature read failed");
			},
			openIo: () => fake.io,
			wait: fake.wait,
			clock: fake.clock,
		},
	});
	assert.equal(report.source, "live");
	assert.ok(report.notes.some((n) => n.includes("feature 0x05 read failed") && n.includes("fallback to --calibration")));
	assert.ok(report.motion.components.gyro_magnitude_dps.pulse_mean > 1000);
});

test("live device discovery, refusal and errors", () => {
	// auto discovery with no device is a non-error null
	assert.equal(resolveLiveDevice("auto", { discoverDevices: () => [] }), null);
	// explicit missing path -> typed E_DEVICE_NOT_FOUND
	const dir = scratchDir("live-missing-");
	const missingPath = path.join(dir, "hidraw-does-not-exist");
	assert.throws(
		() => resolveLiveDevice(missingPath),
		(err) => err instanceof LiveCaptureError && err.code === "E_DEVICE_NOT_FOUND",
	);
	// non-Sony device path is refused before any open
	assert.throws(
		() => resolveLiveDevice("/dev/null"),
		(err) => err instanceof LiveCaptureError && err.code === "E_DEVICE_NOT_SONY" && /non-Sony/.test(err.message),
	);
	assert.throws(
		() => createHidrawIo("/dev/null"),
		(err) => err instanceof LiveCaptureError && err.code === "E_DEVICE_NOT_SONY",
	);
	// auto discovery verify failure is refused as non-Sony
	assert.throws(
		() =>
			resolveLiveDevice("auto", {
				discoverDevices: () => [{ path: "/dev/null", transport: "usb" }],
				verifyDevice: () => {
					throw new Error("refusing to access non-Sony device: /dev/null");
				},
			}),
		(err) => err instanceof LiveCaptureError && err.code === "E_DEVICE_NOT_SONY",
	);
});

test("runLiveCapture attempts a zero-motor stop frame when the loop aborts mid-ON", () => {
	const rumble = { left: 200, right: 120, cycles: 1, on_ms: 100, off_ms: 100 };
	let now = 0;
	const writes = [];
	const read = () => {
		if (now >= 150) throw new Error("read boom");
		return null;
	};
	const write = (frame, event) => writes.push({ frame: new Uint8Array(frame), event });
	assert.throws(
		() =>
			runLiveCapture({
				rumble,
				preMs: 100,
				postMs: 50,
				read,
				write,
				wait: (ms) => {
					now += ms;
				},
				clock: () => now,
			}),
		(err) => err instanceof LiveCaptureError && err.code === "E_DEVICE_IO" && /read boom/.test(err.message),
	);
	assert.deepEqual(writes.map((w) => w.event.kind), ["on", "stop"]);
	assert.equal(writes[0].frame[3], 120);
	assert.equal(writes[0].frame[4], 200);
	// final safety frame zeroes both motors and keeps v2 valid flags (flag0 0x02, flag2 0x04)
	assert.equal(writes[1].frame[3], 0);
	assert.equal(writes[1].frame[4], 0);
	assert.equal(writes[1].frame[1], 0x02);
	assert.equal(writes[1].frame[39], 0x04);
});

test("runLiveCapture clamps poll timestamps to the capture timeline on wait overshoot", () => {
	const rumble = { left: 100, right: 50, cycles: 1, on_ms: 50, off_ms: 50 };
	let now = 0;
	const seen = [];
	const capture = runLiveCapture({
		rumble,
		preMs: 0,
		postMs: 10,
		read: (relMs) => {
			seen.push(relMs);
			return null;
		},
		write: () => {},
		wait: (ms) => {
			now += ms + 20;
		},
		clock: () => now,
	});
	assert.equal(capture.timeline_ms, 110);
	assert.ok(seen.length >= 2);
	assert.ok(seen.every((t) => t <= 110), JSON.stringify(seen));
	assert.equal(capturedLast(seen), 110);
});

function capturedLast(values) {
	return values[values.length - 1];
}

test("runLiveCapture skips Bluetooth simple and audio-variant reports", () => {
	const rumble = { left: 100, right: 50, cycles: 1, on_ms: 8, off_ms: 8 };
	const usbWire = makeUsbInputReport({ sensorTicks: 3000, gyro: [120, 0, 0], accel: [0, 8192, 0] });
	const simpleWire = Uint8Array.from([0x01, 0x80, 0x80, 0x80, 0x80, 0x08, 0x00, 0x00, 0x00, 0x00]);
	const audioWire = buildBtFullWireFromUsb(usbWire, { btHeader: 0x02 });
	const queue = [usbWire, simpleWire, audioWire];
	let now = 0;
	const capture = runLiveCapture({
		rumble,
		preMs: 0,
		postMs: 0,
		pollMs: 4,
		calibration: null,
		read: () => (queue.length > 0 ? queue.shift() : null),
		write: () => {},
		wait: (ms) => {
			now += ms;
		},
		clock: () => now,
	});
	assert.equal(capture.timeline_ms, 16);
	assert.equal(capture.reports, 3);
	assert.equal(capture.samples.length, 1);
	assert.equal(capture.simple_reports, 1);
	assert.equal(capture.audio_variant_reports, 1);
	assert.equal(capture.decode_errors.length, 0);
	assert.equal(capture.samples[0].sensorTicks, 3000);
});

test("measureCorrelate live capture notes skipped simple and audio-variant reports", () => {
	const rumble = { left: 100, right: 50, cycles: 1, on_ms: 8, off_ms: 8 };
	const usbWire = makeUsbInputReport({ sensorTicks: 3000, gyro: [120, 0, 0], accel: [0, 8192, 0] });
	const simpleWire = Uint8Array.from([0x01, 0x80, 0x80, 0x80, 0x80, 0x08, 0x00, 0x00, 0x00, 0x00]);
	const audioWire = buildBtFullWireFromUsb(usbWire, { btHeader: 0x02 });
	const queue = [usbWire, simpleWire, audioWire];
	let now = 0;
	const report = measureCorrelate({
		left: 100,
		right: 50,
		cycles: 1,
		on_ms: 8,
		off_ms: 8,
		pre_ms: 0,
		post_ms: 0,
		device: "auto",
		liveDeps: {
			discoverDevices: () => [{ path: "/dev/hidraw-fake", transport: "usb", model: "dualsense", productId: 0x0ce6 }],
			verifyDevice: () => ({ vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" }),
			readFeature: () => makeScaledCalibration(),
			read: () => (queue.length > 0 ? queue.shift() : null),
			write: () => {},
			wait: (ms) => {
				now += ms;
			},
			clock: () => now,
			pollMs: 4,
		},
	});
	assert.equal(report.source, "live");
	assert.equal(report.motion.samples, 1);
	assert.ok(report.notes.some((n) => n.includes("3 reports, 1 IMU samples")));
	assert.ok(report.notes.some((n) => n.includes("1 Bluetooth simple report(s) skipped (no IMU)")));
	assert.ok(report.notes.some((n) => n.includes("1 Bluetooth audio-variant report(s) skipped (no IMU)")));
});

test("measureCorrelate feature 0x05 CRC failure falls back and notes the error", () => {
	const dir = scratchDir("live-bad-feature-");
	const fakeNode = path.join(dir, "hidraw97");
	fs.writeFileSync(fakeNode, "");
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs: 100, postMs: 100 });
	const badFeature = makeScaledCalibration();
	badFeature[40] = 0x01;
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 2,
		on_ms: 200,
		off_ms: 200,
		pre_ms: 100,
		post_ms: 100,
		device: fakeNode,
		calibration: parseCalibration(makeScaledCalibration()),
		liveDeps: {
			verifyDevice: () => ({ vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" }),
			readFeature: () => badFeature,
			openIo: () => fake.io,
			wait: fake.wait,
			clock: fake.clock,
		},
	});
	assert.ok(fake.isClosed());
	assert.ok(
		report.notes.some(
			(n) => n.includes("feature 0x05 read failed") && n.includes("CRC mismatch") && n.includes("fallback to --calibration"),
		),
	);
	assert.ok(report.motion.components.gyro_magnitude_dps.pulse_mean > 1000);
});

test("measureCorrelate live capture with --audio through real aft CLI", { skip: !hasAft() || !hasFfmpeg() }, () => {
	const dir = scratchDir("live-audio-");
	const wav = path.join(dir, "pulse.wav");
	writePulseWav(wav, { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 });
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const fake = makeFakeDevice(rumble, { preMs: 100, postMs: 100 });
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 2,
		on_ms: 200,
		off_ms: 200,
		pre_ms: 100,
		post_ms: 100,
		device: "auto",
		audio: wav,
		tmpRoot: dir,
		liveDeps: {
			discoverDevices: () => [{ path: "/dev/hidraw-fake", transport: "usb", model: "dualsense" }],
			verifyDevice: () => ({ vendorId: 0x054c, productId: 0x0ce6, transport: "usb", model: "dualsense" }),
			readFeature: () => makeScaledCalibration(),
			openIo: () => fake.io,
			wait: fake.wait,
			clock: fake.clock,
		},
	});
	assert.equal(report.source, "live");
	assert.equal(report.audio.via, "aft");
	assert.equal(report.audio.media, wav);
	assert.equal(report.motion.samples, 251);
	assert.ok(report.motion.components.gyro_magnitude_dps.r > 0.8);
	assert.ok(report.audio.components.left_rms.r > 0.8);
	assert.ok(report.derived_axes.left_rms.vs_rumble);
	assert.ok(report.notes.some((n) => n.includes("live capture from /dev/hidraw-fake")));
	assert.ok(report.notes.some((n) => n.includes("audio extracted via aft")));
});

test("measureCorrelate with no device keeps empty report with accurate notes", () => {
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 1,
		on_ms: 100,
		off_ms: 100,
		pre_ms: 0,
		post_ms: 0,
		device: "auto",
		liveDeps: { discoverDevices: () => [] },
	});
	assert.equal(report.schema, "rosebutton.correlation.v1");
	assert.equal(report.source, "live");
	assert.equal(report.motion.samples, 0);
	assert.equal(report.audio.via, "none");
	assert.ok(report.notes.some((n) => n.includes("no Sony DualSense hidraw device")));
	assert.ok(report.notes.some((n) => n.includes("live capture not performed")));
	assert.ok(report.notes.some((n) => n.includes("no live input reports captured")));
	assert.equal(DEFAULT_PRE_MS, 1000);
	assert.equal(DEFAULT_POST_MS, 1000);
});

test("CLI measure correlate --device typed errors and no-device path", () => {
	const dir = scratchDir("live-cli-");
	const missingPath = path.join(dir, "absent-hidraw");
	const missing = runCli([
		"measure",
		"correlate",
		"--left", "200", "--right", "120", "--cycles", "1", "--on-ms", "100", "--off-ms", "100",
		"--device", missingPath, "--json",
	]);
	assert.equal(missing.status, 1);
	const missingBody = JSON.parse(missing.stdout);
	assert.equal(missingBody.ok, false);
	assert.equal(missingBody.code, "E_DEVICE_NOT_FOUND");

	const nonSony = runCli([
		"measure",
		"correlate",
		"--left", "200", "--right", "120", "--cycles", "1", "--on-ms", "100", "--off-ms", "100",
		"--device", "/dev/null", "--json",
	]);
	assert.equal(nonSony.status, 1);
	const nonSonyBody = JSON.parse(nonSony.stdout);
	assert.equal(nonSonyBody.ok, false);
	assert.equal(nonSonyBody.code, "E_DEVICE_NOT_SONY");
	assert.match(nonSonyBody.message, /non-Sony/);

	const offline = runCli([
		"measure",
		"correlate",
		"--left", "200", "--right", "120", "--cycles", "1", "--on-ms", "100", "--off-ms", "100",
		"--device", "off", "--pre-ms", "10", "--post-ms", "20", "--json",
	]);
	assert.equal(offline.status, 0, offline.stderr);
	const offlineBody = JSON.parse(offline.stdout);
	assert.equal(offlineBody.schema, "rosebutton.correlation.v1");
	assert.equal(offlineBody.source, "live");
	assert.equal(offlineBody.motion.samples, 0);
	assert.ok(offlineBody.notes.some((n) => n.includes("live capture disabled")));

	const offlineHuman = runCli([
		"measure",
		"correlate",
		"--left", "200", "--right", "120", "--cycles", "1", "--on-ms", "100", "--off-ms", "100",
		"--device", "off", "--pre-ms", "10", "--post-ms", "20",
	]);
	assert.equal(offlineHuman.status, 0, offlineHuman.stderr);
	assert.match(offlineHuman.stdout, /correlation rosebutton\.correlation\.v1 source=live/);
	assert.match(offlineHuman.stdout, /note: live capture disabled/);
});
