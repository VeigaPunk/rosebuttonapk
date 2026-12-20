// Deterministic rb_spatial -> focal/crop/zoom/nav direction mapping.
// Pure ESM, zero dependencies. Mirrors Kotlin SpatialDirection.kt byte-for-byte
// (fixed key order, IEEE-754 double arithmetic, 2-decimal rounding via floor(v*100+0.5)).

export const PAN_DEADZONE_DEG = 15;
export const PAN_MAX_DEG = 90;
export const PAN_GAIN = 0.25;
export const STICK_DEADZONE = 0.2;
export const DEFAULT_FOCAL = 0.5;
export const NAV_VALUES = Object.freeze(["next", "prev", "up", "down", "select", "none"]);
export const MODES = Object.freeze(["auto", "touch", "dualsense", "cell", "norm", "continuous"]);

const NAV_SET = new Set(NAV_VALUES);
const MODE_SET = new Set(MODES);

export class SpatialDirectionError extends Error {
	constructor(message, code = "E_ARGUMENT") {
		super(message);
		this.name = "SpatialDirectionError";
		this.code = code;
	}
}

const fail = (message) => {
	throw new SpatialDirectionError(message);
};

const cleanZero = (v) => (v === 0 ? 0 : v);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const finiteNumber = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asMap = (v) => (isObject(v) ? v : null);

export function clamp01(v) {
	if (!Number.isFinite(v)) return 0;
	return Math.max(0, Math.min(1, cleanZero(v)));
}

export function clampUnit(v) {
	if (!Number.isFinite(v)) return 0;
	return Math.max(-1, Math.min(1, cleanZero(v)));
}

/** Signed tilt normalization: 15 deg deadzone, 90 deg saturation, clamped -1..1. */
export function tiltNorm(deg) {
	if (!Number.isFinite(deg)) return 0;
	const mag = Math.min(1, Math.max(0, (Math.abs(deg) - PAN_DEADZONE_DEG) / (PAN_MAX_DEG - PAN_DEADZONE_DEG)));
	return deg < 0 ? cleanZero(-mag) : cleanZero(mag);
}

/** Focal offset from pose: roll right -> x+, nose up -> y-, upside down -> zero. */
export function panOffset(pitchDeg, rollDeg, upsideDown = false) {
	if (upsideDown) return { x: 0, y: 0 };
	return {
		x: cleanZero(tiltNorm(rollDeg) * PAN_GAIN),
		y: cleanZero(-tiltNorm(pitchDeg) * PAN_GAIN),
	};
}

const round2 = (v) => cleanZero(Math.floor(v * 100 + 0.5) / 100);
const roundInt = (v) => Math.floor(v + 0.5);
const sqrtMag = (x, y) => Math.sqrt(x * x + y * y);

const EXT_UPSIDE_DOWN_DEG = 134.42700400080568;

function poseUpsideDown(pitchDeg, rollDeg) {
	const yNeg = Math.abs(pitchDeg) > 90 || Math.abs(rollDeg) > 90;
	if (!yNeg) return false;
	const pitchRad = pitchDeg * (Math.PI / 180.0);
	const rollRad = rollDeg * (Math.PI / 180.0);
	const tanP = Math.tan(pitchRad);
	const tanR = Math.tan(rollRad);
	const cosTilt = 1 / Math.sqrt(1 + tanP * tanP + tanR * tanR);
	return cosTilt >= 0.7;
}

function isUpsideDown(pose, extensions) {
	if (pose?.tilt === "upside down") return true;
	const extTilt = finiteNumber(extensions?.tilt_from_flat_deg);
	if (extTilt !== null && extTilt >= EXT_UPSIDE_DOWN_DEG) return true;
	const pitch = finiteNumber(pose?.pitch_deg) ?? 0;
	const roll = finiteNumber(pose?.roll_deg) ?? 0;
	return poseUpsideDown(pitch, roll);
}

