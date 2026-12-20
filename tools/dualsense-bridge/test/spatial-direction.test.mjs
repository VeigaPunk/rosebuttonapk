import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	MODES,
	NAV_VALUES,
	PAN_DEADZONE_DEG,
	PAN_GAIN,
	PAN_MAX_DEG,
	SpatialDirectionError,
	clamp01,
	direction,
	fromJson,
	fromObject,
	hasSamples,
	panOffset,
	resolveNav,
	responseMap,
	tiltNorm,
} from "../src/spatial-direction.mjs";
import { FIXTURES_DIR, REPO_ROOT, runCli, scratchDir } from "./helpers.mjs";

const FIXTURE_DIR = path.join(FIXTURES_DIR, "spatial-direction");

function loadFixtures() {
	return fs
		.readdirSync(FIXTURE_DIR)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => {
			const file = path.join(FIXTURE_DIR, name);
			return { file: name, data: JSON.parse(fs.readFileSync(file, "utf8")) };
		});
}

test("golden fixtures match JS output exactly (key order and numbers)", () => {
	const fixtures = loadFixtures();
	assert.ok(fixtures.length >= 8, `expected at least 8 fixtures, got ${fixtures.length}`);
	for (const { file, data } of fixtures) {
		const { input, expected, expected_response } = data;
		assert.ok(input && input.target, `${file}: input.target`);
		assert.ok(expected && expected_response, `${file}: expected blocks`);

		const direct = direction(
			input.snapshot ?? {},
			input.target.width,
			input.target.height,
			input.touch ?? null,
			input.mode ?? null,
		);
		assert.equal(JSON.stringify(direct), JSON.stringify(expected), `${file}: direct key order/values`);
		assert.equal(JSON.stringify(direct), data.expected_json, `${file}: expected_json bytes`);
		assert.deepEqual(direct, expected, `${file}: direct deep equal`);

		const viaObject = fromObject(input);
		assert.equal(JSON.stringify(viaObject), JSON.stringify(expected), `${file}: fromObject`);
		const viaJson = fromJson(JSON.stringify(input));
		assert.equal(JSON.stringify(viaJson), JSON.stringify(expected), `${file}: fromJson`);

		const response = responseMap(input);
		assert.equal(JSON.stringify(response), JSON.stringify(expected_response), `${file}: responseMap(input)`);
		assert.equal(JSON.stringify(response), data.expected_response_json, `${file}: expected_response_json bytes`);
		const responseJson = responseMap(JSON.stringify(input));
		assert.equal(JSON.stringify(responseJson), JSON.stringify(expected_response), `${file}: responseMap(json)`);
		const responseWrapped = responseMap(direct, input.snapshot ?? {});
		assert.equal(JSON.stringify(responseWrapped), JSON.stringify(expected_response), `${file}: responseMap(result, snapshot)`);
		assert.deepEqual(Object.keys(response.spatial), [
			"focal",
			"crop",
			"zoom",
			"nav",
			"pan",
			"grid",
			"source",
		]);
	}
});

test("fixtures cover pose/tilt, sticks, nav, touch, targets and zoom bounds", () => {
	const fixtures = loadFixtures();
	const sources = new Set();
	const navs = new Set();
	const targets = new Set();
	const zooms = new Set();
	let sawGrid = false;
	let sawNullGrid = false;
	for (const { data } of fixtures) {
		const out = data.expected;
		sources.add(out.source);
		navs.add(out.nav);
		targets.add(`${out.target.width}x${out.target.height}`);
		zooms.add(out.zoom);
		if (out.grid === null) sawNullGrid = true;
		else sawGrid = true;
	}
	assert.deepEqual([...sources].sort(), ["default", "dualsense", "touch"]);
	assert.ok(navs.has("next") && navs.has("up") && navs.has("none"));
	assert.ok(targets.has("3840x2160") && targets.has("1080x1920") && targets.has("1080x1080") && targets.has("3000x3000"));
	assert.ok(zooms.has(1) && zooms.has(2), "zoom lower and upper bounds represented");
	assert.ok(sawGrid && sawNullGrid, "grid present and null represented");
});

