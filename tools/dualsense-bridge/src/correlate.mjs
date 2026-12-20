// Correlation measurement: rumble schedule, motion/audio envelopes, Pearson r + lag scan,
// deterministic synthetic simulation, and rosebutton.correlation.v1 report.
// Normative source: CONTRACT.md §2 "Correlation report (rosebutton.correlation.v1)".
import {
	decodeInputWire,
	loadCalibrationFile,
	parseCalibration,
	DEFAULT_CALIBRATION_PATH,
	readFixtureWires,
} from "./reports.mjs";
import { sampleFromInput, windowStats, pitchRollDeg } from "./physics.mjs";
import { extractAndDecodeAudio } from "./aft.mjs";
import { discoverSonyDevices, readFeature05, verifySonyDevicePath } from "./hid.mjs";
import {
	DEFAULT_POST_MS,
	DEFAULT_PRE_MS,
	LiveCaptureError,
	createHidrawIo,
	resolveLiveDevice,
	runLiveCapture,
} from "./live.mjs";
import * as fs from "node:fs";

export const CORRELATION_SCHEMA = "rosebutton.correlation.v1";
export const DEFAULT_HOP_MS = 20;
export const DEFAULT_WINDOW_MS = 50;
export const LAG_MIN_MS = -100;
export const LAG_MAX_MS = 100;
export const LAG_STEP_MS = 5;

export const MOTION_AXES = Object.freeze([
	"accel_magnitude_g",
	"accel_variance_g2",
	"gyro_magnitude_dps",
	"pitch_deg",
	"roll_deg",
]);

export const AUDIO_AXES = Object.freeze(["left_rms", "right_rms", "mid_rms", "side_rms"]);
export const DRIVE_CONVENTION_NOTE =
	"drive envelope: time-weighted average of normalized motor level (left+right)/510 over each window";

export function scheduleTotalMs(rumble) {
	return rumble.cycles * (rumble.on_ms + rumble.off_ms);
}

export function driveAt(rumble, tMs) {
	if ((rumble.left ?? 0) + (rumble.right ?? 0) === 0) return 0;
	const period = rumble.on_ms + rumble.off_ms;
	if (period <= 0) return 0;
	const phase = ((tMs % period) + period) % period;
	return phase < rumble.on_ms ? 1 : 0;
}

/** Time-weighted average of the schedule drive over [t0Ms, t1Ms] clipped to the schedule. */
export function driveWindowAverage(rumble, t0Ms, t1Ms) {
	const totalMs = scheduleTotalMs(rumble);
	const a = Math.max(0, t0Ms);
	const b = Math.min(totalMs, t1Ms);
	if (!(b > a)) return 0;
	const level = ((rumble.left ?? 0) + (rumble.right ?? 0)) / 510;
	if (level === 0) return 0;
	const period = rumble.on_ms + rumble.off_ms;
	if (period <= 0) return 0;
	let onMs = 0;
	const first = Math.max(0, Math.floor(a / period));
	const last = Math.min(rumble.cycles - 1, Math.floor((b - 1e-9) / period));
	for (let c = first; c <= last; c++) {
		const start = c * period;
		const end = start + rumble.on_ms;
		const lo = Math.max(a, start);
		const hi = Math.min(b, end);
		if (hi > lo) onMs += hi - lo;
	}
	return (onMs / (b - a)) * level;
}

export function pearson(a, b) {
	const n = Math.min(a.length, b.length);
	if (n < 2) return 0;
	let sa = 0;
	let sb = 0;
	for (let i = 0; i < n; i++) {
		sa += a[i];
		sb += b[i];
	}
	const ma = sa / n;
	const mb = sb / n;
	let cov = 0;
	let va = 0;
	let vb = 0;
	for (let i = 0; i < n; i++) {
		const da = a[i] - ma;
		const db = b[i] - mb;
		cov += da * db;
		va += da * da;
		vb += db * db;
	}
	if (va <= 0 || vb <= 0) return 0;
	const r = cov / Math.sqrt(va * vb);
	if (!Number.isFinite(r)) return 0;
	return Math.max(-1, Math.min(1, r));
}

function interpolateAt(times, values, t, hopMs) {
	const n = times.length;
	if (n === 0) return null;
	if (t < times[0] - 1e-9 || t > times[n - 1] + 1e-9) return null;
	const pos = (t - times[0]) / hopMs;
	const idx = Math.floor(pos + 1e-9);
	if (idx >= n - 1) return values[n - 1];
	const frac = pos - idx;
	return values[idx] + (values[idx + 1] - values[idx]) * frac;
}