function mapNav(raw) {
	if (typeof raw !== "string") return null;
	const s = raw.trim().toLowerCase();
	if (NAV_SET.has(s)) return s;
	switch (s) {
		case "right":
		case "up-right":
		case "down-right":
			return "next";
		case "left":
		case "up-left":
		case "down-left":
			return "prev";
		case "up":
			return "up";
		case "down":
			return "down";
		default:
			return null;
	}
}

function dpadObjectDirection(dpad) {
	const up = dpad.up === true;
	const down = dpad.down === true;
	const left = dpad.left === true;
	const right = dpad.right === true;
	if (up && right) return "up-right";
	if (up && left) return "up-left";
	if (down && right) return "down-right";
	if (down && left) return "down-left";
	if (up) return "up";
	if (down) return "down";
	if (left) return "left";
	if (right) return "right";
	return "none";
}

export function resolveNav(snapshot) {
	const snap = asMap(snapshot) ?? {};
	if (typeof snap.nav === "string") {
		const mapped = mapNav(snap.nav);
		if (mapped !== null) return mapped;
	}
	if (typeof snap.dpad === "string") {
		const mapped = mapNav(snap.dpad);
		if (mapped !== null) return mapped;
	} else if (isObject(snap.dpad)) {
		const mapped = mapNav(dpadObjectDirection(snap.dpad));
		if (mapped !== null) return mapped;
	}
	return "none";
}

function isNonEmptyObject(v) {
	return isObject(v) && Object.keys(v).length > 0;
}

export function hasSamples(snapshot) {
	if (!isObject(snapshot)) return false;
	if (Object.keys(snapshot).length === 0) return false;
	const reports = finiteNumber(snapshot.reports);
	if (reports !== null && reports > 0) return true;
	if (isNonEmptyObject(snapshot.pose)) return true;
	if (Array.isArray(snapshot.touches) && snapshot.touches.length > 0) return true;
	if (isNonEmptyObject(snapshot.sticks)) return true;
	if (typeof snapshot.nav === "string") {
		const mapped = mapNav(snapshot.nav);
		if (mapped !== null && mapped !== "none") return true;
	}
	if (typeof snapshot.dpad === "string") {
		const mapped = mapNav(snapshot.dpad);
		if (mapped !== null && mapped !== "none") return true;
	} else if (isObject(snapshot.dpad)) {
		const mapped = mapNav(dpadObjectDirection(snapshot.dpad));
		if (mapped !== null && mapped !== "none") return true;
	}
	return false;
}

function firstTouch(touches) {
	if (!Array.isArray(touches)) return null;
	let best = null;
	let bestSlot = Infinity;
	for (let i = 0; i < touches.length; i++) {
		const t = touches[i];
		if (!isObject(t)) continue;
		const slotRaw = finiteNumber(t.slot);
		const slot = slotRaw === null ? i : slotRaw;
		if (slot < bestSlot) {
			best = t;
			bestSlot = slot;
		}
	}
	return best;
}

function cellFromNorm(nx, ny) {
	const col = Math.min(2, Math.max(0, Math.floor(clamp01(nx) * 3)));
	const row = Math.min(2, Math.max(0, Math.floor(clamp01(ny) * 3)));
	return { col, row };
}

function cellFromTouch(touch) {
	const cellX = finiteNumber(touch.cell_x);
	const cellY = finiteNumber(touch.cell_y);
	const nx = finiteNumber(touch.norm_x);
	const ny = finiteNumber(touch.norm_y);
	const derived = cellFromNorm(nx ?? 0, ny ?? 0);
	const col = cellX === null ? derived.col : Math.min(2, Math.max(0, Math.floor(cellX)));
	const row = cellY === null ? derived.row : Math.min(2, Math.max(0, Math.floor(cellY)));
	return { col, row };
}

const cellCenter = (cell) => ({
	x: cleanZero((cell.col + 0.5) / 3),
	y: cleanZero((cell.row + 0.5) / 3),
});

function stickMap(snapshot, side) {
	const sticks = asMap(snapshot?.sticks);
	return sticks ? asMap(sticks[side]) : null;
}

