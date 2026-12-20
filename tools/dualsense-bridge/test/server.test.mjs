import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { createBridgeContext, startBridgeServer } from "../src/server.mjs";
import { BridgeState } from "../src/state.mjs";
import { simulateCorrelation } from "../src/correlate.mjs";
import { buildBtFullWireFromUsb, fromHex, parseCalibration, parseFixtureText, toHex } from "../src/reports.mjs";
import { fixture, scratchDir } from "./helpers.mjs";

const AFT_STUB = { installed: true, state: "inactive", version: "0.1.0" };
const REST_WIRE = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];

async function withServer(options, fn) {
	const started = await startBridgeServer({
		port: 0,
		host: "127.0.0.1",
		device: "off",
		aft: AFT_STUB,
		...options,
	});
	try {
		return await fn(started);
	} finally {
		await started.close();
	}
}

test("health, state, components endpoints with fixture replay", async () => {
	await withServer({ fixture: fixture("rest.hex") }, async ({ url }) => {
		const health = await (await fetch(`${url}/health`)).json();
		assert.deepEqual(health, {
			ok: true,
			bridge: "rosebutton-dualsense-bridge",
			version: "0.1.0",
			hardware: { connected: false, path: null, transport: "usb" },
			fixture: true,
			aft: { installed: true, state: "inactive" },
		});
		const stateRes = await fetch(`${url}/state`);
		assert.equal(stateRes.status, 200);
		const state = await stateRes.json();
		assert.equal(state.schema, "rosebutton.bridge.v1");
		assert.equal(state.input.decoder, "dualsense-usb-0x01");
		assert.ok(Math.abs(state.physics.pitch_deg - -9.854) < 0.01);
		assert.equal(state.physics.tilt, "flat face up");
		assert.equal(state.touchpad.click, false);
		assert.deepEqual(state.touchpad.contacts, []);
		assert.equal(state.force.valid_flags.flag0, 0);
		assert.equal(state.profile.name, "android");
		// The merged repo ships profiles/android.toml (3 profiles); the server loads it when present.
		assert.equal(state.profile.profiles, 3);
		assert.equal(state.profile.active, 0);
		assert.equal(state.profile.buttons, 21);
		assert.equal(state.correlation, null);
		assert.equal(state.host_state, null);
		assert.equal(state.components.length, 6);
		assert.deepEqual(
			state.components.map((c) => c.id),
			["motion", "force", "audio", "touchpad", "commands", "profile"],
		);
		for (const c of state.components) {
			assert.ok(Array.isArray(c.provides) && c.provides.length > 0);
			assert.ok(Array.isArray(c.replaces) && c.replaces.length > 0);
			assert.equal(typeof c.available, "boolean");
		}
		const comps = await (await fetch(`${url}/components`)).json();
		assert.equal(comps.ok, true);
		assert.equal(comps.components.length, 6);
	});
});

test("POST /command text and JSON bodies, state update, invalid commands", async () => {
	await withServer({}, async ({ url }) => {
		const res = await fetch(`${url}/command`, {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: "rumble 200 120 100",
		});
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.ok, true);
		assert.equal(body.command.name, "rumble");
		assert.equal(body.wire_hex.length, 96);
		assert.equal(body.wire_bt_hex.length, 156);
		assert.deepEqual(body.state.force.motors, { left: 200, right: 120 });
		assert.equal(body.state.force.valid_flags.flag0, 2);
		assert.equal(body.state.force.valid_flags.flag2, 4);
		assert.equal(body.state.schema, "rosebutton.bridge.v1");

		const res2 = await fetch(`${url}/command`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ command: "lightbar 255 140 0" }),
		});
		const body2 = await res2.json();
		assert.equal(body2.ok, true);
		assert.deepEqual(body2.state.force.lightbar, { red: 255, green: 140, blue: 0 });
		assert.equal(body2.state.force.valid_flags.flag1, 4);
		assert.equal(body2.state.force.valid_flags.flag2, 6);

		const bad = await fetch(`${url}/command`, { method: "POST", body: "bogus" });
		const badBody = await bad.json();
		assert.equal(badBody.ok, false);
		assert.equal(badBody.code, "E_UNKNOWN");
		assert.equal(badBody.state.force.motors.left, 200);

		const badJson = await fetch(`${url}/command`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not json",
		});
		assert.equal(badJson.status, 400);
		const state = await (await fetch(`${url}/state`)).json();
		assert.equal(state.force.motors.left, 200);
	});
});