/** Correlation of `drive` (at window centers) with `comp` shifted by `lagMs`. */
export function correlationAtLag(drive, comp, times, lagMs, hopMs = DEFAULT_HOP_MS) {
	const xs = [];
	const ys = [];
	for (let k = 0; k < drive.length; k++) {
		const shifted = lagMs === 0 ? comp[k] : interpolateAt(times, comp, times[k] + lagMs, hopMs);
		if (shifted === null || shifted === undefined) continue;
		xs.push(drive[k]);
		ys.push(shifted);
	}
	return pearson(xs, ys);
}

/** Scan lags -100..+100 ms step 5 ms; choose maximum |r| (ties prefer smaller |lag|). */
export function lagScan(drive, comp, times, { hopMs = DEFAULT_HOP_MS, minLag = LAG_MIN_MS, maxLag = LAG_MAX_MS, step = LAG_STEP_MS } = {}) {
	let best = { r: 0, lag_ms: 0 };
	let bestAbs = -1;
	const lags = [];
	if (minLag <= 0 && maxLag >= 0) lags.push(0);
	for (let d = step; d <= Math.max(Math.abs(minLag), Math.abs(maxLag)); d += step) {
		if (-d >= minLag) lags.push(-d);
		if (d <= maxLag) lags.push(d);
	}
	for (const lag of lags) {
		const r = correlationAtLag(drive, comp, times, lag, hopMs);
		const abs = Math.abs(r);
		if (abs > bestAbs + 1e-12) {
			bestAbs = abs;
			best = { r, lag_ms: lag };
		}
	}
	return best;
}

function pulseBaselineMeans(comp, drive) {
	let pulseSum = 0;
	let pulseN = 0;
	let baseSum = 0;
	let baseN = 0;
	for (let k = 0; k < drive.length; k++) {
		if (drive[k]) {
			pulseSum += comp[k];
			pulseN++;
		} else {
			baseSum += comp[k];
			baseN++;
		}
	}
	return {
		pulse_mean: pulseN ? pulseSum / pulseN : 0,
		baseline_mean: baseN ? baseSum / baseN : 0,
	};
}

function componentResult(drive, comp, times, hopMs) {
	const best = lagScan(drive, comp, times, { hopMs });
	const means = pulseBaselineMeans(comp, drive);
	return { r: best.r, lag_ms: best.lag_ms, pulse_mean: means.pulse_mean, baseline_mean: means.baseline_mean };
}

function makeTimes(k, hopMs) {
	const times = new Float64Array(k);
	for (let i = 0; i < k; i++) times[i] = i * hopMs + hopMs / 2;
	return times;
}

/** Compute motion metric envelopes over 50 ms windows at 20 ms hop. */
export function motionEnvelopes(samples, times, { windowMs = DEFAULT_WINDOW_MS, hopMs = DEFAULT_HOP_MS, endMs = Infinity } = {}) {
	const k = times.length;
	const components = {};
	for (const axis of MOTION_AXES) components[axis] = new Float64Array(k);
	if (!samples || samples.length === 0) return components;
	// samples must have t_ms; ensure sorted by time.
	const sorted = [...samples].sort((a, b) => a.t_ms - b.t_ms);
	let startIdx = 0;
	for (let i = 0; i < k; i++) {
		const t0 = i * hopMs;
		const t1 = Math.min(t0 + windowMs, endMs);
		if (t1 <= t0) continue;
		while (startIdx < sorted.length && sorted[startIdx].t_ms < t0) startIdx++;
		const windowSamples = [];
		for (let j = startIdx; j < sorted.length && sorted[j].t_ms < t1; j++) windowSamples.push(sorted[j]);
		if (windowSamples.length === 0) continue;
		const stats = windowStats(windowSamples);
		const pose = pitchRollDeg(stats.accelMeanG);
		components.accel_magnitude_g[i] = stats.accelMagnitudeG;
		components.accel_variance_g2[i] = stats.accelVarianceG2;
		components.gyro_magnitude_dps[i] = stats.gyroMagnitudeDps;
		components.pitch_deg[i] = pose.pitchDeg;
		components.roll_deg[i] = pose.rollDeg;
	}
	return components;
}

