import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	audioEnvelopes,
	buildCorrelationReport,
	correlationAtLag,
	DRIVE_CONVENTION_NOTE,
	driveWindowAverage,
	lagScan,
	measureCorrelate,
	motionEnvelopes,
	pearson,
	simulateAudio,
	simulateCorrelation,
	simulateMotionSamples,
	stereoBalance,
} from "../src/correlate.mjs";
import { AftError, aftExtract, aftStatus, decodeAudioFile, parseWavRiff, WavError } from "../src/aft.mjs";
import { buildBtFullWireFromUsb, fromHex, parseFixtureText, toHex } from "../src/reports.mjs";
import { buildWav, fixture, hasAft, hasFfmpeg, scratchDir, writePulseWav, writeWavFile } from "./helpers.mjs";

test("pearson and lag scan", () => {
	assert.equal(pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1);
	assert.equal(pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1);
	assert.equal(pearson([1, 1, 1, 1], [1, 2, 3, 4]), 0);
	assert.equal(pearson([1], [1]), 0);
	const hop = 20;
	const k = 40;
	const times = Float64Array.from({ length: k }, (_, i) => i * hop + hop / 2);
	const drive = new Float64Array(k);
	for (let i = 8; i < 16; i++) drive[i] = 1;
	const delayed = new Float64Array(k);
	for (let i = 1; i < k; i++) delayed[i] = drive[i - 1]; // delayed by 20 ms
	const best = lagScan(drive, delayed, times, { hopMs: hop });
	assert.equal(best.lag_ms, 20);
	assert.ok(best.r > 0.999);
	assert.ok(correlationAtLag(drive, delayed, times, 0, hop) < 0.9);
});

test("simulate correlation: driven axes high r, undriven low r, deterministic", () => {
	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 300, off_ms: 300 };
	const report = simulateCorrelation(rumble);
	assert.equal(report.schema, "rosebutton.correlation.v1");
	assert.equal(report.source, "simulate");
	assert.deepEqual(report.rumble, rumble);
	assert.ok(report.motion.samples > 0);
	for (const axis of ["accel_magnitude_g", "accel_variance_g2", "gyro_magnitude_dps"]) {
		const c = report.motion.components[axis];
		assert.ok(c.r > 0.8, `${axis} r=${c.r}`);
		assert.ok(Math.abs(c.lag_ms) <= 100);
		assert.equal(c.lag_ms % 5, 0);
		assert.ok(c.pulse_mean > c.baseline_mean, `${axis} pulse ${c.pulse_mean} baseline ${c.baseline_mean}`);
	}
	for (const axis of ["pitch_deg", "roll_deg"]) {
		const c = report.motion.components[axis];
		assert.ok(Math.abs(c.r) < 0.3, `${axis} r=${c.r}`);
	}
	assert.equal(report.audio.via, "none");
	assert.equal(report.audio.media, null);
	assert.equal(report.audio.sample_rate, 48000);
	assert.ok(report.audio.frames > 0);
	assert.ok(Math.abs(report.audio.stereo_balance - -0.25) < 0.02);
	for (const axis of ["left_rms", "right_rms", "mid_rms", "side_rms"]) {
		const c = report.audio.components[axis];
		assert.ok(c.r > 0.8, `${axis} r=${c.r}`);
		assert.ok(c.pulse_mean > c.baseline_mean);
		const derived = report.derived_axes[axis];
		assert.equal(derived.vs_rumble.r, c.r);
		assert.equal(derived.vs_rumble.lag_ms, c.lag_ms);
		for (const motionAxis of [
			"accel_magnitude_g",
			"accel_variance_g2",
			"gyro_magnitude_dps",
			"pitch_deg",
			"roll_deg",
		]) {
			assert.ok(derived[`vs_${motionAxis}`]);
			assert.equal(typeof derived[`vs_${motionAxis}`].r, "number");
			assert.equal(typeof derived[`vs_${motionAxis}`].lag_ms, "number");
		}
	}
	assert.ok(Array.isArray(report.notes));
	assert.ok(report.notes.length > 0);
	const again = simulateCorrelation(rumble);
	assert.deepEqual(again, report);
});

