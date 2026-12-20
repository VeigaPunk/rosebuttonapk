// Pure rb_spatial snapshot + one-line text + JSON-only extensions.
// Base semantics copied from rosebutton-agent src/spatial/{index.ts,geometry.ts} and src/pad/format.ts.
import {
	clampWindow,
	DEFAULT_WINDOW_MS,
	pitchRollDeg,
	SENSOR_TICKS_PER_SECOND,
	tiltWords,
	windowStats,
} from "./physics.mjs";

export { clampWindow };

export const STICK_DEADZONE = 0.2;
export const TOUCH_PANEL_WIDTH = 1920;
export const TOUCH_PANEL_HEIGHT = 1080;
export const MAX_TEXT_CHARS = 600;
export const STALE_AFTER_MS = 1000;
const MAX_YAW_INTEGRATION_TICKS = 150000;

/** Increasing atan2 angle from +X (right), i.e. counterclockwise, matching x right / y up. */
const SECTOR_DIRECTIONS = [
	"right",
	"up-right",
	"up",
	"up-left",
	"left",
	"down-left",
	"down",
	"down-right",
];

const TOUCH_ZONES = [
	["top-left", "top", "top-right"],
	["left", "center", "right"],
	["bottom-left", "bottom", "bottom-right"],
];

const cleanZero = (v) => (v === 0 ? 0 : v);

/** 8-way direction from x right / y up; deadzone 0.2 inclusive; 22.5-degree boundaries half-open. */
export function directionOf(x, y, magnitude = Math.hypot(x, y)) {
	if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(magnitude)) return "none";
	if (magnitude <= STICK_DEADZONE) return "none";
	const sector = Math.floor((Math.atan2(y, x) + Math.PI / 8) / (Math.PI / 4) + 1e-12);
	return SECTOR_DIRECTIONS[((sector % 8) + 8) % 8];
}

export function stickState(x, y) {
	const cx = cleanZero(x);
	const cy = cleanZero(y);
	if (!Number.isFinite(cx) || !Number.isFinite(cy)) return { dir: "none", magnitude: 0, x: 0, y: 0 };
	const magnitude = Math.hypot(cx, cy);
	return { dir: directionOf(cx, cy, magnitude), magnitude: Math.min(1, magnitude), x: cx, y: cy };
}

export function dpadDirection(dpad) {
	if (dpad.up && dpad.right) return "up-right";
	if (dpad.up && dpad.left) return "up-left";
	if (dpad.down && dpad.right) return "down-right";
	if (dpad.down && dpad.left) return "down-left";
	if (dpad.up) return "up";
	if (dpad.down) return "down";
	if (dpad.left) return "left";
	if (dpad.right) return "right";
	return "none";
}

/** Nav priority: d-pad, then left stick, then right stick, then none. */
export function navDirection(dpadDir, leftDir, rightDir) {
	if (dpadDir !== "none") return dpadDir;
	if (leftDir !== "none") return leftDir;
	if (rightDir !== "none") return rightDir;
	return "none";
}

/** Touch coordinates: 1920x1080 panel from the top-left, 3x3 grid clamped to 0..2. */
export function touchInfo(slot, id, rawX, rawY) {
	if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
		throw new Error("touch coordinates must be finite");
	}
	const normX = rawX / TOUCH_PANEL_WIDTH;
	const normY = rawY / TOUCH_PANEL_HEIGHT;
	const cellX = Math.min(2, Math.max(0, Math.floor((rawX * 3) / TOUCH_PANEL_WIDTH)));
	const cellY = Math.min(2, Math.max(0, Math.floor((rawY * 3) / TOUCH_PANEL_HEIGHT)));
	return {
		slot,
		id,
		raw_x: rawX,
		raw_y: rawY,
		norm_x: normX,
		norm_y: normY,
		cell_x: cellX,
		cell_y: cellY,
		zone: TOUCH_ZONES[cellY][cellX],
	};
}

/** JS fixed formatting (matches upstream src/pad/format.ts exactly). */
export function fixed(value, digits) {
	const rounded = Number(value.toFixed(digits));
	return (Object.is(rounded, -0) ? 0 : rounded).toFixed(digits);
}