test("clamp bounds for touch, focal, crop and tilt", () => {
	const low = direction({}, 100, 100, { norm_x: -2, norm_y: -0.1 });
	assert.deepEqual(low.focal, { x: 0, y: 0 });
	assert.deepEqual(low.grid, { col: 0, row: 0 });
	assert.equal(low.source, "touch");
	const high = direction({}, 100, 100, { norm_x: 2, norm_y: 1.5 });
	assert.deepEqual(high.focal, { x: 1, y: 1 });
	assert.deepEqual(high.grid, { col: 2, row: 2 });
	for (const out of [low, high]) {
		assert.ok(out.crop.x >= 0 && out.crop.y >= 0);
		assert.ok(out.crop.x + out.crop.w <= 100 && out.crop.y + out.crop.h <= 100);
	}

	assert.equal(clamp01(NaN), 0);
	assert.equal(clamp01(-1), 0);
	assert.equal(clamp01(2), 1);
	assert.equal(tiltNorm(PAN_DEADZONE_DEG), 0);
	assert.equal(tiltNorm(-PAN_DEADZONE_DEG), 0);
	assert.equal(tiltNorm(PAN_DEADZONE_DEG + 1), 1 / (PAN_MAX_DEG - PAN_DEADZONE_DEG));
	assert.equal(tiltNorm(PAN_MAX_DEG), 1);
	assert.equal(tiltNorm(-PAN_MAX_DEG), -1);
	assert.equal(tiltNorm(135), 1);
	assert.equal(tiltNorm(-135), -1);
	assert.equal(tiltNorm(NaN), 0);
	assert.deepEqual(panOffset(60, 60, true), { x: 0, y: 0 });
	assert.deepEqual(panOffset(90, 90, false), { x: PAN_GAIN, y: -PAN_GAIN });
});

test("source precedence and touch fallback", () => {
	const snapshot = {
		pose: { pitch_deg: 0, roll_deg: 0, tilt: "flat face up" },
		nav: "none",
		sticks: {
			left: { dir: "none", magnitude: 0, x: 0, y: 0 },
			right: { dir: "none", magnitude: 0, x: 0, y: 0 },
		},
		dpad: "none",
		touches: [],
	};
	assert.equal(direction(snapshot, 100, 100).source, "dualsense");
	assert.equal(direction({}, 100, 100).source, "default");
	assert.equal(direction({}, 100, 100, { norm_x: 0.5, norm_y: 0.5 }).source, "touch");
	assert.equal(direction(snapshot, 100, 100, { norm_x: 0.25, norm_y: 0.25 }).source, "touch");
	assert.equal(direction(snapshot, 100, 100, { norm_x: 0.25, norm_y: 0.25 }, "dualsense").source, "dualsense");
	assert.deepEqual(direction(snapshot, 100, 100, { norm_x: 0.25, norm_y: 0.25 }, "dualsense").focal, {
		x: 0.5,
		y: 0.5,
	});
	assert.equal(direction(snapshot, 100, 100, { norm_x: 0.25, norm_y: 0.25 }).focal.x, 0.25);
	assert.equal(hasSamples({}), false);
	assert.equal(hasSamples({ pose: {} }), false);
	assert.equal(hasSamples({ pose: { pitch_deg: 0, roll_deg: 0 } }), true);
	assert.equal(hasSamples({ touches: [{ slot: 0, norm_x: 0.5, norm_y: 0.5 }] }), true);
});

test("zoom clamps and rounds to 2 decimals", () => {
	const snapshotWithRight = (x, y) => ({
		sticks: {
			left: { dir: "none", magnitude: 0, x: 0, y: 0 },
			right: { dir: "x", magnitude: Math.min(1, Math.hypot(x, y)), x, y },
		},
	});
	assert.equal(direction(snapshotWithRight(0.2, 0), 100, 100).zoom, 1, "deadzone inclusive");
	assert.equal(direction(snapshotWithRight(0.3, 0), 100, 100).zoom, 1.3);
	assert.equal(direction(snapshotWithRight(0.333, 0), 100, 100).zoom, 1.33);
	assert.equal(direction(snapshotWithRight(1, 1), 100, 100).zoom, 2);
	const huge = {
		pose: { pitch_deg: 180, roll_deg: 180, tilt: "upside down" },
		sticks: { right: { x: 99, y: 99 } },
	};
	assert.equal(direction(huge, 100, 100).zoom, 2);
});

