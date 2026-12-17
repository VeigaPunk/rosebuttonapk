// Live DualSense rumble↔native-measurement capture loop.
// Sends the schedule as USB output frames over a Sony hidraw node while polling input reports
// at a 4 ms cadence. Device I/O, wait and clock are injectable so tests run without hardware.
import * as fs from "node:fs";
import { decodeInputWire, fromHex, PID_DUALSENSE } from "./reports.mjs";
import { sampleFromInput } from "./physics.mjs";
import { ForceState } from "./force.mjs";
import { discoverSonyDevices, verifySonyDevicePath } from "./hid.mjs";

export const LIVE_POLL_MS = 4;
export const DEFAULT_PRE_MS = 1000;
export const DEFAULT_POST_MS = 1000;

const O_NONBLOCK = 0o4000;
const MAX_READS_PER_POLL = 64;
const MAX_LOOP_ITERATIONS = 5_000_000;
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));

export class LiveCaptureError extends Error {
	constructor(code, message, extra = {}) {
		super(message);
		this.name = "LiveCaptureError";
		this.code = code;
		Object.assign(this, extra);
	}
}

/** Synchronous millisecond sleep used by the default live capture loop. */
export function defaultWait(ms) {
	if (ms > 0) Atomics.wait(SLEEP_VIEW, 0, 0, ms);
}

export function defaultClock() {
	return performance.now();
}

/**
 * Build the rumble schedule events relative to capture start (pre_ms lead-in).
 * Each cycle sends a v2 left/right frame at its ON window start, a zero-motors stop frame at
 * each OFF window start, and a final zero-motors stop frame at schedule end.
 */
export function buildLiveSchedule(rumble, { preMs = 0 } = {}) {
	const period = rumble.on_ms + rumble.off_ms;
	const events = [];
	for (let cycle = 0; cycle < rumble.cycles; cycle++) {
		const onAt = preMs + cycle * period;
		events.push({
			at_ms: onAt,
			kind: "on",
			cycle,
			command: `rumble ${rumble.left} ${rumble.right} ${rumble.on_ms} v2`,
		});
		if (rumble.off_ms > 0) {
			events.push({ at_ms: onAt + rumble.on_ms, kind: "off", cycle, command: "rumble stop" });
		}
	}
	events.push({
		at_ms: preMs + rumble.cycles * period,
		kind: "stop",
		cycle: rumble.cycles,
		command: "rumble stop",
	});

	// Build exact frames with ForceState so valid flags, BT sequence nibbles and CRCs match
	// the strict bridge command grammar output byte-for-byte.
	const force = new ForceState();
	const out = [];
	for (const event of events) {
		const result = force.applyCommand(event.command);
		if (!result.ok) {
			throw new LiveCaptureError(
				"E_SCHEDULE",
				`live schedule command rejected (${result.code}): ${result.message}`,
			);
		}
		out.push({
			...event,
			usb: fromHex(result.wire_hex, "usb frame"),
			bt: fromHex(result.wire_bt_hex, "bt frame"),
			wire_hex: result.wire_hex,
			wire_bt_hex: result.wire_bt_hex,
			valid_flags: result.valid_flags,
		});
	}
	return out;
}

/**
 * Resolve the live device path. "auto" discovers Sony 054c:0ce6/0df2 hidraw nodes and returns
 * null when none is attached; an explicit PATH must exist and pass the Sony identity guard.
 */
export function resolveLiveDevice(deviceOption = "auto", { discoverDevices = discoverSonyDevices, verifyDevice = verifySonyDevicePath } = {}) {
	if (deviceOption === "auto") {
		const devices = discoverDevices();
		if (!devices || devices.length === 0) return null;
		const chosen = devices[0];
		const path = typeof chosen === "string" ? chosen : chosen.path;
		return verifyLiveDevice(path, typeof chosen === "object" ? chosen : null, verifyDevice);
	}
	if (typeof deviceOption !== "string" || deviceOption.trim() === "") {
		throw new LiveCaptureError("E_ARGUMENT", "device must be auto or a hidraw path");
	}
	if (!fs.existsSync(deviceOption)) {
		throw new LiveCaptureError("E_DEVICE_NOT_FOUND", `DualSense device not found: ${deviceOption}`);
	}
	return verifyLiveDevice(deviceOption, null, verifyDevice);
}

