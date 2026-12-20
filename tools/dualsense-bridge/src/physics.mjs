// Pure window statistics, pose classification, derived axes and rolling window.
// Formulas copied exactly from rosebutton-agent/src/pad/measure.ts and CONTRACT.md §1.

export const DEFAULT_WINDOW_MS = 200;
export const MIN_WINDOW_MS = 20;
export const MAX_WINDOW_MS = 2000;
export const SENSOR_TICKS_PER_SECOND = 3_000_000;

const STILL_GYRO_DPS = 1.0;
const STILL_ACCEL_VARIANCE_G2 = 0.001;
const TILT_DEAD_ZONE_DEG = 15;
const TILT_ON_SIDE_DEG = 60;
const TILT_UPSIDE_DOWN_UP_Y = -0.7;
const TILT_TIE_EPSILON_DEG = 1e-6;
const SOUTH_POLE_EPSILON = 1e-9;

export function clampWindow(windowMs) {
	if (windowMs === undefined || !Number.isFinite(windowMs)) return DEFAULT_WINDOW_MS;
	return Math.min(MAX_WINDOW_MS, Math.max(MIN_WINDOW_MS, Math.round(windowMs)));
}

/** Build a physics sample from a decoded input view; null for simple / audio-variant reports. */
export function sampleFromInput(input) {
	if (!input || input.audio_variant || input.decoder === "dualsense-bt-simple-0x01" || input.simple) return null;
	const f = input.fields ?? {};
	const rawGyro = input.raw?.gyro ?? [0, 0, 0];
	const rawAccel = input.raw?.accel ?? [0, 0, 0];
	const gyroDps = [
		f["gyro_x.calibrated_kernel_dps"] ?? rawGyro[0] * (2048 / 32767),
		f["gyro_y.calibrated_kernel_dps"] ?? rawGyro[1] * (2048 / 32767),
		f["gyro_z.calibrated_kernel_dps"] ?? rawGyro[2] * (2048 / 32767),
	];
	const accelG = [
		f["accel_x.calibrated_g"] ?? rawAccel[0] * (4 / 32767),
		f["accel_y.calibrated_g"] ?? rawAccel[1] * (4 / 32767),
		f["accel_z.calibrated_g"] ?? rawAccel[2] * (4 / 32767),
	];
	const sensorTicks = input.timestamp_ticks ?? f.sensor_timestamp ?? 0;
	return { transport: input.transport, sensorTicks, gyroDps, accelG };
}

export function windowStats(samples) {
	if (!Array.isArray(samples) || samples.length === 0) throw new Error("windowStats needs at least one sample");
	const n = samples.length;
	let gx = 0;
	let gy = 0;
	let gz = 0;
	let ax = 0;
	let ay = 0;
	let az = 0;
	let accelSquare = 0;
	for (const sample of samples) {
		gx += sample.gyroDps[0];
		gy += sample.gyroDps[1];
		gz += sample.gyroDps[2];
		ax += sample.accelG[0];
		ay += sample.accelG[1];
		az += sample.accelG[2];
		accelSquare += sample.accelG[0] ** 2 + sample.accelG[1] ** 2 + sample.accelG[2] ** 2;
	}
	const gyroMeanDps = [gx / n, gy / n, gz / n];
	const accelMeanG = [ax / n, ay / n, az / n];
	const accelVarianceG2 = Math.max(
		0,
		accelSquare / n - (accelMeanG[0] ** 2 + accelMeanG[1] ** 2 + accelMeanG[2] ** 2),
	);
	const first = samples[0].sensorTicks;
	const last = samples[n - 1].sensorTicks;
	const spanTicks = (last - first) >>> 0;
	const rateHz = n > 1 && spanTicks > 0 ? ((n - 1) * SENSOR_TICKS_PER_SECOND) / spanTicks : 0;
	const gyroMagnitudeDps = Math.hypot(gyroMeanDps[0], gyroMeanDps[1], gyroMeanDps[2]);
	return {
		count: n,
		rateHz,
		gyroMeanDps,
		gyroMagnitudeDps,
		accelMeanG,
		accelMagnitudeG: Math.hypot(accelMeanG[0], accelMeanG[1], accelMeanG[2]),
		accelVarianceG2,
		still: gyroMagnitudeDps < STILL_GYRO_DPS && accelVarianceG2 < STILL_ACCEL_VARIANCE_G2,
	};
}

export function pitchRollDeg(accelG) {
	const [x, y, z] = accelG;
	if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
		throw new Error("gravity vector components must be finite");
	}
	const r2d = 180 / Math.PI;
	if (y >= 0) {
		return {
			pitchDeg: Math.atan2(-z, y) * r2d,
			rollDeg: Math.atan2(x, y) * r2d,
		};
	}
	const horizontal = Math.hypot(x, z);
	if (horizontal <= SOUTH_POLE_EPSILON * Math.max(1, Math.abs(y))) {
		return { pitchDeg: -180, rollDeg: 180 };
	}
	const foldedPitch = Math.atan2(-z, -y) * r2d;
	const foldedRoll = Math.atan2(x, -y) * r2d;
	const rollDominant = Math.abs(foldedRoll) + TILT_TIE_EPSILON_DEG >= Math.abs(foldedPitch);
	const pastVertical = (folded) => (folded >= 0 ? 180 - folded : -180 - folded);
	const pitchFolded = Object.is(foldedPitch, -0) ? 0 : foldedPitch;
	const rollFolded = Object.is(foldedRoll, -0) ? 0 : foldedRoll;
	return rollDominant
		? { pitchDeg: pitchFolded, rollDeg: pastVertical(rollFolded) }
		: { pitchDeg: pastVertical(pitchFolded), rollDeg: rollFolded };
}