test("target aspect/crop bounds across 16:9, 9:16, 1:1 and square", () => {
	const targets = [
		[3840, 2160],
		[1920, 1080],
		[640, 360],
		[1080, 1920],
		[3000, 3000],
		[1080, 1080],
	];
	const snapshot = {
		pose: { pitch_deg: 60, roll_deg: -45, tilt: "tilted left 45 deg" },
		nav: "next",
		sticks: {
			left: { dir: "right", magnitude: 1, x: 1, y: 0 },
			right: { dir: "up", magnitude: 0.75, x: 0, y: 0.75 },
		},
		dpad: "none",
		touches: [],
	};
	for (const [width, height] of targets) {
		const out = direction(snapshot, width, height);
		assert.equal(out.target.width, width);
		assert.equal(out.target.height, height);
		assert.ok(Number.isInteger(out.crop.x) && Number.isInteger(out.crop.y));
		assert.ok(Number.isInteger(out.crop.w) && Number.isInteger(out.crop.h));
		assert.ok(out.crop.w >= 1 && out.crop.w <= width);
		assert.ok(out.crop.h >= 1 && out.crop.h <= height);
		assert.ok(out.crop.x >= 0 && out.crop.x + out.crop.w <= width);
		assert.ok(out.crop.y >= 0 && out.crop.y + out.crop.h <= height);
		assert.ok(out.zoom >= 1 && out.zoom <= 2);
		const cropAspect = out.crop.w / out.crop.h;
		const targetAspect = width / height;
		assert.ok(Math.abs(cropAspect - targetAspect) / targetAspect < 0.02, `${width}x${height} aspect`);
	}
});