test("POST /frame raw hex and JSON payloads, CRC and vendor checks", async () => {
	await withServer({}, async ({ url }) => {
		const raw = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: toHex(REST_WIRE),
		});
		assert.equal(raw.status, 200);
		const rawBody = await raw.json();
		assert.equal(rawBody.ok, true);
		assert.equal(rawBody.input.decoder, "dualsense-usb-0x01");
		assert.equal(rawBody.physics.count, 1);
		assert.ok(Math.abs(rawBody.physics.pitch_deg - -9.85) < 1);
		assert.equal(rawBody.physics.tilt, "flat face up");

		const jsonRes = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ reportId: 1, payload: toHex(REST_WIRE.subarray(1)), vendorId: 0x054c, productId: 0x0ce6 }),
		});
		const jsonBody = await jsonRes.json();
		assert.equal(jsonBody.ok, true);
		assert.equal(jsonBody.input.decoder, "dualsense-usb-0x01");

		const btWire = buildBtFullWireFromUsb(REST_WIRE, { btHeader: 0x10 });
		const btRes = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ reportId: 0x31, payload: toHex(btWire.subarray(1)) }),
		});
		const btBody = await btRes.json();
		assert.equal(btBody.ok, true);
		assert.equal(btBody.input.decoder, "dualsense-bt-0x31");
		assert.equal(btBody.input.transport, "bt");

		const badCrc = new Uint8Array(btWire);
		badCrc[20] ^= 0x01;
		const badCrcRes = await fetch(`${url}/frame`, {
			method: "POST",
			body: toHex(badCrc),
		});
		assert.equal(badCrcRes.status, 400);
		const badCrcBody = await badCrcRes.json();
		assert.equal(badCrcBody.ok, false);
		assert.match(badCrcBody.message, /CRC mismatch/);

		const badVendor = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ reportId: 1, payload: toHex(REST_WIRE.subarray(1)), vendorId: 0x1234 }),
		});
		assert.equal(badVendor.status, 400);
		const badVendorBody = await badVendor.json();
		assert.equal(badVendorBody.code, "E_VENDOR");

		const badHex = await fetch(`${url}/frame`, { method: "POST", body: "zz" });
		assert.equal(badHex.status, 400);

		// JSON payload lengths must match exact 9/63-byte (0x01) or 77-byte (0x31) framing,
		// same as raw wire hex and the Android decoder; rejected frames leave state untouched.
		const beforeInvalid = await (await fetch(`${url}/state`)).json();
		for (const [reportId, length] of [[1, 10], [1, 62], [1, 64], [0x31, 76], [0x31, 78]]) {
			const payload = "00".repeat(length);
			const res = await fetch(`${url}/frame`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ reportId, payload }),
			});
			assert.equal(res.status, 400, `JSON reportId=${reportId} length=${length}`);
			const body = await res.json();
			assert.equal(body.ok, false);
			assert.equal(body.code, "E_FRAME");
			const rawWire = `${reportId.toString(16).padStart(2, "0")}${payload}`;
			const rawRes = await fetch(`${url}/frame`, { method: "POST", headers: { "content-type": "text/plain" }, body: rawWire });
			assert.equal(rawRes.status, 400, `raw reportId=${reportId} length=${length}`);
		}
		const afterInvalid = await (await fetch(`${url}/state`)).json();
		assert.equal(afterInvalid.physics?.count ?? null, beforeInvalid.physics?.count ?? null);
		assert.deepEqual(afterInvalid.input, beforeInvalid.input);
	});
});