function stickXY(stick) {
	if (!stick) return { x: 0, y: 0 };
	const x = finiteNumber(stick.x);
	const y = finiteNumber(stick.y);
	return { x: x ?? 0, y: y ?? 0 };
}

function rightStickZoom(stick) {
	if (!stick) return 0;
	const x = finiteNumber(stick.x);
	const y = finiteNumber(stick.y);
	let mag;
	if (x !== null || y !== null) {
		mag = sqrtMag(x ?? 0, y ?? 0);
	} else {
		const m = finiteNumber(stick.magnitude);
		mag = m === null ? 0 : Math.abs(m);
	}
	mag = clamp01(mag);
	if (mag <= STICK_DEADZONE) return 0;
	return mag;
}

function normalizeMode(mode) {
	if (mode === null || mode === undefined) return "auto";
	if (typeof mode !== "string") fail("mode must be a string");
	const m = mode.trim().toLowerCase();
	if (m === "") return "auto";
	if (!MODE_SET.has(m)) fail(`unknown mode "${mode}"`);
	return m;
}

function validateTarget(value, name) {
	if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 2147483647) {
		fail(`${name} must be a positive integer`);
	}
	return value;
}

export function direction(snapshot, targetWidth, targetHeight, touch = null, mode = null) {
	const tw = validateTarget(targetWidth, "targetWidth");
	const th = validateTarget(targetHeight, "targetHeight");
	const m = normalizeMode(mode);
	if (snapshot !== null && snapshot !== undefined && !isObject(snapshot)) fail("snapshot must be an object");
	const snap = isObject(snapshot) ? snapshot : {};
	if (touch !== null && touch !== undefined && !isObject(touch)) fail("touch must be an object");
	const explicitTouch = isObject(touch) ? touch : null;
	if (m === "touch" && explicitTouch === null) fail("mode touch requires an explicit touch object");
	if (explicitTouch !== null) {
		if (finiteNumber(explicitTouch.norm_x) === null || finiteNumber(explicitTouch.norm_y) === null) {
			fail("touch norm_x and norm_y must be finite numbers");
		}
	}

	const samples = hasSamples(snap);
	const snapTouches = Array.isArray(snap.touches) ? snap.touches : [];
	const snapTouch = firstTouch(snapTouches);
	const useExplicit = m !== "dualsense" && explicitTouch !== null;

	let source;
	let baseX;
	let baseY;
	let grid = null;
	if (useExplicit) {
		source = "touch";
		const nx = clamp01(finiteNumber(explicitTouch.norm_x));
		const ny = clamp01(finiteNumber(explicitTouch.norm_y));
		const cell = cellFromNorm(nx, ny);
		grid = { col: cell.col, row: cell.row };
		if (m === "cell") {
			const center = cellCenter(cell);
			baseX = center.x;
			baseY = center.y;
		} else {
			baseX = nx;
			baseY = ny;
		}
	} else if (samples && snapTouch !== null) {
		source = "dualsense";
		const cell = cellFromTouch(snapTouch);
		grid = { col: cell.col, row: cell.row };
		if (m === "norm" || m === "continuous") {
			const nx = finiteNumber(snapTouch.norm_x);
			const ny = finiteNumber(snapTouch.norm_y);
			if (nx !== null && ny !== null) {
				baseX = clamp01(nx);
				baseY = clamp01(ny);
			} else {
				const center = cellCenter(cell);
				baseX = center.x;
				baseY = center.y;
			}
		} else {
			const center = cellCenter(cell);
			baseX = center.x;
			baseY = center.y;
		}
	} else if (samples) {
		source = "dualsense";
		baseX = DEFAULT_FOCAL;
		baseY = DEFAULT_FOCAL;
	} else {
		source = "default";
		baseX = DEFAULT_FOCAL;
		baseY = DEFAULT_FOCAL;
	}

	const pose = asMap(snap.pose);
	const pitch = finiteNumber(pose?.pitch_deg) ?? 0;
	const roll = finiteNumber(pose?.roll_deg) ?? 0;
	const upsideDown = isUpsideDown(pose, asMap(snap.extensions));
	const tiltPan = panOffset(pitch, roll, upsideDown);
	const focalX = clamp01(baseX + tiltPan.x);
	const focalY = clamp01(baseY + tiltPan.y);

	const rightZoom = rightStickZoom(stickMap(snap, "right"));
	const tp = tiltNorm(pitch);
	const tr = tiltNorm(roll);
	const tiltMag = Math.min(1, sqrtMag(tp, tr));
	const zoomMag = Math.max(rightZoom, tiltMag);
	const zoom = round2(Math.max(1, Math.min(2, 1 + zoomMag)));

	const left = stickMap(snap, "left");
	const leftXY = stickXY(left);
	const panDx = round2(clampUnit(leftXY.x));
	const panDy = round2(clampUnit(leftXY.y));
	const nav = resolveNav(snap);

	const cropW = Math.max(1, Math.min(tw, roundInt(tw / zoom)));
	const cropH = Math.max(1, Math.min(th, roundInt(th / zoom)));
	const cropX = Math.max(0, Math.min(tw - cropW, roundInt(focalX * tw - cropW / 2)));
	const cropY = Math.max(0, Math.min(th - cropH, roundInt(focalY * th - cropH / 2)));

	return {
		ok: true,
		source,
		focal: { x: cleanZero(focalX), y: cleanZero(focalY) },
		crop: { x: cropX, y: cropY, w: cropW, h: cropH },
		zoom,
		nav,
		pan: { dx: panDx, dy: panDy },
		grid: grid ? { col: grid.col, row: grid.row } : null,
		target: { width: tw, height: th },
	};
}