test("drive envelope is time-weighted, handles short pulses/zero motors and clips post tail", () => {
	const short = { left: 200, right: 120, cycles: 10, on_ms: 5, off_ms: 15 };
	const level = (200 + 120) / 510;
	// [0,50] covers ON intervals [0,5], [20,25], [40,45] = 15 ms of 50 ms.
	assert.ok(Math.abs(driveWindowAverage(short, 0, 50) - (15 / 50) * level) < 1e-12);
	assert.ok(Math.abs(driveWindowAverage(short, 0, 5) - level) < 1e-12);
	assert.equal(driveWindowAverage(short, 5, 20), 0);
	assert.equal(driveWindowAverage({ left: 0, right: 0, cycles: 2, on_ms: 300, off_ms: 300 }, 0, 50), 0);
	const zeroRumble = { left: 0, right: 0, cycles: 2, on_ms: 200, off_ms: 200 };
	const zeroReport = buildCorrelationReport({
		source: "simulate",
		rumble: zeroRumble,
		motionSamples: simulateMotionSamples(zeroRumble),
	});
	assert.equal(zeroReport.motion.components.gyro_magnitude_dps.r, 0);
	assert.ok(zeroReport.notes.includes(DRIVE_CONVENTION_NOTE));

	const rumble = { left: 200, right: 120, cycles: 2, on_ms: 200, off_ms: 200 };
	const samples = simulateMotionSamples(rumble);
	const base = buildCorrelationReport({ source: "simulate", rumble, motionSamples: samples });
	// Samples beyond schedule end (post-roll) must not leak into the final analysis windows.
	const tail = [];
	for (let i = 0; i < 60; i++) {
		tail.push({
			t_ms: 800 + i * 4,
			sensorTicks: 0x100000 + Math.round((800 + i * 4) * 3000),
			gyroDps: [99, 99, 99],
			accelG: [5, 5, 5],
		});
	}
	const tailed = buildCorrelationReport({
		source: "simulate",
		rumble,
		motionSamples: samples.concat(tail),
	});
	assert.deepEqual(tailed.motion.components, base.motion.components);
	// Extra audio frames beyond the schedule also do not leak into the final audio windows.
	const audio = simulateAudio(rumble);
	const extra = 4800;
	const left2 = new Float32Array(audio.frames + extra);
	const right2 = new Float32Array(audio.frames + extra);
	left2.set(audio.left);
	right2.set(audio.right);
	left2.fill(5, audio.frames);
	right2.fill(-5, audio.frames);
	const audio2 = { ...audio, left: left2, right: right2, frames: left2.length };
	const baseAudio = buildCorrelationReport({ source: "simulate", rumble, motionSamples: samples, audio });
	const tailAudio = buildCorrelationReport({ source: "simulate", rumble, motionSamples: samples, audio: audio2 });
	assert.deepEqual(tailAudio.audio.components, baseAudio.audio.components);
});

test("strict WAV/RIFF parser supports PCM16/24/32, F32, mono, WAVE_FORMAT_EXTENSIBLE", () => {
	const rate = 44100;
	const frames = 200;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	for (let i = 0; i < frames; i++) {
		left[i] = Math.sin((2 * Math.PI * 440 * i) / rate) * 0.5;
		right[i] = Math.cos((2 * Math.PI * 220 * i) / rate) * 0.25;
	}
	const configs = [
		{ bits: 16, format: "pcm", extensible: false, tol: 1e-4 },
		{ bits: 24, format: "pcm", extensible: false, tol: 1e-5 },
		{ bits: 24, format: "pcm", extensible: true, tol: 1e-5 },
		{ bits: 32, format: "pcm", extensible: false, tol: 1e-6 },
		{ bits: 32, format: "f32", extensible: false, tol: 1e-7 },
		{ bits: 32, format: "f32", extensible: true, tol: 1e-7 },
	];
	for (const cfg of configs) {
		const buf = buildWav({ left, right, sampleRate: rate, bits: cfg.bits, format: cfg.format, extensible: cfg.extensible });
		const parsed = parseWavRiff(buf);
		assert.equal(parsed.frames, frames, `${cfg.bits}/${cfg.format}/${cfg.extensible}`);
		assert.equal(parsed.source_channels, 2);
		assert.equal(parsed.channels, 2);
		assert.equal(parsed.sample_rate, rate);
		for (let i = 0; i < frames; i += 17) {
			assert.ok(Math.abs(parsed.left[i] - left[i]) <= cfg.tol, `left ${i}`);
			assert.ok(Math.abs(parsed.right[i] - right[i]) <= cfg.tol, `right ${i}`);
		}
	}
	// mono is duplicated to stereo
	const mono = buildWav({ left, right, sampleRate: 48000, bits: 16, format: "pcm", channels: 1 });
	const parsedMono = parseWavRiff(mono);
	assert.equal(parsedMono.source_channels, 1);
	assert.equal(parsedMono.channels, 2);
	assert.equal(parsedMono.frames, frames);
	for (let i = 0; i < frames; i += 13) assert.equal(parsedMono.left[i], parsedMono.right[i]);
});

