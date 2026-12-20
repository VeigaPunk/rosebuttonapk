import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { decodeInputWire, loadCalibrationFile, parseFixtureText } from "../src/reports.mjs";
import {
	computePhysics,
	derivedAxes,
	pitchRollDeg,
	RollingWindow,
	sampleFromInput,
	tiltWords,
	windowStats,
} from "../src/physics.mjs";
import { fixture } from "./helpers.mjs";

const calibration = loadCalibrationFile(fixture("calibration.hex"));

function fixtureSamples(name) {
	const wires = parseFixtureText(fs.readFileSync(fixture(name), "utf8"), name);
	return wires.map((wire) => decodeInputWire(wire, { calibration })).map(sampleFromInput);
}

test("rest fixture golden physics: pitch -9.9, roll -0.3, rate 249.665 Hz", () => {
	const samples = fixtureSamples("rest.hex");
	assert.equal(samples.length, 50);
	const stats = windowStats(samples);
	assert.ok(Math.abs(stats.rateHz - 249.66499034458863) < 1e-9);
	assert.equal(stats.count, 50);
	assert.equal(stats.still, true);
	assert.ok(Math.abs(stats.accelMagnitudeG - 0.9975093035694937) < 1e-12);
	assert.ok(Math.abs(stats.accelVarianceG2 - 0.000002639449379948644) < 1e-15);
	assert.ok(Math.abs(stats.gyroMeanDps[0] - 0.15629169022046346) < 1e-12);
	assert.ok(Math.abs(stats.gyroMeanDps[1] - -0.32216949152542357) < 1e-12);
	assert.ok(Math.abs(stats.gyroMeanDps[2] - 0.19291164999152108) < 1e-12);
	const physics = computePhysics(samples, { windowMs: 200 });
	assert.equal(physics.window_ms, 200);
	assert.equal(physics.count, 50);
	assert.ok(Math.abs(physics.pitch_deg - -9.85400256278401) < 1e-9);
	assert.ok(Math.abs(physics.roll_deg - -0.2726688296851035) < 1e-9);
	assert.equal(physics.tilt, "flat face up");
	assert.equal(physics.still, true);
	assert.ok(Math.abs(physics.pitch_deg - -9.9) < 0.1);
	assert.ok(Math.abs(physics.roll_deg - -0.3) < 0.1);
	assert.ok(Math.abs(physics.rate_hz - 249.665) < 0.001);
	assert.deepEqual(Object.keys(physics.derived_axes), [
		"vertical_g",
		"lateral_g",
		"fore_aft_g",
		"pitch_rate_dps",
		"yaw_rate_dps",
		"roll_rate_dps",
		"motion_energy_g2",
		"angular_energy_dps2",
	]);
	assert.equal(physics.derived_axes.vertical_g, stats.accelMeanG[1]);
	assert.equal(physics.derived_axes.lateral_g, stats.accelMeanG[0]);
	assert.equal(physics.derived_axes.fore_aft_g, stats.accelMeanG[2]);
	assert.equal(physics.derived_axes.pitch_rate_dps, stats.gyroMeanDps[0]);
	assert.equal(physics.derived_axes.yaw_rate_dps, stats.gyroMeanDps[1]);
	assert.equal(physics.derived_axes.roll_rate_dps, stats.gyroMeanDps[2]);
	assert.equal(physics.derived_axes.motion_energy_g2, stats.accelVarianceG2);
	assert.equal(physics.derived_axes.angular_energy_dps2, stats.gyroMagnitudeDps ** 2);
});

test("pitch-roll-30-45 fixture pose 30/45 and tilted right 45", () => {
	const samples = fixtureSamples("pitch-roll-30-45.hex");
	const physics = computePhysics(samples);
	assert.ok(Math.abs(physics.pitch_deg - 30.001842768639488) < 1e-9);
	assert.ok(Math.abs(physics.roll_deg - 44.998254401502166) < 1e-9);
	assert.equal(physics.tilt, "tilted right 45 deg");
});