export function capText(text) {
	if (text.length <= MAX_TEXT_CHARS) return text;
	let out = "";
	for (const ch of text) {
		if (out.length + ch.length > MAX_TEXT_CHARS - 1) break;
		out += ch;
	}
	return `${out}…`;
}

/** Exact rb_spatial one-line text (extensions stay JSON-only). */
export function formatSpatialText(snapshot) {
	const { pose, sticks, nav, dpad, touches, rate_hz, reports } = snapshot;
	const touchText =
		touches.length === 0
			? "touch none"
			: `touch ${touches
					.map(
						(touch) =>
							`${touch.slot}:${touch.id}@${touch.raw_x},${touch.raw_y} norm ${fixed(touch.norm_x, 3)},${fixed(touch.norm_y, 3)} cell ${touch.cell_x},${touch.cell_y} ${touch.zone}`,
					)
					.join(";")}`;
	const { left, right } = sticks;
	const line = [
		`space ${Math.round(rate_hz)} Hz, ${reports} reports`,
		`pose pitch ${fixed(pose.pitch_deg, 2)} roll ${fixed(pose.roll_deg, 2)} deg`,
		`tilt ${pose.tilt}`,
		`nav ${nav}`,
		`sticks L ${left.dir} ${fixed(left.magnitude, 2)} (${fixed(left.x, 2)},${fixed(left.y, 2)}) R ${right.dir} ${fixed(right.magnitude, 2)} (${fixed(right.x, 2)},${fixed(right.y, 2)})`,
		`dpad ${dpad}`,
		touchText,
	].join(" | ");
	return capText(line);
}

/** Simple/audio-variant frames carry no IMU or zero timestamps and must not drive spatial output. */
export function isUsableInput(input) {
	if (!input) return false;
	if (input.audio_variant || input.simple) return false;
	if (input.decoder === "dualsense-bt-simple-0x01") return false;
	const timestamp = input.timestamp_ticks ?? input.raw?.sensor_timestamp ?? 0;
	if (timestamp === 0) return false;
	return true;
}

/**
 * Keep the trailing samples whose device sensor timestamp is within windowMs (3 MHz ticks,
 * 32-bit wrap tolerant), matching Kotlin BridgeRuntime.filterSamplesByWindow / APK /spatial.
 */
export function filterSamplesByWindow(samples, windowMs = DEFAULT_WINDOW_MS) {
	if (!Array.isArray(samples) || samples.length <= 1) return Array.isArray(samples) ? samples.slice() : [];
	const clamped = clampWindow(windowMs);
	const maxTicks = clamped * 3000;
	const ordered = [];
	for (const sample of samples) {
		if (ordered.length > 0) {
			const previous = ordered[ordered.length - 1].sensorTicks;
			const delta = (sample.sensorTicks - previous) >>> 0;
			if (delta > 0x80000000) continue;
		}
		ordered.push(sample);
	}
	const newest = ordered[ordered.length - 1].sensorTicks;
	const out = [];
	for (let i = ordered.length - 1; i >= 0; i--) {
		const elapsed = (newest - ordered[i].sensorTicks) >>> 0;
		if (elapsed > maxTicks) break;
		out.push(ordered[i]);
	}
	return out.reverse();
}

/** Trapezoidal integral of calibrated gyro yaw rate (axis 1, deg/s) over sample timestamps. */
export function yawDeltaDeg(samples) {
	if (!Array.isArray(samples) || samples.length < 2) return 0;
	let yaw = 0;
	for (let i = 1; i < samples.length; i++) {
		const dtTicks = (samples[i].sensorTicks - samples[i - 1].sensorTicks) >>> 0;
		if (dtTicks === 0 || dtTicks > MAX_YAW_INTEGRATION_TICKS) continue;
		const dt = dtTicks / SENSOR_TICKS_PER_SECOND;
		yaw += 0.5 * (samples[i - 1].gyroDps[1] + samples[i].gyroDps[1]) * dt;
	}
	return cleanZero(yaw);
}

/**
 * Orientation quaternion [w, x, y, z] from legacy pose pitch/roll with zero reference yaw.
 * Convention: R = R_x(pitch) * R_z(roll), so q = q_x(pitch) (x) q_z(roll), renormalized.
 */