test("strict WAV parser rejects corrupt, unsupported and non-finite files", () => {
	const rate = 48000;
	const frames = 16;
	const left = new Float32Array(frames).fill(0.1);
	const right = new Float32Array(frames).fill(-0.1);
	const valid16 = buildWav({ left, right, sampleRate: rate, bits: 16 });
	const validF32 = buildWav({ left, right, sampleRate: rate, bits: 32, format: "f32" });
	const expectCode = (fn, code) =>
		assert.throws(fn, (err) => err instanceof WavError && err.code === code, `expected ${code}`);

	// RIFF size mismatch
	const badRiff = Buffer.from(valid16);
	badRiff.writeUInt32LE(badRiff.length - 4, 4);
	expectCode(() => parseWavRiff(badRiff), "E_WAV_INVALID");
	// wrong magic
	const badMagic = Buffer.from(valid16);
	badMagic.write("RIFX", 0, "latin1");
	expectCode(() => parseWavRiff(badMagic), "E_WAV_INVALID");
	// missing data chunk
	const fmtOnly = Buffer.alloc(36);
	fmtOnly.write("RIFF", 0, "latin1");
	fmtOnly.writeUInt32LE(28, 4);
	fmtOnly.write("WAVE", 8, "latin1");
	valid16.copy(fmtOnly, 12, 12, 36);
	expectCode(() => parseWavRiff(fmtOnly), "E_WAV_INVALID");
	// bad blockAlign
	const badAlign = Buffer.from(valid16);
	badAlign.writeUInt16LE(3, 12 + 8 + 12);
	expectCode(() => parseWavRiff(badAlign), "E_WAV_INVALID");
	// bad byteRate
	const badRate = Buffer.from(valid16);
	badRate.writeUInt32LE(12345, 12 + 8 + 8);
	expectCode(() => parseWavRiff(badRate), "E_WAV_INVALID");
	// data size not a multiple of blockAlign
	const shortData = Buffer.from(valid16.subarray(0, valid16.length - 2));
	shortData.writeUInt32LE(shortData.length - 8, 4);
	shortData.writeUInt32LE(valid16.readUInt32LE(40) - 2, 40);
	expectCode(() => parseWavRiff(shortData), "E_WAV_INVALID");
	// zero frames
	const noFrames = Buffer.alloc(44);
	noFrames.write("RIFF", 0, "latin1");
	noFrames.writeUInt32LE(36, 4);
	noFrames.write("WAVE", 8, "latin1");
	noFrames.write("fmt ", 12, "latin1");
	noFrames.writeUInt32LE(16, 16);
	noFrames.writeUInt16LE(1, 20);
	noFrames.writeUInt16LE(2, 22);
	noFrames.writeUInt32LE(48000, 24);
	noFrames.writeUInt32LE(48000 * 4, 28);
	noFrames.writeUInt16LE(4, 32);
	noFrames.writeUInt16LE(16, 34);
	noFrames.write("data", 36, "latin1");
	noFrames.writeUInt32LE(0, 40);
	expectCode(() => parseWavRiff(noFrames), "E_WAV_INVALID");
	// NaN float sample
	const badFloat = Buffer.from(validF32);
	badFloat.writeFloatLE(Number.NaN, 44);
	expectCode(() => parseWavRiff(badFloat), "E_WAV_INVALID");
	// unsupported format tag
	const alaw = Buffer.from(valid16);
	alaw.writeUInt16LE(6, 12 + 8);
	expectCode(() => parseWavRiff(alaw), "E_WAV_UNSUPPORTED");
	// unsupported extensible subformat GUID
	const badGuid = buildWav({ left, right, sampleRate: rate, bits: 24, format: "pcm", extensible: true });
	badGuid[12 + 8 + 24 + 4] ^= 0xff;
	expectCode(() => parseWavRiff(badGuid), "E_WAV_UNSUPPORTED");
	// malformed extensible fields: cbSize, validBitsPerSample, channel mask
	const extBase = buildWav({ left, right, sampleRate: rate, bits: 24, format: "pcm", extensible: true });
	const badCb = Buffer.from(extBase);
	badCb.writeUInt16LE(0, 12 + 8 + 16);
	expectCode(() => parseWavRiff(badCb), "E_WAV_INVALID");
	const badValid = Buffer.from(extBase);
	badValid.writeUInt16LE(0, 12 + 8 + 18);
	expectCode(() => parseWavRiff(badValid), "E_WAV_INVALID");
	const badMask = Buffer.from(extBase);
	badMask.writeUInt32LE(0, 12 + 8 + 20);
	expectCode(() => parseWavRiff(badMask), "E_WAV_INVALID");
	// truncated data chunk
	const truncated = valid16.subarray(0, valid16.length - 4);
	expectCode(() => parseWavRiff(truncated), "E_WAV_INVALID");

	// decodeAudioFile uses strict parser for corrupt RIFF/WAVE (no ffmpeg fallback)
	const dir = scratchDir("wav-corrupt-");
	const badFile = path.join(dir, "bad.wav");
	const badContent = Buffer.from(valid16);
	badContent.writeUInt32LE(badContent.length - 4, 4);
	fs.writeFileSync(badFile, badContent);
	expectCode(() => decodeAudioFile(badFile), "E_WAV_INVALID");
	// valid WAV decodes without ffmpeg
	const goodFile = path.join(dir, "good.wav");
	writeWavFile(goodFile, { left, right, sampleRate: rate, bits: 16 });
	const decoded = decodeAudioFile(goodFile);
	assert.equal(decoded.decoder, "wav");
	assert.equal(decoded.frames, frames);
	assert.equal(decoded.channels, 2);
});