test("nav vocabulary, dpad fallback and mode validation", () => {
	for (const nav of NAV_VALUES) {
		assert.equal(resolveNav({ nav }), nav, `nav ${nav}`);
	}
	assert.equal(resolveNav({ nav: "right" }), "next");
	assert.equal(resolveNav({ nav: "left" }), "prev");
	assert.equal(resolveNav({ nav: "up-left" }), "prev");
	assert.equal(resolveNav({ nav: "down-right" }), "next");
	assert.equal(resolveNav({ dpad: "up" }), "up");
	assert.equal(resolveNav({ dpad: { up: true, left: true } }), "prev");
	assert.equal(resolveNav({ dpad: { down: true } }), "down");
	assert.equal(resolveNav({ dpad: { up: false, down: false, left: false, right: false } }), "none");

	assert.deepEqual(direction({}, 100, 100, { norm_x: 0.1, norm_y: 0.9 }, "cell").focal, {
		x: 1 / 6,
		y: 5 / 6,
	});
	assert.deepEqual(direction({}, 100, 100, { norm_x: 0.1, norm_y: 0.9 }, "norm").focal, {
		x: 0.1,
		y: 0.9,
	});
	assert.throws(
		() => direction({}, 100, 100, null, "touch"),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => direction({}, 100, 100, null, "bogus"),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => direction({}, 0, 100),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => direction({}, 100, -1),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => direction({}, 100.5, 100),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => direction({}, 100, 100, { norm_x: NaN, norm_y: 0.5 }),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => fromJson("{not json"),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.ok(MODES.includes("auto"));
});

test("crop clamps at zoom on non-square targets and multi-touch picks lowest slot", () => {
	const snapshot = {
		sticks: {
			left: { dir: "none", magnitude: 0, x: 0, y: 0 },
			right: { dir: "up-right", magnitude: 1, x: 1, y: 1 },
		},
	};
	for (const [width, height] of [
		[1920, 1080],
		[1080, 1920],
	]) {
		for (const [nx, ny] of [
			[0, 0],
			[1, 0],
			[0, 1],
			[1, 1],
		]) {
			const out = direction(snapshot, width, height, { norm_x: nx, norm_y: ny });
			assert.equal(out.zoom, 2);
			assert.ok(out.crop.x >= 0 && out.crop.x + out.crop.w <= width);
			assert.ok(out.crop.y >= 0 && out.crop.y + out.crop.h <= height);
			assert.equal(out.crop.x, nx === 0 ? 0 : width - out.crop.w);
			assert.equal(out.crop.y, ny === 0 ? 0 : height - out.crop.h);
		}
	}

	const multi = direction(
		{
			touches: [
				{ slot: 2, norm_x: 0.9, norm_y: 0.9, cell_x: 2, cell_y: 2 },
				{ slot: 0, norm_x: 0.1, norm_y: 0.2, cell_x: 0, cell_y: 0 },
				{ slot: 1, norm_x: 0.5, norm_y: 0.5, cell_x: 1, cell_y: 1 },
			],
		},
		100,
		100,
	);
	assert.deepEqual(multi.grid, { col: 0, row: 0 });
	assert.deepEqual(multi.focal, { x: 1 / 6, y: 1 / 6 });
});

test("mode canonicalization, touch mode, cell snapshot, dpad object and strict JSON", () => {
	const snapshot = {
		touches: [{ slot: 0, norm_x: 0.1, norm_y: 0.9, cell_x: 0, cell_y: 2 }],
		dpad: { up: true, right: true },
	};
	const auto = direction(snapshot, 100, 100);
	assert.equal(auto.source, "dualsense");
	assert.deepEqual(auto.focal, { x: 1 / 6, y: 5 / 6 });
	assert.equal(auto.nav, "next");
	assert.deepEqual(direction(snapshot, 100, 100, null, "continuous").focal, { x: 0.1, y: 0.9 });
	assert.deepEqual(direction(snapshot, 100, 100, null, " CELL ").focal, { x: 1 / 6, y: 5 / 6 });
	assert.deepEqual(direction(snapshot, 100, 100, null, "").focal, { x: 1 / 6, y: 5 / 6 });
	const touchMode = direction({}, 100, 100, { norm_x: 0.25, norm_y: 0.75 }, "touch");
	assert.equal(touchMode.source, "touch");
	assert.deepEqual(touchMode.focal, { x: 0.25, y: 0.75 });
	const dpadOnly = direction({ dpad: { up: true, right: true } }, 100, 100);
	assert.equal(dpadOnly.source, "dualsense");
	assert.equal(dpadOnly.nav, "next");
	assert.throws(
		() => fromJson('{"target":{"width":100.5,"height":100}}'),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	assert.throws(
		() => fromJson('{"target":{"width":100,"height":100},"snapshot":{"pose":{"pitch_deg":1e400}}}'),
		(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
	);
	const canonical = JSON.stringify(
		responseMap('{"snapshot":{"pose":{"pitch_deg":0.0,"roll_deg":0.0},"reports":50.0},"target":{"width":100,"height":100}}'),
	);
	assert.ok(canonical.includes('"pitch_deg":0'));
	assert.ok(canonical.includes('"reports":50'));
});

test("upside-down pole is corroborated by extension and pose geometry", () => {
	const spelling = direction({ pose: { pitch_deg: -180, roll_deg: 180, tilt: "Upside Down" } }, 100, 100);
	assert.deepEqual(spelling.focal, { x: 0.5, y: 0.5 });
	const geom = direction(
		{ pose: { pitch_deg: -146.98, roll_deg: 20.56 }, extensions: { tilt_from_flat_deg: 143.13 } },
		100,
		100,
	);
	assert.deepEqual(geom.focal, { x: 0.5, y: 0.5 });
	const upright = direction({ pose: { pitch_deg: 120, roll_deg: 0 } }, 100, 100);
	assert.ok(upright.focal.y < 0.5, "120/0 has |pitch| > 90 but cosTilt < 0.7 so pan stays active");
	const extBelow = direction({ pose: { pitch_deg: 60, roll_deg: 0 }, extensions: { tilt_from_flat_deg: 134.4 } }, 100, 100);
	assert.ok(Math.abs(extBelow.focal.y - 0.35) < 1e-12);
	const extAt = direction({ pose: { pitch_deg: 60, roll_deg: 0 }, extensions: { tilt_from_flat_deg: 134.43 } }, 100, 100);
	assert.deepEqual(extAt.focal, { x: 0.5, y: 0.5 });
});

test("ECMAScript trim parity for U+001C..U+001F, FEFF and Unicode spaces", () => {
	for (const ch of ["\u001c", "\u001d", "\u001e", "\u001f"]) {
		const out = direction({ nav: `${ch}next` }, 100, 100);
		assert.equal(out.nav, "none");
		assert.equal(out.source, "default");
		assert.throws(
			() => direction({}, 100, 100, { norm_x: 0.2, norm_y: 0.8 }, `${ch}cell`),
			(error) => error instanceof SpatialDirectionError && error.code === "E_ARGUMENT",
		);
	}
	const feffNav = direction({ nav: "\ufeffnext" }, 100, 100);
	assert.equal(feffNav.nav, "next");
	assert.equal(feffNav.source, "dualsense");
	const feffCell = direction({}, 100, 100, { norm_x: 0.2, norm_y: 0.8 }, "\ufeffcell");
	assert.equal(feffCell.source, "touch");
	assert.deepEqual(feffCell.focal, { x: 1 / 6, y: 5 / 6 });
	for (const ws of ["\u00a0", "\u2028", "\u2029", "\u3000"]) {
		const out = direction({ nav: `${ws}NEXT${ws}` }, 100, 100);
		assert.equal(out.nav, "next");
		const modeOut = direction({}, 100, 100, { norm_x: 0.2, norm_y: 0.8 }, `${ws}CELL${ws}`);
		assert.equal(modeOut.source, "touch");
		assert.deepEqual(modeOut.focal, { x: 1 / 6, y: 5 / 6 });
	}
});

test("subnormal numbers stringify as ECMAScript shortest decimals", () => {
	const ks = [1, 2, 10, 12, 14, 16, 18, 20];
	const expected = ["5e-324", "1e-323", "5e-323", "6e-323", "7e-323", "8e-323", "9e-323", "1e-322"];
	for (let i = 0; i < ks.length; i++) {
		assert.equal(JSON.stringify(Number.MIN_VALUE * ks[i]), expected[i], `MIN_VALUE*${ks[i]}`);
	}
	const out = direction({}, 100, 100, { norm_x: 5e-324, norm_y: 1e-323 });
	assert.equal(JSON.stringify(out.focal), '{"x":5e-324,"y":1e-323}');
	assert.equal(JSON.stringify(out).includes('"x":5e-324'), true);
	assert.equal(JSON.stringify(out).includes('"y":1e-323'), true);
});

test("randomized parity corpus matches JS output exactly", () => {
	const corpus = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "random", "cases.json"), "utf8"));
	assert.equal(corpus.schema, "rosebutton.spatial-direction.random.v1");
	assert.equal(corpus.count, 1500);
	assert.equal(corpus.cases.length, 1500, `expected 1500 cases, got ${corpus.cases.length}`);
	for (let i = 0; i < corpus.cases.length; i++) {
		const { input, expected_json, expected_response_json } = corpus.cases[i];
		const inputJson = JSON.stringify(input);
		assert.equal(JSON.stringify(fromJson(inputJson)), expected_json, `case ${i} expected_json`);
		assert.equal(JSON.stringify(responseMap(inputJson)), expected_response_json, `case ${i} expected_response_json`);
	}
});