test("POST /calibration rebuilds the window from raw frames under the new calibration", () => {
	const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const zeroCal = parseCalibration(fromHex(`05${"00".repeat(40)}`, "calibration"));
	const realCal = parseCalibration(fromHex(calHex, "calibration"));
	const changed = new BridgeState({ calibration: zeroCal });
	changed.ingestWire(wires[0]);
	changed.setCalibration(fromHex(calHex, "calibration"));
	changed.ingestWire(wires[1]);
	const fresh = new BridgeState({ calibration: realCal });
	fresh.ingestWire(wires[0]);
	fresh.ingestWire(wires[1]);
	assert.equal(changed.physics.count, 2);
	assert.ok(Math.abs(changed.physics.pitch_deg - fresh.physics.pitch_deg) < 1e-12, `${changed.physics.pitch_deg} != ${fresh.physics.pitch_deg}`);
	assert.ok(Math.abs(changed.physics.roll_deg - fresh.physics.roll_deg) < 1e-12, `${changed.physics.roll_deg} != ${fresh.physics.roll_deg}`);
	assert.ok(Math.abs(changed.physics.accel_g[1] - fresh.physics.accel_g[1]) < 1e-12);
});

test("BridgeState skips zero-tick samples, expires raw frames, and refreshes input on calibration", () => {
	const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const zeroCal = parseCalibration(fromHex(`05${"00".repeat(40)}`, "calibration"));
	const realCal = parseCalibration(fromHex(calHex, "calibration"));
	const zeroWire = Uint8Array.from(wires[0]);
	zeroWire.fill(0, 28, 32);
	const state = new BridgeState({ calibration: realCal });
	for (let i = 0; i < 5; i++) state.ingestWire(wires[i]);
	const before = state.physics;
	assert.equal(before.count, 5);
	const zeroResult = state.ingestWire(zeroWire);
	assert.equal(zeroResult.input.timestamp_ticks, 0);
	assert.equal(state.physics.count, 5);
	assert.equal(state.physics.rate_hz, before.rate_hz);
	assert.deepEqual(state.physics.accel_g, before.accel_g);

	// Calibration replay refreshes the exposed input under the new calibration.
	const changed = new BridgeState({ calibration: zeroCal });
	changed.ingestWire(wires[0]);
	changed.setCalibration(fromHex(calHex, "calibration"));
	const fresh = new BridgeState({ calibration: realCal });
	fresh.ingestWire(wires[0]);
	assert.deepEqual(changed.snapshot().input, fresh.snapshot().input);
	assert.equal(changed.physics.count, 1);
	assert.ok(Math.abs(changed.physics.pitch_deg - fresh.physics.pitch_deg) < 1e-12);

	// Raw frames older than the 30 s TTL are pruned and not replayed.
	const ttlState = new BridgeState({ calibration: zeroCal });
	ttlState.ingestWire(wires[0]);
	ttlState.ingestWire(wires[1]);
	assert.equal(ttlState.rawFrames.length, 2);
	ttlState.rawFrames[0].atMs = Date.now() - 30_001;
	ttlState.setCalibration(fromHex(calHex, "calibration"));
	const freshTwo = new BridgeState({ calibration: realCal });
	freshTwo.ingestWire(wires[1]);
	assert.equal(ttlState.rawFrames.length, 1);
	assert.equal(ttlState.physics.count, 1);
	assert.deepEqual(ttlState.snapshot().input, freshTwo.snapshot().input);
});