test("measureCorrelate reports fixture produces motion components and notes", () => {
	const report = measureCorrelate({
		left: 200,
		right: 120,
		cycles: 1,
		on_ms: 100,
		off_ms: 100,
		reports: fixture("rest.hex"),
	});
	assert.equal(report.schema, "rosebutton.correlation.v1");
	assert.equal(report.source, "fixture");
	assert.equal(report.motion.samples, 50);
	assert.equal(report.audio.via, "none");
	assert.equal(report.audio.media, null);
	for (const axis of ["accel_magnitude_g", "accel_variance_g2", "gyro_magnitude_dps", "pitch_deg", "roll_deg"]) {
		const c = report.motion.components[axis];
		assert.equal(typeof c.r, "number");
		assert.equal(typeof c.lag_ms, "number");
		assert.equal(typeof c.pulse_mean, "number");
		assert.equal(typeof c.baseline_mean, "number");
	}
	assert.ok(report.notes.some((n) => n.includes("rest.hex")));
	assert.deepEqual(report.derived_axes, {});
	// no-audio reports still expose the four audio component keys as zeros
	for (const axis of ["left_rms", "right_rms", "mid_rms", "side_rms"]) {
		assert.deepEqual(report.audio.components[axis], { r: 0, lag_ms: 0, pulse_mean: 0, baseline_mean: 0 });
	}
});