function verifyLiveDevice(devicePath, discovered, verifyDevice) {
	let identity;
	try {
		identity = verifyDevice(devicePath);
	} catch (error) {
		if (error instanceof LiveCaptureError) throw error;
		const message = error?.message ?? String(error);
		const code = /non-Sony/i.test(message) ? "E_DEVICE_NOT_SONY" : "E_DEVICE_IO";
		throw new LiveCaptureError(code, message);
	}
	if (!identity) {
		throw new LiveCaptureError("E_DEVICE_NOT_SONY", `refusing to access non-Sony device: ${devicePath}`);
	}
	return { ...(discovered ?? {}), ...identity, path: devicePath };
}

/**
 * Real hidraw I/O for a Sony DualSense node: plain Node fs read/write on one O_RDWR|O_NONBLOCK fd.
 * Input reads return null on EAGAIN; writes accept USB output frames (48..63 B, report id 0x02).
 */
export function createHidrawIo(devicePath, { sysfsDir } = {}) {
	let identity;
	try {
		identity = verifySonyDevicePath(devicePath, sysfsDir ? { sysfsDir } : {});
	} catch (error) {
		const message = error?.message ?? String(error);
		throw new LiveCaptureError(/non-Sony/i.test(message) ? "E_DEVICE_NOT_SONY" : "E_DEVICE_IO", message);
	}
	let fd;
	try {
		fd = fs.openSync(devicePath, fs.constants.O_RDWR | O_NONBLOCK);
	} catch (error) {
		throw new LiveCaptureError("E_DEVICE_IO", `cannot open ${devicePath}: ${error.message}`);
	}
	const buf = Buffer.alloc(128);
	let closed = false;
	return {
		identity,
		path: devicePath,
		read() {
			if (closed) return null;
			try {
				const n = fs.readSync(fd, buf, 0, buf.length, null);
				if (n <= 0) return null;
				return new Uint8Array(Buffer.from(buf.subarray(0, n)));
			} catch (error) {
				if (error.code === "EAGAIN" || error.code === "EWOULDBLOCK") return null;
				throw new LiveCaptureError("E_DEVICE_IO", `hidraw read failed on ${devicePath}: ${error.message}`);
			}
		},
		write(frame) {
			if (closed) throw new LiveCaptureError("E_DEVICE_IO", "hidraw device is closed");
			const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
			if (bytes.length < 48 || bytes.length > 63) {
				throw new LiveCaptureError("E_DEVICE_IO", `output frame must be 48..63 bytes, got ${bytes.length}`);
			}
			if (bytes[0] !== 0x02) {
				throw new LiveCaptureError("E_DEVICE_IO", `output frame report id must be 0x02, got 0x${bytes[0].toString(16)}`);
			}
			try {
				let written = 0;
				while (written < bytes.length) {
					const n = fs.writeSync(fd, bytes, written, bytes.length - written);
					if (!(n > 0)) {
						throw new LiveCaptureError("E_DEVICE_IO", `hidraw write made no progress on ${devicePath}`);
					}
					written += n;
				}
			} catch (error) {
				if (error instanceof LiveCaptureError) throw error;
				throw new LiveCaptureError("E_DEVICE_IO", `hidraw write failed on ${devicePath}: ${error.message}`);
			}
		},
		close() {
			if (closed) return;
			closed = true;
			try {
				fs.closeSync(fd);
			} catch {
				// ignore close errors during teardown
			}
		},
	};
}

/**
 * Run the live capture timeline: pre_ms + cycles*(on_ms+off_ms) + post_ms.
 * `read`, `write`, `wait` and `clock` are injectable callbacks; defaults are synchronous
 * hidraw read/write, Atomics.wait sleep, and performance.now.
 * Samples carry host-poll timestamps t_ms relative to the schedule start (pre_ms shifted to 0).
 */