test("BridgeState skips simple, audio-variant and zero-timestamp frames without polluting state", () => {
	const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const state = new BridgeState({ calibration: parseCalibration(fromHex(calHex, "calibration")) });
	for (let i = 0; i < 5; i++) state.ingestWire(wires[i]);
	const before = state.snapshot().physics;
	assert.equal(state.rawFrames.length, 5);
	assert.equal(state.window.count, 5);

	const simple = state.ingestWire(fromHex("01808080800800000000", "simple"));
	assert.equal(simple.input.decoder, "dualsense-bt-simple-0x01");
	assert.equal(simple.input.simple, true);
	assert.deepEqual(state.snapshot().physics, before);
	assert.equal(state.rawFrames.length, 5);

	const audio = state.ingestWire(buildBtFullWireFromUsb(wires[0], { btHeader: 0x02 }));
	assert.equal(audio.input.audio_variant, true);
	assert.deepEqual(state.snapshot().physics, before);
	assert.equal(state.rawFrames.length, 5);

	const zeroWire = Uint8Array.from(wires[1]);
	zeroWire.fill(0, 28, 32);
	const zero = state.ingestWire(zeroWire);
	assert.equal(zero.input.timestamp_ticks, 0);
	assert.deepEqual(state.snapshot().physics, before);
	assert.equal(state.rawFrames.length, 5);
	assert.equal(state.window.count, 5);
});

test("BridgeState calibration replay rebuilds only usable frames and refreshes input", () => {
	const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const zeroCalBytes = fromHex(`05${"00".repeat(40)}`, "calibration");
	const realCalBytes = fromHex(calHex, "calibration");
	const simpleWire = fromHex("01808080800800000000", "simple");
	const audioWire = buildBtFullWireFromUsb(wires[0], { btHeader: 0x02 });
	const zeroWire = Uint8Array.from(wires[2]);
	zeroWire.fill(0, 28, 32);

	const state = new BridgeState({ calibration: parseCalibration(zeroCalBytes) });
	state.ingestWire(wires[0]);
	state.ingestWire(simpleWire);
	state.ingestWire(wires[1]);
	state.ingestWire(audioWire);
	state.ingestWire(zeroWire);
	assert.equal(state.window.count, 2);
	assert.equal(state.rawFrames.length, 2);
	assert.equal(state.input.timestamp_ticks, 0);

	state.setCalibration(realCalBytes);
	const fresh = new BridgeState({ calibration: parseCalibration(realCalBytes) });
	fresh.ingestWire(wires[0]);
	fresh.ingestWire(wires[1]);
	assert.equal(state.window.count, 2);
	assert.equal(state.rawFrames.length, 2);
	assert.equal(state.input.fields.calibration_applied, true);
	assert.notEqual(state.input.timestamp_ticks, 0);
	assert.deepEqual(state.snapshot().physics, fresh.snapshot().physics);
	assert.deepEqual(state.snapshot().input, fresh.snapshot().input);
});

test("BridgeState out-of-order ingestWire does not collapse the rolling window", () => {
	const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
	const wires = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex");
	const state = new BridgeState({ calibration: parseCalibration(fromHex(calHex, "calibration")) });
	for (const wire of wires) state.ingestWire(wire);
	const before = state.snapshot().physics;
	assert.equal(state.window.count, 50);
	const older = state.ingestWire(wires[10]);
	assert.ok(older.input);
	assert.equal(state.window.count, 50);
	assert.deepEqual(state.snapshot().physics, before);
	assert.equal(state.rawFrames.length, 51);
});