/** Compute stereo RMS envelopes (50 ms windows at 20 ms hop) for left/right/mid/side. */
export function audioEnvelopes(audio, times, { windowMs = DEFAULT_WINDOW_MS, hopMs = DEFAULT_HOP_MS, endMs = Infinity } = {}) {
	const k = times.length;
	const components = {};
	for (const axis of AUDIO_AXES) components[axis] = new Float64Array(k);
	const { left, right, frames, sample_rate: sampleRate } = audio;
	const winFrames = Math.max(1, Math.round((windowMs / 1000) * sampleRate));
	const hopFrames = (hopMs / 1000) * sampleRate;
	for (let i = 0; i < k; i++) {
		const start = Math.round(i * hopFrames);
		const windowEndMs = Math.min(i * hopMs + windowMs, endMs);
		const endBySchedule = Number.isFinite(endMs)
			? Math.round((windowEndMs / 1000) * sampleRate)
			: Number.POSITIVE_INFINITY;
		const end = Math.max(start, Math.min(frames, start + winFrames, endBySchedule));
		const count = end - start;
		if (count <= 0) continue;
		let sumL = 0;
		let sumR = 0;
		let sumM = 0;
		let sumS = 0;
		for (let j = start; j < end; j++) {
			const l = left[j];
			const r = right[j];
			const m = (l + r) / 2;
			const s = (l - r) / 2;
			sumL += l * l;
			sumR += r * r;
			sumM += m * m;
			sumS += s * s;
		}
		components.left_rms[i] = Math.sqrt(sumL / count);
		components.right_rms[i] = Math.sqrt(sumR / count);
		components.mid_rms[i] = Math.sqrt(sumM / count);
		components.side_rms[i] = Math.sqrt(sumS / count);
	}
	return components;
}

export function stereoBalance(left, right) {
	let sumL = 0;
	let sumR = 0;
	for (let i = 0; i < left.length; i++) {
		sumL += left[i] * left[i];
		sumR += right[i] * right[i];
	}
	const l = Math.sqrt(sumL / Math.max(1, left.length));
	const r = Math.sqrt(sumR / Math.max(1, right.length));
	if (l + r === 0) return 0;
	return (r - l) / (r + l);
}

/** Build the rosebutton.correlation.v1 report from decoded motion samples and audio planes. */
export function buildCorrelationReport({
	source,
	rumble,
	motionSamples = [],
	audio = null,
	audioMeta = {},
	hopMs = DEFAULT_HOP_MS,
	windowMs = DEFAULT_WINDOW_MS,
	notes = [],
}) {
	const totalMs = scheduleTotalMs(rumble);
	const k = Math.max(1, Math.floor(totalMs / hopMs));
	const times = makeTimes(k, hopMs);
	const drive = new Float64Array(k);
	for (let i = 0; i < k; i++) {
		const t0 = i * hopMs;
		drive[i] = driveWindowAverage(rumble, t0, Math.min(t0 + windowMs, totalMs));
	}

	const motionSampleCount = motionSamples ? motionSamples.length : 0;
	const motionEnv = motionEnvelopes(motionSamples ?? [], times, { windowMs, hopMs, endMs: totalMs });
	const motionComponents = {};
	for (const axis of MOTION_AXES) {
		motionComponents[axis] = componentResult(drive, motionEnv[axis], times, hopMs);
	}

	const audioComponents = {};
	for (const axis of AUDIO_AXES) {
		audioComponents[axis] = { r: 0, lag_ms: 0, pulse_mean: 0, baseline_mean: 0 };
	}
	let audioEnv = null;
	let audioSection;
	if (audio) {
		audioEnv = audioEnvelopes(audio, times, { windowMs, hopMs, endMs: totalMs });
		for (const axis of AUDIO_AXES) {
			audioComponents[axis] = componentResult(drive, audioEnv[axis], times, hopMs);
		}
		audioSection = {
			via: audioMeta.via ?? audio.via ?? "aft",
			media: audioMeta.media ?? audio.media ?? null,
			sample_rate: audio.sample_rate,
			frames: audio.frames,
			components: audioComponents,
			stereo_balance: stereoBalance(audio.left, audio.right),
		};
	} else {
		audioSection = {
			via: "none",
			media: audioMeta.media ?? null,
			sample_rate: 0,
			frames: 0,
			components: audioComponents,
			stereo_balance: 0,
		};
	}

	const derivedAxes = {};
	if (audioEnv) {
		for (const axis of AUDIO_AXES) {
			const entry = {
				vs_rumble: {
					r: audioComponents[axis].r,
					lag_ms: audioComponents[axis].lag_ms,
				},
			};
			for (const mAxis of MOTION_AXES) {
				const best = lagScan(motionEnv[mAxis], audioEnv[axis], times, { hopMs });
				entry[`vs_${mAxis}`] = { r: best.r, lag_ms: best.lag_ms };
			}
			derivedAxes[axis] = entry;
		}
	}

	return {
		schema: CORRELATION_SCHEMA,
		source,
		rumble: {
			left: rumble.left,
			right: rumble.right,
			cycles: rumble.cycles,
			on_ms: rumble.on_ms,
			off_ms: rumble.off_ms,
		},
		motion: {
			samples: motionSampleCount,
			components: motionComponents,
		},
		audio: audioSection,
		derived_axes: derivedAxes,
		notes: [...notes, DRIVE_CONVENTION_NOTE],
	};
}