test("touch-two fixture contacts and derived state", () => {
	const wires = parseFixtureText(fs.readFileSync(fixture("touch-two.hex"), "utf8"), "touch-two.hex");
	const input = decodeInputWire(wires[wires.length - 1], { calibration });
	assert.equal(input.touch.length, 2);
	assert.equal(input.touch[0].slot, 0);
	assert.equal(input.touch[0].id, 3);
	assert.equal(input.touch[0].x, 100);
	assert.equal(input.touch[0].y, 200);
	assert.equal(input.touch[1].slot, 1);
	assert.equal(input.touch[1].id, 7);
	assert.equal(input.touch[1].x, 1800);
	assert.equal(input.touch[1].y, 1000);
});

test("pitchRollDeg front and back hemispheres", () => {
	const front = pitchRollDeg([0, 1, 0]);
	assert.ok(Math.abs(front.pitchDeg) < 1e-12);
	assert.ok(Math.abs(front.rollDeg) < 1e-12);
	// gravityAt(30,45): x=sin45*cos30, y=cos45*cos30, z=-sin30*cos45
	const p = (30 * Math.PI) / 180;
	const r = (45 * Math.PI) / 180;
	const g = [Math.sin(r) * Math.cos(p), Math.cos(r) * Math.cos(p), -Math.sin(p) * Math.cos(r)];
	const pose = pitchRollDeg(g);
	assert.ok(Math.abs(pose.pitchDeg - 30) < 1e-9);
	assert.ok(Math.abs(pose.rollDeg - 45) < 1e-9);
	// Back hemisphere: nose up 120 deg
	const back = pitchRollDeg([0, -0.5, -Math.sin((120 * Math.PI) / 180)]);
	assert.ok(Math.abs(back.pitchDeg - 120) < 1e-9);
	assert.ok(Math.abs(back.rollDeg) < 1e-9);
	const south = pitchRollDeg([0, -1, 0]);
	assert.deepEqual(south, { pitchDeg: -180, rollDeg: 180 });
	// back-hemisphere 45/45 tie goes to roll family (folded pitch 45, past-vertical roll 135)
	const tie = pitchRollDeg([0.5, -0.5, -0.5]);
	assert.ok(Math.abs(tie.pitchDeg - 45) < 1e-9);
	assert.ok(Math.abs(tie.rollDeg - 135) < 1e-9);
	assert.throws(() => pitchRollDeg([NaN, 0, 0]), /must be finite/);
});

test("tiltWords boundary classification", () => {
	assert.equal(tiltWords(-9.85, -0.27, 0.985), "flat face up");
	assert.equal(tiltWords(15, 0, 0.9), "flat face up");
	assert.equal(tiltWords(-15, 15, 0.9), "flat face up");
	assert.equal(tiltWords(16, 0, 0.9), "nose up 16 deg");
	assert.equal(tiltWords(-16, 0, 0.9), "nose down 16 deg");
	assert.equal(tiltWords(134.4, 0, -0.7), "upside down");
	assert.equal(tiltWords(134.4, 0, -0.6999999), "nose up 134 deg");
	assert.equal(tiltWords(60, 60, 0.38), "on its side 60 deg");
	assert.equal(tiltWords(45, 45, 0.7), "tilted right 45 deg");
	assert.equal(tiltWords(-45, -45, 0.7), "tilted left 45 deg");
	assert.equal(tiltWords(0, 90, 0), "on its side 90 deg");
	assert.equal(tiltWords(0, -90, 0), "on its side 90 deg");
	assert.equal(tiltWords(60, 0, 0.5), "nose up 60 deg");
	assert.equal(tiltWords(0, 30, 0.8), "tilted right 30 deg");
	assert.equal(tiltWords(0, -30, 0.8), "tilted left 30 deg");
	assert.throws(() => tiltWords(NaN, 0, 0), /finite/);
});