test("POST /calibration and GET/POST /correlation", async () => {
	await withServer({}, async ({ url }) => {
		const calHex = fs.readFileSync(fixture("calibration.hex"), "utf8").trim();
		const okRes = await fetch(`${url}/calibration`, { method: "POST", body: calHex });
		assert.equal(okRes.status, 200);
		assert.deepEqual(await okRes.json(), { ok: true });
		const badRes = await fetch(`${url}/calibration`, { method: "POST", body: "00" });
		assert.equal(badRes.status, 400);
		assert.equal((await badRes.json()).ok, false);

		const none = await fetch(`${url}/correlation`);
		assert.equal(await none.json(), null);
		const report = simulateCorrelation({ left: 200, right: 120, cycles: 1, on_ms: 100, off_ms: 100 });
		const post = await fetch(`${url}/correlation`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(report),
		});
		assert.equal(post.status, 200);
		const posted = await post.json();
		assert.equal(posted.schema, "rosebutton.correlation.v1");
		const got = await (await fetch(`${url}/correlation`)).json();
		assert.deepEqual(got, report);
		const state = await (await fetch(`${url}/state`)).json();
		assert.equal(state.correlation.schema, "rosebutton.correlation.v1");
	});
});

test("GET /stream SSE emits state events on updates", async () => {
	await withServer({ fixture: fixture("rest.hex") }, async ({ url }) => {
		const controller = new AbortController();
		const res = await fetch(`${url}/stream`, { signal: controller.signal });
		assert.equal(res.status, 200);
		assert.match(res.headers.get("content-type"), /text\/event-stream/);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		const readEvent = async () => {
			for (;;) {
				const idx = buffer.indexOf("\n\n");
				if (idx !== -1) {
					const block = buffer.slice(0, idx);
					buffer = buffer.slice(idx + 2);
					const lines = block.split("\n");
					const event = lines.find((l) => l.startsWith("event: "))?.slice(7);
					const data = lines.find((l) => l.startsWith("data: "))?.slice(6);
					if (event && data) return { event, data: JSON.parse(data) };
				}
				const { value, done } = await reader.read();
				if (done) throw new Error("stream ended");
				buffer += decoder.decode(value, { stream: true });
			}
		};
		const first = await readEvent();
		assert.equal(first.event, "state");
		assert.equal(first.data.schema, "rosebutton.bridge.v1");
		assert.equal(first.data.force.motors.left, 0);
		await fetch(`${url}/command`, { method: "POST", body: "rumble 77 88 50" });
		let updated = null;
		for (let i = 0; i < 5 && !updated; i++) {
			const ev = await readEvent();
			if (ev.data.force.motors.left === 77) updated = ev.data;
		}
		assert.ok(updated);
		assert.equal(updated.force.motors.right, 88);
		controller.abort();
		await reader.cancel().catch(() => {});
	});
});