// ── Deterministic synthetic simulation ───────────────────────────────────────────

function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function gaussian(rand) {
	const u1 = Math.max(1e-12, rand());
	const u2 = rand();
	return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Deterministic synthetic motion samples driven by the rumble schedule. */
export function simulateMotionSamples(rumble, { seed = 0x5eed1234, rateHz = 250 } = {}) {
	const rand = mulberry32(seed);
	const totalMs = scheduleTotalMs(rumble);
	const dt = 1000 / rateHz;
	const count = Math.max(1, Math.ceil(totalMs / dt));
	const baseTicks = 0x100000;
	const driveStrength = (rumble.left + rumble.right) / 510;
	const amp = 0.18 + 0.14 * driveStrength;
	const samples = [];
	// A 13-sample period at 250 Hz is exactly one period in every 13-sample (52 ms) window,
	// so the vibration oscillation is zero-mean in every window and does not bias pitch/roll.
	const vibHz = rateHz / 13;
	for (let i = 0; i < count; i++) {
		const t = i * dt;
		const on = driveAt(rumble, t) ? 1 : 0;
		const ts = t / 1000;
		const ax = on * amp * Math.sin(2 * Math.PI * vibHz * ts);
		const ay = 1.0 + on * 0.12 + 0.02 * gaussian(rand);
		const az = on * amp * Math.cos(2 * Math.PI * vibHz * ts);
		const gx = on * 12.0 + 1.5 * gaussian(rand);
		const gy = 0.8 * gaussian(rand);
		const gz = 0.8 * gaussian(rand);
		samples.push({
			t_ms: t,
			sensorTicks: baseTicks + Math.round(t * 3000),
			transport: "usb",
			accelG: [ax, ay, az],
			gyroDps: [gx, gy, gz],
		});
	}
	return samples;
}

/** Deterministic synthetic stereo audio driven by the rumble schedule. */
export function simulateAudio(rumble, { sampleRate = 48000, seed = 0x5eed5678 } = {}) {
	const rand = mulberry32(seed);
	const totalMs = scheduleTotalMs(rumble);
	const frames = Math.round((totalMs / 1000) * sampleRate);
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	const ampL = 0.35 * (rumble.left / 255);
	const ampR = 0.35 * (rumble.right / 255);
	for (let i = 0; i < frames; i++) {
		const tMs = (i / sampleRate) * 1000;
		const on = driveAt(rumble, tMs) ? 1 : 0;
		const ts = i / sampleRate;
		const l = on * ampL * Math.sin(2 * Math.PI * 120 * ts) + 0.002 * (rand() * 2 - 1);
		const r = on * ampR * Math.sin(2 * Math.PI * 160 * ts) + 0.002 * (rand() * 2 - 1);
		left[i] = l;
		right[i] = r;
	}
	return {
		source_channels: 2,
		sample_rate: sampleRate,
		channels: 2,
		frames,
		left,
		right,
		decoder: "simulate",
	};
}

/** Deterministic synthetic correlation report. */
export function simulateCorrelation(rumble, { notes = [] } = {}) {
	const samples = simulateMotionSamples(rumble);
	const audio = simulateAudio(rumble);
	return buildCorrelationReport({
		source: "simulate",
		rumble,
		motionSamples: samples,
		audio,
		audioMeta: { via: "none", media: null },
		notes: ["deterministic synthetic simulation model (seed 0x5eed1234 / 0x5eed5678)", ...notes],
	});
}

function parsePositiveInt(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isInteger(n) || n < min || n > max) {
		throw new Error(`${name} must be an integer ${min}..${max}, got ${value}`);
	}
	return n;
}