test("measureCorrelate reports fixture skips Bluetooth simple and audio-variant reports", () => {
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const simpleWire = fromHex("01808080800800000000", "simple");
	const audioWire = buildBtFullWireFromUsb(wires[0], { btHeader: 0x02 });
	const dir = scratchDir("corr-mixed-");
	const mixedPath = path.join(dir, "mixed.hex");
	fs.writeFileSync(mixedPath, [simpleWire, audioWire, ...wires].map((wire) => toHex(wire)).join("\n") + "\n");
	const options = { left: 200, right: 120, cycles: 1, on_ms: 100, off_ms: 100 };
	const base = measureCorrelate({ ...options, reports: fixture("rest.hex") });
	const mixed = measureCorrelate({ ...options, reports: mixedPath });
	assert.equal(mixed.source, "fixture");
	assert.equal(mixed.motion.samples, 50);
	assert.deepEqual(mixed.motion.components, base.motion.components);
	assert.ok(mixed.notes.some((n) => n.includes("motion from fixture") && n.includes("52 reports, 50 IMU samples")));
	assert.ok(mixed.notes.some((n) => n.includes("1 Bluetooth simple report(s) skipped (no IMU)")));
	assert.ok(mixed.notes.some((n) => n.includes("1 Bluetooth audio-variant report(s) skipped (no IMU)")));
});

test("off-ending schedule final window does not wrap into the next cycle", () => {
	const rumble = { left: 200, right: 120, cycles: 1, on_ms: 300, off_ms: 300 };
	const report = simulateCorrelation(rumble);
	for (const axis of ["left_rms", "right_rms", "mid_rms", "side_rms"]) {
		const c = report.audio.components[axis];
		assert.ok(c.pulse_mean > 0.08, `${axis} pulse=${c.pulse_mean}`);
		assert.ok(c.baseline_mean < 0.03, `${axis} baseline=${c.baseline_mean}`);
	}
	const motion = report.motion.components.accel_magnitude_g;
	assert.ok(motion.pulse_mean > motion.baseline_mean);
	assert.ok(motion.baseline_mean < 1.03);
});