test("windowStats variance, wrap-around and still thresholds", () => {
	const mk = (ticks, g, a) => ({ sensorTicks: ticks, gyroDps: g, accelG: a });
	const samples = [
		mk(0xffffff00, [0, 0, 0], [0, 1, 0]),
		mk(0x00000100, [0, 0, 0], [0, 1, 0]),
	];
	const stats = windowStats(samples);
	assert.equal(stats.count, 2);
	const span = (0x100 - 0xffffff00) >>> 0;
	assert.ok(Math.abs(stats.rateHz - (1 * 3_000_000) / span) < 1e-9);
	assert.equal(stats.still, true);
	const moving = windowStats([
		mk(0, [2, 0, 0], [0, 1, 0]),
		mk(1000, [2, 0, 0], [0, 1, 0]),
	]);
	assert.equal(moving.still, false);
	const noisy = windowStats([
		mk(0, [0, 0, 0], [0, 1, 0]),
		mk(1000, [0, 0, 0], [0.1, 1, 0]),
	]);
	assert.ok(noisy.accelVarianceG2 > 0.001);
	assert.equal(noisy.still, false);
	assert.throws(() => windowStats([]), /at least one sample/);
	const single = windowStats([mk(5, [0, 0, 0], [0, 1, 0])]);
	assert.equal(single.rateHz, 0);
	assert.equal(single.count, 1);
});

test("derivedAxes returns the eight contract axes", () => {
	const stats = windowStats([
		{ sensorTicks: 0, gyroDps: [1, 2, 2], accelG: [0.1, 1, 0.2] },
		{ sensorTicks: 3000, gyroDps: [1, 2, 2], accelG: [0.3, 1, 0.2] },
	]);
	const axes = derivedAxes(stats);
	assert.equal(axes.vertical_g, 1);
	assert.equal(axes.lateral_g, 0.2);
	assert.equal(axes.fore_aft_g, 0.2);
	assert.equal(axes.pitch_rate_dps, 1);
	assert.equal(axes.yaw_rate_dps, 2);
	assert.equal(axes.roll_rate_dps, 2);
	assert.equal(axes.motion_energy_g2, stats.accelVarianceG2);
	assert.equal(axes.angular_energy_dps2, 9);
});

test("RollingWindow trims by 3 MHz sensor ticks", () => {
	const win = new RollingWindow({ windowMs: 200 });
	for (let i = 0; i < 100; i++) {
		win.add({ sensorTicks: i * 12000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	}
	// 200 ms = 600000 ticks; 12000 ticks per sample = 50 intervals -> 51 samples max
	assert.equal(win.count, 51);
	const physics = win.physics();
	assert.equal(physics.count, 51);
	assert.ok(Math.abs(physics.rate_hz - 250) < 1e-9);
	assert.equal(physics.tilt, "flat face up");
	assert.equal(win.stats().still, true);
	assert.equal(computePhysics([]), null);
	assert.equal(sampleFromInput({ decoder: "dualsense-bt-simple-0x01" }), null);
	assert.equal(sampleFromInput({ audio_variant: true }), null);
	// window_ms is clamped to 20..2000 in the physics view
	const sample = { sensorTicks: 0, gyroDps: [0, 0, 0], accelG: [0, 1, 0] };
	assert.equal(computePhysics([sample], { windowMs: 5 }).window_ms, 20);
	assert.equal(computePhysics([sample], { windowMs: 5000 }).window_ms, 2000);
	assert.equal(computePhysics([sample], { windowMs: Number.NaN }).window_ms, 200);
});

test("RollingWindow ignores out-of-order timestamps without collapsing", () => {
	const win = new RollingWindow({ windowMs: 200 });
	const frame = (i) => ({ sensorTicks: i * 1000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	for (let i = 0; i < 600; i++) win.add(frame(i));
	assert.equal(win.count, 600);
	const newest = win.samples[win.samples.length - 1];
	win.add({ sensorTicks: 500, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	assert.equal(win.count, 600);
	assert.equal(win.samples[win.samples.length - 1], newest);
	assert.equal(win.samples[0].sensorTicks, 0);
	// duplicate timestamp (delta 0) is still accepted
	win.add({ sensorTicks: 599000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	assert.equal(win.count, 601);

	// forward wrap across 2^32 is accepted
	const wrapped = new RollingWindow({ windowMs: 200 });
	wrapped.add({ sensorTicks: 0xfffff000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	wrapped.add({ sensorTicks: 0x00001000, gyroDps: [0, 0, 0], accelG: [0, 1, 0] });
	assert.equal(wrapped.count, 2);
	assert.equal(wrapped.samples[1].sensorTicks, 0x00001000);
});