function decodeReportsToSamples(reportsPath, calibration) {
	const wires = readFixtureWires(reportsPath);
	const samples = [];
	let simple = 0;
	let audioVariant = 0;
	let firstTicks = null;
	for (const wire of wires) {
		const input = decodeInputWire(wire, { calibration });
		const sample = sampleFromInput(input);
		if (!sample) {
			if (input.audio_variant) audioVariant++;
			else simple++;
			continue;
		}
		if (firstTicks === null) firstTicks = sample.sensorTicks;
		const t_ms = ((sample.sensorTicks - firstTicks) >>> 0) / 3000;
		samples.push({ ...sample, t_ms });
	}
	return { samples, reports: wires.length, simple, audioVariant };
}

function loadDefaultCalibration() {
	try {
		if (fs.existsSync(DEFAULT_CALIBRATION_PATH)) return loadCalibrationFile(DEFAULT_CALIBRATION_PATH);
	} catch {
		// no default calibration available
	}
	return null;
}

function asLiveError(error, fallbackCode = "E_DEVICE_IO") {
	if (error instanceof LiveCaptureError) return error;
	return new LiveCaptureError(fallbackCode, error?.message ?? String(error));
}

/**
 * Run a correlation measurement from live hardware, reports file, audio file, or deterministic simulation.
 * Options: {left, right, cycles, on_ms, off_ms, device, pre_ms, post_ms, audio, reports, simulate,
 *           calibration, tmpRoot, aftBin, liveDeps}
 * Live mode (default when neither --simulate nor --reports is given) discovers a Sony DualSense
 * 054c:0ce6/0df2 hidraw node, reads feature 0x05 calibration (falling back to --calibration or the
 * default fixture), sends the rumble schedule while polling input reports at 4 ms, and correlates
 * the decoded motion samples. liveDeps injects discoverDevices/verifyDevice/readFeature/openIo/read/
 * write/wait/clock/pollMs for tests without hardware.
 */