test("audio envelope helpers and stereo balance", () => {
	const rate = 48000;
	const frames = 4800; // 100 ms
	const left = new Float32Array(frames).fill(0.5);
	const right = new Float32Array(frames).fill(-0.25);
	const audio = { left, right, frames, sample_rate: rate };
	const times = Float64Array.from({ length: 6 }, (_, i) => i * 20 + 10);
	const env = audioEnvelopes(audio, times, { windowMs: 50, hopMs: 20 });
	for (let i = 0; i < 5; i++) {
		assert.ok(Math.abs(env.left_rms[i] - 0.5) < 1e-6);
		assert.ok(Math.abs(env.right_rms[i] - 0.25) < 1e-6);
		assert.ok(Math.abs(env.mid_rms[i] - 0.125) < 1e-6);
		assert.ok(Math.abs(env.side_rms[i] - 0.375) < 1e-6);
	}
	assert.equal(env.left_rms[5], 0);
	assert.ok(stereoBalance(left, right) < 0);
	assert.equal(stereoBalance(new Float32Array(4), new Float32Array(4)), 0);
	const samples = [];
	for (let i = 0; i < 20; i++) {
		samples.push({ t_ms: i * 4, sensorTicks: i * 12000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	}
	const menv = motionEnvelopes(samples, times, { windowMs: 50, hopMs: 20 });
	assert.ok(Math.abs(menv.accel_magnitude_g[0] - 1) < 1e-9);
	assert.ok(Math.abs(menv.pitch_deg[0]) < 1e-9);
});

test("aftExtract guards explicit output overwrite, missing media and missing aft binary", () => {
	const dir = scratchDir("aft-guards-");
	const existing = path.join(dir, "existing.wav");
	fs.writeFileSync(existing, "keep");
	assert.throws(
		() => aftExtract(path.join(dir, "input.wav"), { out: existing, aftBin: "/nonexistent/aft" }),
		(err) => err instanceof AftError && err.code === "E_AFT_OVERWRITE",
	);
	assert.equal(fs.readFileSync(existing, "utf8"), "keep");
	assert.throws(
		() => aftExtract("", { out: path.join(dir, "out.wav"), aftBin: "/nonexistent/aft" }),
		(err) => err instanceof AftError && err.code === "E_ARGUMENT",
	);
	assert.throws(
		() => aftExtract(path.join(dir, "input.wav"), { tmpRoot: dir, aftBin: "/nonexistent/aft" }),
		(err) => err instanceof AftError && err.code === "E_AFT_MISSING_DEPENDENCY",
	);
});

test("AFT status, extract, unique scratch paths and typed error mapping", { skip: !hasAft() }, () => {
	const status = aftStatus();
	assert.equal(status.installed, true);
	assert.ok(["inactive", "active", "error"].includes(status.state));
	assert.equal(typeof status.version, "string");
	assert.equal(status.ok, status.exit_code === 0 || status.exit_code === 3);

	const dir = scratchDir("aft-extract-");
	const wav = path.join(dir, "pulse.wav");
	writePulseWav(wav, { cycles: 1, on_ms: 300, off_ms: 300 });
	const first = aftExtract(wav, { tmpRoot: dir });
	const second = aftExtract(wav, { tmpRoot: dir });
	assert.notEqual(first.extracted, second.extracted);
	assert.notEqual(first.requested, second.requested);
	assert.ok(fs.existsSync(first.extracted));
	assert.ok(fs.existsSync(second.extracted));
	assert.ok(first.extracted.startsWith(dir));
	assert.equal(first.exit_code, 0);
	assert.equal(first.reencoded, false);
	const decoded = decodeAudioFile(first.extracted);
	assert.equal(decoded.frames, 28800);
	assert.equal(decoded.sample_rate, 48000);
	assert.equal(decoded.source_channels, 2);

	assert.throws(
		() => aftExtract(path.join(dir, "missing.wav"), { tmpRoot: dir }),
		(err) => err instanceof AftError && err.code === "E_AFT_MEDIA_NOT_FOUND" && err.exitCode === 6,
	);
});

test(
	"measureCorrelate extracts stereo WAV through real aft CLI and correlates channels",
	{ skip: !hasAft() || !hasFfmpeg() },
	() => {
		const dir = scratchDir("aft-corr-");
		const wav = path.join(dir, "pulse.wav");
		writePulseWav(wav, { left: 200, right: 120, cycles: 1, on_ms: 300, off_ms: 300 });
		const report = measureCorrelate({
			left: 200,
			right: 120,
			cycles: 1,
			on_ms: 300,
			off_ms: 300,
			audio: wav,
			tmpRoot: dir,
		});
		assert.equal(report.schema, "rosebutton.correlation.v1");
		assert.equal(report.audio.via, "aft");
		assert.equal(report.audio.media, wav);
		assert.equal(report.audio.sample_rate, 48000);
		assert.equal(report.audio.frames, 28800);
		for (const axis of ["left_rms", "right_rms", "mid_rms", "side_rms"]) {
			const c = report.audio.components[axis];
			assert.ok(c.r > 0.8, `${axis} r=${c.r}`);
			assert.ok(c.pulse_mean > c.baseline_mean);
			assert.ok(report.derived_axes[axis].vs_rumble);
		}
		assert.ok(report.audio.stereo_balance < 0);
		assert.ok(report.notes.some((n) => n.includes("extracted via aft")));
	},
);

test("ffmpeg f32le fallback decodes non-WAV stereo", { skip: !hasFfmpeg() }, () => {
	const dir = scratchDir("ffmpeg-decode-");
	const wav = path.join(dir, "pulse.wav");
	writePulseWav(wav, { cycles: 1, on_ms: 100, off_ms: 100 });
	const opus = path.join(dir, "pulse.opus");
	const res = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", wav, "-c:a", "libopus", "-b:a", "128k", opus], {
		encoding: "utf8",
	});
	assert.equal(res.status, 0, res.stderr);
	const decoded = decodeAudioFile(opus);
	assert.equal(decoded.decoder, "ffmpeg");
	assert.equal(decoded.channels, 2);
	assert.equal(decoded.sample_rate, 48000);
	assert.equal(decoded.source_channels, 2);
	assert.ok(decoded.frames >= 9500 && decoded.frames <= 9800);
});