test("DirectionPlan.kt provider tables stay in sync with tools/sync-direction.mjs", () => {
	const syncSource = fs.readFileSync(path.join(REPO_ROOT, "tools", "sync-direction.mjs"), "utf8");
	const planSource = fs.readFileSync(
		path.join(REPO_ROOT, "app", "src", "main", "java", "dev", "rosebutton", "apk", "bridge", "DirectionPlan.kt"),
		"utf8",
	);
	const slice = (source, startMarker, endMarker, label) => {
		const start = source.indexOf(startMarker);
		assert.ok(start >= 0, `${label}: missing ${startMarker}`);
		const end = source.indexOf(endMarker, start + startMarker.length);
		assert.ok(end >= 0, `${label}: missing ${endMarker}`);
		return source.slice(start, end);
	};
	const idsFrom = (block, pattern) => [...block.matchAll(pattern)].map((m) => m[1]);
	const tiersFrom = (block, pattern) => {
		const out = {};
		for (const m of block.matchAll(pattern)) out[m[1]] = Number(m[2]);
		return out;
	};

	const jsImage = slice(syncSource, "const IMAGE_MODELS = [", "const IMAGE_TIER", "sync IMAGE_MODELS");
	const jsVideo = slice(syncSource, "const VIDEO_MODELS = [", "const VIDEO_TIER", "sync VIDEO_MODELS");
	const jsImageTier = slice(syncSource, "const IMAGE_TIER =", "// Video:", "sync IMAGE_TIER");
	const jsVideoTier = slice(syncSource, "const VIDEO_TIER =", "class DirectionError", "sync VIDEO_TIER");
	const ktImage = slice(
		planSource,
		"private val IMAGE_MODELS = listOf(",
		"private val IMAGE_TIER",
		"DirectionPlan IMAGE_MODELS",
	);
	const ktVideo = slice(
		planSource,
		"private val VIDEO_MODELS = listOf(",
		"private val VIDEO_TIER",
		"DirectionPlan VIDEO_MODELS",
	);
	const ktImageTier = slice(
		planSource,
		"private val IMAGE_TIER =",
		"private val VIDEO_MODELS",
		"DirectionPlan IMAGE_TIER",
	);
	const ktVideoTier = slice(planSource, "private val VIDEO_TIER =", "fun parse(", "DirectionPlan VIDEO_TIER");

	const stringsFrom = (text) => [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
	const jsImages = [...jsImage.matchAll(/\{\s*id:\s*"([^"]+)",\s*pairs:\s*(\{[^}]*\})\s*\}/g)].map((m) => {
		const pairs = {};
		for (const pm of m[2].matchAll(/"([^"]+)"\s*:\s*\[([^\]]*)\]/g)) pairs[pm[1]] = stringsFrom(pm[2]);
		return { id: m[1], pairs };
	});
	const jsVideos = [
		...jsVideo.matchAll(
			/\{\s*id:\s*"([^"]+)",\s*ratios:\s*\[([^\]]*)\],\s*resolutions:\s*\[([^\]]*)\]\s*\}/g,
		),
	].map((m) => ({ id: m[1], ratios: stringsFrom(m[2]), resolutions: stringsFrom(m[3]) }));
	const extractCalls = (block, name) => {
		const out = [];
		let index = 0;
		while ((index = block.indexOf(`${name}(`, index)) >= 0) {
			let depth = 0;
			let inString = false;
			let i = index + name.length;
			for (; i < block.length; i++) {
				const ch = block[i];
				if (inString) {
					if (ch === "\\") i++;
					else if (ch === '"') inString = false;
					continue;
				}
				if (ch === '"') inString = true;
				else if (ch === "(") depth++;
				else if (ch === ")") {
					depth--;
					if (depth === 0) {
						i++;
						break;
					}
				}
			}
			out.push(block.slice(index + name.length + 1, i - 1));
			index = i;
		}
		return out;
	};
	const ktImages = extractCalls(ktImage, "ImageModel").map((args) => {
		const id = stringsFrom(args)[0];
		const pairs = {};
		for (const pm of args.matchAll(/"([^"]+)"\s+to\s+listOf\(([^)]*)\)/g)) pairs[pm[1]] = stringsFrom(pm[2]);
		return { id, pairs };
	});
	const ktVideos = extractCalls(ktVideo, "VideoModel").map((args) => {
		const id = stringsFrom(args)[0];
		const lists = [...args.matchAll(/listOf\(([^)]*)\)/g)].map((m) => stringsFrom(m[1]));
		return { id, ratios: lists[0] ?? [], resolutions: lists[1] ?? [] };
	});
	assert.equal(jsImages.length, 10);
	assert.equal(jsVideos.length, 10);
	assert.deepEqual(ktImages, jsImages);
	assert.deepEqual(ktVideos, jsVideos);
	assert.equal(idsFrom(jsImage, /id:\s*"([^"]+)"/g).join(","), "gpt-image-2,seedream-5.0-flash,seedream-5.0,seedream-5.5,gpt-image-2.6-flare,gpt-image-2.6-sunburst,seedream-5.0-pro,nano-banana-3,nano-banana-2,nano-banana-2-lite");
	assert.equal(idsFrom(jsVideo, /id:\s*"([^"]+)"/g).join(","), "magi-2,happywan,happywan-prime,doubao-seedance-2-5-flash-261115,doubao-seedance-2-5-260628,doubao-seedance-2-6-261215,wan-2.7,wan3.0-video,wan3.0-video-prime,kling-4.5-preview");
	assert.match(planSource, /const val AUDIO_MODEL = "elevenlabs-music-v2"/);
	assert.match(syncSource, /const AUDIO_MODEL = "elevenlabs-music-v2"/);

	const jsImageTiers = tiersFrom(jsImageTier, /"([^"]+)"\s*:\s*(\d+)/g);
	const jsVideoTiers = tiersFrom(jsVideoTier, /"([^"]+)"\s*:\s*(\d+)/g);
	const ktImageTiers = tiersFrom(ktImageTier, /"([^"]+)"\s+to\s+(\d+)/g);
	const ktVideoTiers = tiersFrom(ktVideoTier, /"([^"]+)"\s+to\s+(\d+)/g);
	assert.deepEqual(ktImageTiers, jsImageTiers);
	assert.deepEqual(ktVideoTiers, jsVideoTiers);
	assert.deepEqual(Object.keys(ktImageTiers), Object.keys(jsImageTiers));
	assert.deepEqual(Object.keys(ktVideoTiers), Object.keys(jsVideoTiers));
	assert.deepEqual(jsImageTiers, { "1K": 1024, "1.5K": 1536, "2K": 2048, "3K": 3072, "4K": 4096, "8K": 8192 });
	assert.deepEqual(jsVideoTiers, { "480p": 480, "720p": 720, "1080p": 1080, "4K": 2160 });
});