export function fromObject(input) {
	if (!isObject(input)) fail("input must be a JSON object");
	const target = asMap(input.target);
	if (!target) fail("input.target must be an object with width and height");
	return direction(input.snapshot ?? {}, target.width, target.height, input.touch ?? null, input.mode ?? null);
}

function parseJsonStrict(inputJson) {
	if (typeof inputJson !== "string") fail("input JSON must be a string");
	let parsed;
	try {
		parsed = JSON.parse(inputJson, (_key, value) => {
			if (typeof value === "number" && !Number.isFinite(value)) {
				throw new SpatialDirectionError("non-finite JSON number");
			}
			return value;
		});
	} catch (error) {
		if (error instanceof SpatialDirectionError) throw error;
		fail(`invalid input JSON: ${error.message}`);
	}
	return parsed;
}

export function fromJson(inputJson) {
	return fromObject(parseJsonStrict(inputJson));
}

function spatialFromResult(result) {
	return {
		focal: result.focal,
		crop: result.crop,
		zoom: result.zoom,
		nav: result.nav,
		pan: result.pan,
		grid: result.grid,
		source: result.source,
	};
}

/** §1.3 directionSpatial response envelope: {ok, spatial:{focal,crop,zoom,nav,pan,grid,source}, snapshot}. */
export function responseMap(input, snapshot = undefined) {
	if (typeof input === "string") {
		const parsed = parseJsonStrict(input);
		const result = fromObject(parsed);
		return {
			ok: true,
			spatial: spatialFromResult(result),
			snapshot: isObject(parsed.snapshot) ? parsed.snapshot : {},
		};
	}
	if (!isObject(input)) fail("responseMap input must be an object or JSON string");
	if (input.ok === true && isObject(input.focal) && isObject(input.crop)) {
		return {
			ok: true,
			spatial: spatialFromResult(input),
			snapshot: isObject(snapshot) ? snapshot : {},
		};
	}
	if ("target" in input || "snapshot" in input) {
		const result = fromObject(input);
		return {
			ok: true,
			spatial: spatialFromResult(result),
			snapshot: isObject(input.snapshot) ? input.snapshot : {},
		};
	}
	fail("responseMap requires a direction input, result, or JSON string");
}