test("bearer token auth and loopback CORS", async () => {
	const dir = scratchDir("token-");
	const tokenFile = path.join(dir, "token");
	fs.writeFileSync(tokenFile, "secret-token\n");
	await withServer({ tokenFile }, async ({ url }) => {
		const noAuth = await fetch(`${url}/health`);
		assert.equal(noAuth.status, 401);
		const noAuthBody = await noAuth.json();
		assert.equal(noAuthBody.code, "E_UNAUTHORIZED");
		const headerAuth = await fetch(`${url}/health`, { headers: { Authorization: "Bearer secret-token" } });
		assert.equal(headerAuth.status, 200);
		const queryAuth = await fetch(`${url}/health?token=secret-token`);
		assert.equal(queryAuth.status, 200);
		const wrong = await fetch(`${url}/health`, { headers: { Authorization: "Bearer nope" } });
		assert.equal(wrong.status, 401);

		const preflight = await fetch(`${url}/command`, {
			method: "OPTIONS",
			headers: {
				Origin: "http://127.0.0.1:3000",
				"Access-Control-Request-Method": "POST",
				"Access-Control-Request-Headers": "content-type",
			},
		});
		assert.equal(preflight.status, 204);
		assert.equal(preflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:3000");
		assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
		const loop = await fetch(`${url}/health`, {
			headers: { Origin: "http://localhost:5173", Authorization: "Bearer secret-token" },
		});
		assert.equal(loop.headers.get("access-control-allow-origin"), "http://localhost:5173");
		const evil = await fetch(`${url}/health`, {
			headers: { Origin: "http://evil.example", Authorization: "Bearer secret-token" },
		});
		assert.equal(evil.headers.get("access-control-allow-origin"), null);
		const ipv6 = await fetch(`${url}/health`, {
			headers: { Origin: "http://[::1]:3000", Authorization: "Bearer secret-token" },
		});
		assert.equal(ipv6.headers.get("access-control-allow-origin"), "http://[::1]:3000");
	});
});

test("non-loopback origins cannot POST mutations; IPv6 loopback origin accepted", async () => {
	await withServer({}, async ({ url }) => {
		const evilPost = await fetch(`${url}/command`, {
			method: "POST",
			headers: { Origin: "http://evil.example", "content-type": "text/plain" },
			body: "rumble 1 2 3",
		});
		assert.equal(evilPost.status, 403);
		const evilBody = await evilPost.json();
		assert.equal(evilBody.code, "E_ORIGIN");
		const state = await (await fetch(`${url}/state`)).json();
		assert.equal(state.force.motors.left, 0);
		const ipv6Preflight = await fetch(`${url}/command`, {
			method: "OPTIONS",
			headers: { Origin: "http://[::1]:3000", "Access-Control-Request-Method": "POST" },
		});
		assert.equal(ipv6Preflight.status, 204);
		assert.equal(ipv6Preflight.headers.get("access-control-allow-origin"), "http://[::1]:3000");
	});
});

test("BT simple fixture transport and live write failures", async () => {
	const dir = scratchDir("simple-fixture-");
	const file = path.join(dir, "simple.hex");
	fs.writeFileSync(file, "01808080800800000000\n");
	await withServer({ fixture: file }, async ({ url, context }) => {
		const health = await (await fetch(`${url}/health`)).json();
		assert.equal(health.hardware.transport, "bt");
		const state = await (await fetch(`${url}/state`)).json();
		assert.equal(state.input.decoder, "dualsense-bt-simple-0x01");
		context.device = { path: "/dev/null", transport: "usb" };
		const res = await fetch(`${url}/command`, { method: "POST", body: "rumble 5 6 7" });
		assert.equal(res.status, 502);
		const body = await res.json();
		assert.equal(body.ok, false);
		assert.equal(body.code, "E_SEND");
		assert.match(body.message, /non-Sony/);
	});
});

test("audio component availability follows aft status and frame JSON validates ids", async () => {
	await withServer({ aft: { installed: false, state: "missing" } }, async ({ url }) => {
		const comps = await (await fetch(`${url}/components`)).json();
		const audio = comps.components.find((c) => c.id === "audio");
		assert.equal(audio.available, false);
	});
	await withServer({}, async ({ url }) => {
		const badHexVendor = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ hex: toHex(REST_WIRE), vendorId: 0x1234 }),
		});
		assert.equal(badHexVendor.status, 400);
		assert.equal((await badHexVendor.json()).code, "E_VENDOR");
		const badProduct = await fetch(`${url}/frame`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ reportId: 1, payload: toHex(REST_WIRE.subarray(1)), productId: 0x05c4 }),
		});
		assert.equal(badProduct.status, 400);
		assert.equal((await badProduct.json()).code, "E_PRODUCT");
	});
});

test("server refuses non-loopback hosts and 404s unknown paths", async () => {
	assert.throws(() => createBridgeContext({ host: "0.0.0.0", device: "off", aft: AFT_STUB }), /loopback-only/);
	await assert.rejects(
		startBridgeServer({ host: "192.168.1.10", port: 0, device: "off", aft: AFT_STUB }),
		/loopback-only/,
	);
	await withServer({}, async ({ url }) => {
		const res = await fetch(`${url}/nope`);
		assert.equal(res.status, 404);
		const body = await res.json();
		assert.equal(body.ok, false);
		const method = await fetch(`${url}/state`, { method: "POST", body: "x" });
		assert.equal(method.status, 405);
	});
});