test("CLI spatial-direction reads stdin and files with --json", () => {
	const fixtures = loadFixtures();
	const first = fixtures[0];
	const inputText = JSON.stringify(first.data.input);

	const stdinRun = runCli(["spatial-direction", "--json"], { input: inputText });
	assert.equal(stdinRun.status, 0, stdinRun.stderr);
	assert.deepEqual(JSON.parse(stdinRun.stdout), first.data.expected);

	const stdinDash = runCli(["spatial-direction", "-", "--json"], { input: inputText });
	assert.equal(stdinDash.status, 0, stdinDash.stderr);
	assert.deepEqual(JSON.parse(stdinDash.stdout), first.data.expected);

	const dir = scratchDir("direction-cli-");
	const inputFile = path.join(dir, "input.json");
	fs.writeFileSync(inputFile, inputText);
	const fileRun = runCli(["spatial-direction", inputFile, "--json"]);
	assert.equal(fileRun.status, 0, fileRun.stderr);
	assert.deepEqual(JSON.parse(fileRun.stdout), first.data.expected);

	const flagRun = runCli(["spatial-direction", "--input", `@${inputFile}`, "--json"]);
	assert.equal(flagRun.status, 0, flagRun.stderr);
	assert.deepEqual(JSON.parse(flagRun.stdout), first.data.expected);

	const human = runCli(["spatial-direction", inputFile]);
	assert.equal(human.status, 0, human.stderr);
	assert.match(human.stdout, /source=dualsense focal=0\.5999941813383406,0\.44999385743786835/);
	assert.match(human.stdout, /crop=980,227,2648,1490 zoom=1\.45/);

	const bad = runCli(["spatial-direction", "--json"], { input: JSON.stringify({ target: { width: 0, height: 1 } }) });
	assert.equal(bad.status, 1);
	const badBody = JSON.parse(bad.stdout);
	assert.equal(badBody.ok, false);
	assert.equal(badBody.code, "E_ARGUMENT");

	const usage = runCli(["spatial-direction", inputFile, "--input", inputFile, "--json"]);
	assert.equal(usage.status, 2);
});