export function orientationQuaternion(pitchDeg, rollDeg) {
	const hp = (pitchDeg * Math.PI) / 180 / 2;
	const hr = (rollDeg * Math.PI) / 180 / 2;
	const cp = Math.cos(hp);
	const sp = Math.sin(hp);
	const cr = Math.cos(hr);
	const sr = Math.sin(hr);
	const w = cp * cr;
	const x = sp * cr;
	const y = -sp * sr;
	const z = cp * sr;
	const norm = Math.hypot(w, x, y, z);
	if (!Number.isFinite(norm) || norm === 0) return [1, 0, 0, 0];
	return [cleanZero(w / norm), cleanZero(x / norm), cleanZero(y / norm), cleanZero(z / norm)];
}

/** Age of the newest sample in milliseconds; null when empty or non-finite. */
export function sampleAgeMs(samples, nowMs) {
	if (!Array.isArray(samples) || samples.length === 0 || !Number.isFinite(nowMs)) return null;
	let newest = -Infinity;
	for (const sample of samples) {
		const timeMs = sample?.timeMs;
		if (Number.isFinite(timeMs) && timeMs > newest) newest = timeMs;
	}
	if (!Number.isFinite(newest)) return null;
	return cleanZero(nowMs - newest);
}

export function isStale(samples, nowMs, maxAgeMs = STALE_AFTER_MS) {
	const age = sampleAgeMs(samples, nowMs);
	return age != null && age > maxAgeMs;
}

/** Build the rb_spatial-compatible snapshot (additive extensions live under `extensions`). */
export function buildSnapshot(input, samples, windowMs = DEFAULT_WINDOW_MS, options = {}) {
	if (!Array.isArray(samples) || samples.length === 0 || !isUsableInput(input)) return null;
	const nowMs = options?.nowMs;
	if (nowMs != null && isStale(samples, nowMs, options.maxAgeMs ?? STALE_AFTER_MS)) return null;
	const clamped = clampWindow(windowMs);
	const stats = windowStats(samples);
	const rawPose = pitchRollDeg(stats.accelMeanG);
	const pose = { pitchDeg: cleanZero(rawPose.pitchDeg), rollDeg: cleanZero(rawPose.rollDeg) };
	const upY = stats.accelMagnitudeG === 0 ? 0 : stats.accelMeanG[1] / stats.accelMagnitudeG;
	const sticks = input.sticks ?? {};
	const left = stickState(sticks.lx ?? 0, -(sticks.ly ?? 0));
	const right = stickState(sticks.rx ?? 0, -(sticks.ry ?? 0));
	const dpad = dpadDirection(input.dpad ?? { up: false, down: false, left: false, right: false });
	const nav = navDirection(dpad, left.dir, right.dir);
	const touchList = Array.isArray(input.touch) ? input.touch.filter((t) => t && t.active !== false) : [];
	const touches = [...touchList]
		.sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
		.map((t) => touchInfo(t.slot ?? 0, t.id, t.x, t.y));
	const tiltFromFlat =
		stats.accelMagnitudeG === 0
			? 0
			: cleanZero(
					(Math.acos(Math.min(1, Math.max(-1, stats.accelMeanG[1] / stats.accelMagnitudeG))) * 180) / Math.PI,
				);
	const extensions = {
		tilt_from_flat_deg: tiltFromFlat,
		yaw_delta_deg: yawDeltaDeg(samples),
		orientation_quaternion: orientationQuaternion(pose.pitchDeg, pose.rollDeg),
		motion_magnitude_g: stats.accelMagnitudeG,
		rotation_magnitude_dps: stats.gyroMagnitudeDps,
	};
	return {
		window_ms: clamped,
		transport: input.transport,
		rate_hz: stats.rateHz,
		reports: stats.count,
		pose: {
			pitch_deg: pose.pitchDeg,
			roll_deg: pose.rollDeg,
			tilt: tiltWords(pose.pitchDeg, pose.rollDeg, upY),
		},
		nav,
		sticks: { left, right },
		dpad,
		touches,
		extensions,
	};
}

/** {ok:true,text,spatial} response object. */
export function response(snapshot) {
	return { ok: true, text: formatSpatialText(snapshot), spatial: snapshot };
}