export function tiltWords(pitchDeg, rollDeg, upY) {
	if (!Number.isFinite(pitchDeg) || !Number.isFinite(rollDeg) || !Number.isFinite(upY)) {
		throw new Error("tilt classification needs finite pitch, roll and upY");
	}
	const angle = (value) => `${Math.round(Math.abs(value))} deg`;
	if (upY <= TILT_UPSIDE_DOWN_UP_Y) return "upside down";
	const absPitch = Math.abs(pitchDeg);
	const absRoll = Math.abs(rollDeg);
	if (absPitch <= TILT_DEAD_ZONE_DEG && absRoll <= TILT_DEAD_ZONE_DEG) return "flat face up";
	if (absRoll + TILT_TIE_EPSILON_DEG >= absPitch) {
		if (absRoll + TILT_TIE_EPSILON_DEG >= TILT_ON_SIDE_DEG) return `on its side ${angle(rollDeg)}`;
		return rollDeg >= 0 ? `tilted right ${angle(rollDeg)}` : `tilted left ${angle(rollDeg)}`;
	}
	return pitchDeg > 0 ? `nose up ${angle(pitchDeg)}` : `nose down ${angle(pitchDeg)}`;
}

export function derivedAxes(stats) {
	const [ax, ay, az] = stats.accelMeanG;
	const [gx, gy, gz] = stats.gyroMeanDps;
	return {
		vertical_g: ay,
		lateral_g: ax,
		fore_aft_g: az,
		pitch_rate_dps: gx,
		yaw_rate_dps: gy,
		roll_rate_dps: gz,
		motion_energy_g2: stats.accelVarianceG2,
		angular_energy_dps2: stats.gyroMagnitudeDps ** 2,
	};
}

/** Build the contract `physics` view for a window of samples. */
export function computePhysics(samples, { windowMs = DEFAULT_WINDOW_MS } = {}) {
	if (!Array.isArray(samples) || samples.length === 0) return null;
	const clampedWindowMs = clampWindow(windowMs);
	const stats = windowStats(samples);
	const pose = pitchRollDeg(stats.accelMeanG);
	const upY = stats.accelMagnitudeG === 0 ? 0 : stats.accelMeanG[1] / stats.accelMagnitudeG;
	return {
		window_ms: clampedWindowMs,
		count: stats.count,
		rate_hz: stats.rateHz,
		still: stats.still,
		accel_g: stats.accelMeanG,
		accel_magnitude_g: stats.accelMagnitudeG,
		accel_variance_g2: stats.accelVarianceG2,
		gyro_dps: stats.gyroMeanDps,
		gyro_magnitude_dps: stats.gyroMagnitudeDps,
		pitch_deg: pose.pitchDeg,
		roll_deg: pose.rollDeg,
		tilt: tiltWords(pose.pitchDeg, pose.rollDeg, upY),
		derived_axes: derivedAxes(stats),
	};
}

/** Rolling sample window keyed by device sensor ticks (3 MHz). */
export class RollingWindow {
	constructor({ windowMs = DEFAULT_WINDOW_MS, maxSamples = 4096 } = {}) {
		this.windowMs = clampWindow(windowMs);
		this.maxSamples = maxSamples;
		this.samples = [];
	}

	add(sample) {
		if (!sample) return;
		if (this.samples.length > 0) {
			const last = this.samples[this.samples.length - 1];
			const delta = (sample.sensorTicks - last.sensorTicks) >>> 0;
			if (delta > 0x80000000) return;
		}
		this.samples.push(sample);
		if (this.samples.length > this.maxSamples) this.samples.splice(0, this.samples.length - this.maxSamples);
		this.trim();
	}

	trim() {
		if (this.samples.length < 2) return;
		const newest = this.samples[this.samples.length - 1].sensorTicks;
		const spanLimit = Math.round(this.windowMs * 3000); // ms -> 1/3 µs ticks (3_000_000 / 1000)
		while (this.samples.length > 1) {
			const oldest = this.samples[0].sensorTicks;
			const delta = (newest - oldest) >>> 0;
			if (delta <= spanLimit) break;
			this.samples.shift();
		}
	}

	get count() {
		return this.samples.length;
	}

	stats() {
		return this.samples.length === 0 ? null : windowStats(this.samples);
	}

	physics(windowMs = this.windowMs) {
		return computePhysics(this.samples, { windowMs });
	}

	clear() {
		this.samples.length = 0;
	}
}