export function measureCorrelate(options = {}) {
	const left = parsePositiveInt(options.left ?? 200, "left", { min: 0, max: 255 });
	const right = parsePositiveInt(options.right ?? 120, "right", { min: 0, max: 255 });
	const cycles = parsePositiveInt(options.cycles ?? 2, "cycles", { min: 1, max: 100 });
	const on_ms = parsePositiveInt(options.on_ms ?? 300, "on-ms", { min: 1, max: 60000 });
	const off_ms = parsePositiveInt(options.off_ms ?? 300, "off-ms", { min: 0, max: 60000 });
	const pre_ms = parsePositiveInt(options.pre_ms ?? options.preMs ?? DEFAULT_PRE_MS, "pre-ms", { min: 0, max: 600000 });
	const post_ms = parsePositiveInt(options.post_ms ?? options.postMs ?? DEFAULT_POST_MS, "post-ms", { min: 0, max: 600000 });
	const rumble = { left, right, cycles, on_ms, off_ms };
	const notes = [];
	const hopMs = DEFAULT_HOP_MS;
	const windowMs = DEFAULT_WINDOW_MS;
	const providedCalibration = options.calibration ?? null;

	if (options.simulate) {
		if (options.audio) {
			const decoded = extractAndDecodeAudio(options.audio, { tmpRoot: options.tmpRoot, aftBin: options.aftBin });
			notes.push(`audio extracted via aft: ${decoded.extracted}`);
			const report = buildCorrelationReport({
				source: "simulate",
				rumble,
				motionSamples: simulateMotionSamples(rumble),
				audio: decoded,
				audioMeta: { via: "aft", media: options.audio },
				notes: ["motion from deterministic synthetic simulation model", ...notes],
			});
			return report;
		}
		return simulateCorrelation(rumble, { notes });
	}

	let motionSamples = [];
	let source = "live";
	let liveCaptured = false;
	if (options.reports) {
		source = "fixture";
		const calibration = providedCalibration ?? loadDefaultCalibration();
		const decoded = decodeReportsToSamples(options.reports, calibration);
		motionSamples = decoded.samples;
		notes.push(`motion from fixture ${options.reports}: ${decoded.reports} reports, ${motionSamples.length} IMU samples`);
		if (decoded.simple > 0) notes.push(`${decoded.simple} Bluetooth simple report(s) skipped (no IMU)`);
		if (decoded.audioVariant > 0) {
			notes.push(`${decoded.audioVariant} Bluetooth audio-variant report(s) skipped (no IMU)`);
		}
	} else {
		const deviceOption = options.device === undefined || options.device === null ? "auto" : options.device;
		const liveDisabled = deviceOption === false || deviceOption === "off" || deviceOption === "none";
		const deps = options.liveDeps ?? {};
		let device = null;
		if (!liveDisabled) {
			device = resolveLiveDevice(deviceOption, {
				discoverDevices: deps.discoverDevices ?? discoverSonyDevices,
				verifyDevice: deps.verifyDevice ?? verifySonyDevicePath,
			});
		} else {
			notes.push("live capture disabled by device option");
		}

		if (device) {
			let calibration;
			const readFeature = deps.readFeature ?? readFeature05;
			try {
				const feature = readFeature(device.path);
				calibration =
					feature &&
					typeof feature === "object" &&
					!(feature instanceof Uint8Array) &&
					!Buffer.isBuffer(feature) &&
					"gyroSpeedPlus" in feature
						? feature
						: parseCalibration(feature);
				notes.push(`calibration from device feature 0x05 (${device.path})`);
			} catch (error) {
				const reason = error?.message ?? String(error);
				if (providedCalibration) {
					calibration = providedCalibration;
					notes.push(`feature 0x05 read failed (${reason}); fallback to --calibration`);
				} else {
					calibration = loadDefaultCalibration();
					notes.push(
						`feature 0x05 read failed (${reason}); fallback to ${calibration ? "default fixture calibration" : "raw uncalibrated scaling"}`,
					);
				}
			}

			let io = null;
			const hasCallbackIo = typeof deps.read === "function" && typeof deps.write === "function";
			try {
				if (typeof deps.openIo === "function") io = deps.openIo(device);
				else if (!hasCallbackIo) io = createHidrawIo(device.path);
				const captured = runLiveCapture({
					rumble,
					preMs: pre_ms,
					postMs: post_ms,
					calibration,
					productId: device.productId ?? 0x0ce6,
					read: deps.read ?? ((atMs) => io.read(atMs)),
					write: deps.write ?? ((frame, event) => io.write(frame, event)),
					wait: deps.wait,
					clock: deps.clock,
					pollMs: deps.pollMs,
				});
				motionSamples = captured.samples;
				liveCaptured = true;
				notes.push(
					`live capture from ${device.path} (${device.transport ?? "unknown"} ${device.model ?? "dualsense"}): ` +
						`${captured.reports} reports, ${motionSamples.length} IMU samples over ${captured.timeline_ms} ms ` +
						`(pre=${pre_ms} schedule=${captured.schedule_ms} post=${post_ms}, poll=${captured.poll_ms} ms)`,
				);
				if (captured.simple_reports > 0) notes.push(`${captured.simple_reports} Bluetooth simple report(s) skipped (no IMU)`);
				if (captured.audio_variant_reports > 0) {
					notes.push(`${captured.audio_variant_reports} Bluetooth audio-variant report(s) skipped (no IMU)`);
				}
				if (captured.decode_errors.length > 0) {
					notes.push(`${captured.decode_errors.length} malformed input report(s) skipped`);
				}
			} catch (error) {
				throw asLiveError(error, "E_DEVICE_CAPTURE");
			} finally {
				try {
					io?.close?.();
				} catch {
					// ignore close errors during teardown
				}
			}
		} else if (!liveDisabled) {
			notes.push("no Sony DualSense hidraw device (054c:0ce6/0df2) found for auto discovery; live capture not performed");
		}
		if (!liveCaptured && !device) {
			notes.push("no live input reports captured; supply --reports or --simulate for motion data");
		}
	}

	let audio = null;
	let audioMeta = { via: "none", media: null };
	if (options.audio) {
		if (!liveCaptured && source === "live") source = "fixture";
		const decoded = extractAndDecodeAudio(options.audio, { tmpRoot: options.tmpRoot, aftBin: options.aftBin });
		audio = decoded;
		audioMeta = { via: "aft", media: options.audio };
		notes.push(`audio extracted via aft: ${decoded.extracted} (${decoded.frames} frames @ ${decoded.sample_rate} Hz)`);
		if (decoded.reencoded) notes.push("aft re-encoded the extracted audio stream to Opus");
		if (decoded.source_channels && decoded.source_channels > 2) {
			notes.push(`source has ${decoded.source_channels} channels; ffmpeg downmixed to stereo`);
		}
	}

	return buildCorrelationReport({
		source,
		rumble,
		motionSamples,
		audio,
		audioMeta,
		hopMs,
		windowMs,
		notes,
	});
}