export function runLiveCapture({
	rumble,
	preMs = DEFAULT_PRE_MS,
	postMs = DEFAULT_POST_MS,
	calibration = null,
	productId = PID_DUALSENSE,
	read,
	write,
	wait = defaultWait,
	clock = defaultClock,
	pollMs = LIVE_POLL_MS,
}) {
	if (!rumble || typeof rumble !== "object") {
		throw new LiveCaptureError("E_ARGUMENT", "live capture requires a rumble schedule");
	}
	if (typeof read !== "function") throw new LiveCaptureError("E_ARGUMENT", "live capture requires a read callback");
	if (typeof write !== "function") throw new LiveCaptureError("E_ARGUMENT", "live capture requires a write callback");
	if (typeof wait !== "function") throw new LiveCaptureError("E_ARGUMENT", "live capture requires a wait callback");
	if (typeof clock !== "function") throw new LiveCaptureError("E_ARGUMENT", "live capture requires a clock callback");
	if (!Number.isFinite(preMs) || preMs < 0) throw new LiveCaptureError("E_ARGUMENT", `pre_ms must be non-negative, got ${preMs}`);
	if (!Number.isFinite(postMs) || postMs < 0) throw new LiveCaptureError("E_ARGUMENT", `post_ms must be non-negative, got ${postMs}`);
	if (!Number.isFinite(pollMs) || pollMs <= 0) throw new LiveCaptureError("E_ARGUMENT", `poll_ms must be positive, got ${pollMs}`);

	const scheduleMs = rumble.cycles * (rumble.on_ms + rumble.off_ms);
	const timelineMs = preMs + scheduleMs + postMs;
	const events = buildLiveSchedule(rumble, { preMs });
	const writes = [];
	const samples = [];
	const decodeErrors = [];
	let reports = 0;
	let simpleReports = 0;
	let audioVariantReports = 0;
	let eventIdx = 0;
	let nextPoll = 0;
	let iterations = 0;
	let onActive = false;
	const start = clock();
	let now = 0;

	const poll = (relMs) => {
		for (let drained = 0; drained < MAX_READS_PER_POLL; drained++) {
			let wire;
			try {
				wire = read(relMs);
			} catch (error) {
				if (error instanceof LiveCaptureError) throw error;
				throw new LiveCaptureError("E_DEVICE_IO", `hidraw read failed: ${error?.message ?? String(error)}`);
			}
			if (!wire) break;
			reports++;
			let input;
			try {
				input = decodeInputWire(wire, { calibration, productId });
			} catch (error) {
				decodeErrors.push({ at_ms: relMs, message: error?.message ?? String(error) });
				continue;
			}
			const sample = sampleFromInput(input);
			if (!sample) {
				if (input.audio_variant) audioVariantReports++;
				else simpleReports++;
				continue;
			}
			samples.push({ ...sample, t_ms: relMs - preMs, host_ms: relMs });
		}
	};

	const fireEvents = (relMs) => {
		while (eventIdx < events.length && events[eventIdx].at_ms <= relMs + 1e-9) {
			const event = events[eventIdx++];
			if (event.kind === "on") onActive = true;
			try {
				write(event.usb, event);
			} catch (error) {
				if (error instanceof LiveCaptureError) throw error;
				throw new LiveCaptureError("E_DEVICE_IO", `hidraw write failed: ${error?.message ?? String(error)}`);
			}
			writes.push(event);
			if (event.kind !== "on") onActive = false;
		}
	};

	const stopEvent = events[events.length - 1];
	try {
		for (;;) {
			if (++iterations > MAX_LOOP_ITERATIONS) {
				throw new LiveCaptureError("E_DEVICE_CAPTURE", "live capture loop exceeded iteration limit");
			}
			fireEvents(now);
			let polledThisTick = false;
			if (now >= nextPoll - 1e-9) {
				poll(now);
				polledThisTick = true;
				nextPoll += pollMs;
				if (nextPoll <= now + 1e-9) nextPoll = now + pollMs;
			}
			if (now >= timelineMs - 1e-9) {
				if (eventIdx < events.length) fireEvents(now);
				if (!polledThisTick) poll(now);
				break;
			}
			const nextEventAt = eventIdx < events.length ? events[eventIdx].at_ms : Infinity;
			const wakeAt = Math.min(nextEventAt, nextPoll, timelineMs);
			const delay = Math.max(0, wakeAt - now);
			wait(delay);
			const elapsed = clock() - start;
			if (!(elapsed > now) && delay > 0) {
				throw new LiveCaptureError("E_DEVICE_CAPTURE", `live capture clock did not advance after wait(${delay})`);
			}
			now = Math.min(elapsed, timelineMs);
		}
	} catch (error) {
		// Safety: if motors were driven when the loop aborts, attempt a best-effort zero-motor stop
		// frame before closing the device.
		if (onActive) {
			try {
				write(stopEvent.usb, stopEvent);
				writes.push(stopEvent);
				onActive = false;
			} catch {
				// preserve the original error
			}
		}
		throw error;
	}

	return {
		timeline_ms: timelineMs,
		pre_ms: preMs,
		post_ms: postMs,
		schedule_ms: scheduleMs,
		poll_ms: pollMs,
		samples,
		reports,
		simple_reports: simpleReports,
		audio_variant_reports: audioVariantReports,
		decode_errors: decodeErrors,
		writes,
		events,
		started_at_ms: start,
		ended_at_ms: clock(),
		calibration_used: calibration !== null,
	};
}
