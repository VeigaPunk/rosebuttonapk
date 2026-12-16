// Loopback HTTP bridge server: 127.0.0.1:5189 endpoints /health /state /components /command
// /frame /calibration /correlation /stream (SSE), optional bearer token, loopback CORS.
import * as http from "node:http";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
	DEFAULT_CALIBRATION_PATH,
	fromHex,
	loadCalibrationFile,
	parseCalibration,
	PID_DUALSENSE,
	PID_DUALSENSE_EDGE,
	SONY_VENDOR_ID,
	toHex,
} from "./reports.mjs";
import { BridgeState, BRIDGE_VERSION, listComponents } from "./state.mjs";
import { defaultProfile, parseProfileToml, profileSummary } from "./profile.mjs";
import {
	discoverSonyDevices,
	FixtureReplay,
	LiveHidrawReader,
	readFeature05,
	verifySonyDevicePath,
	writeOutputFrame,
} from "./hid.mjs";
import { aftStatus } from "./aft.mjs";

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export function isLoopbackHost(host) {
	if (typeof host !== "string") return false;
	return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export function isLoopbackOrigin(origin) {
	if (typeof origin !== "string" || origin === "") return false;
	try {
		const url = new URL(origin);
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		return isLoopbackHost(url.hostname.replace(/^\[|\]$/g, ""));
	} catch {
		return false;
	}
}

function applyCors(req, res) {
	const origin = req.headers.origin;
	if (isLoopbackOrigin(origin)) {
		res.setHeader("Access-Control-Allow-Origin", origin);
		res.setHeader("Vary", "Origin");
		res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
		res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
		res.setHeader("Access-Control-Max-Age", "600");
	}
}

function sendJson(res, status, body) {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(text),
	});
	res.end(text);
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				const error = new Error("request body too large");
				error.statusCode = 413;
				error.code = "E_TOO_LARGE";
				req.removeAllListeners("data");
				req.resume();
				reject(error);
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

function parseReportId(value) {
	if (typeof value === "number" && Number.isInteger(value)) return value;
	if (typeof value === "string") {
		const s = value.trim();
		if (/^0x[0-9a-fA-F]+$/.test(s)) return Number.parseInt(s, 16);
		if (/^\d+$/.test(s)) return Number(s);
		if (/^[0-9a-fA-F]+$/.test(s)) return Number.parseInt(s, 16);
	}
	return null;
}

function loadOptionalProfile(options) {
	const profilePath =
		options.profilePath ?? fileURLToPath(new URL("../../../profiles/android.toml", import.meta.url));
	if (options.profile && typeof options.profile === "object") return options.profile;
	if (fs.existsSync(profilePath)) {
		try {
			const parsed = parseProfileToml(fs.readFileSync(profilePath, "utf8"));
			if (parsed.ok) return parsed.profile;
		} catch {
			// fall back to defaults
		}
	}
	return defaultProfile();
}

export function createBridgeContext(options = {}) {
	const host = options.host ?? "127.0.0.1";
	if (!isLoopbackHost(host)) {
		throw new Error(`bridge server is loopback-only; refusing host "${host}"`);
	}
	let token = null;
	if (options.tokenFile) {
		token = fs.readFileSync(options.tokenFile, "utf8").trim();
		if (token === "") throw new Error(`token file ${options.tokenFile} is empty`);
	} else if (options.token) {
		token = String(options.token);
	}

	let calibration = null;
	if (options.calibration) {
		if (typeof options.calibration === "string") {
			const text = options.calibration.startsWith("@")
				? fs.readFileSync(options.calibration.slice(1), "utf8")
				: options.calibration;
			calibration = parseCalibration(fromHex(text.trim(), "calibration"));
		} else {
			calibration = parseCalibration(options.calibration);
		}
	} else {
		try {
			if (fs.existsSync(DEFAULT_CALIBRATION_PATH)) calibration = loadCalibrationFile(DEFAULT_CALIBRATION_PATH);
		} catch {
			calibration = null;
		}
	}

	const profile = loadOptionalProfile(options);
	const aft = options.aft ?? aftStatus({ aftBin: options.aftBin });
	const state = new BridgeState({
		windowMs: options.windowMs ?? 200,
		calibration,
		profile,
		audioAvailable: Boolean(aft.installed),
	});

	let fixtureReplay = null;
	if (options.fixture) {
		fixtureReplay = new FixtureReplay(options.fixture);
		for (const wire of fixtureReplay.all()) {
			try {
				state.ingestWire(wire);
			} catch {
				// ignore malformed fixture lines during eager replay
			}
		}
	}

	let device = null;
	let liveReader = null;
	let calibrationError = null;
	const deviceOption = options.device === undefined ? "auto" : options.device;
	if (!fixtureReplay && deviceOption && deviceOption !== "off" && deviceOption !== "none" && deviceOption !== false) {
		if (deviceOption === "auto") {
			const devices = discoverSonyDevices();
			if (devices.length > 0) device = devices[0];
		} else {
			const identity = verifySonyDevicePath(deviceOption);
			device = { path: deviceOption, ...identity };
		}
		if (device) {
			try {
				const feature = readFeature05(device.path);
				state.calibration = parseCalibration(feature);
			} catch (error) {
				calibrationError = error.message;
			}
			try {
				liveReader = new LiveHidrawReader(device.path, {
					onFrame: (wire) => {
						try {
							state.ingestWire(wire, { productId: device.productId });
						} catch {
							// ignore malformed live frames
						}
					},
					onError: () => {},
				});
				liveReader.start();
			} catch (error) {
				calibrationError = calibrationError ?? error.message;
				liveReader = null;
			}
		}
	}

	const firstFixtureWire = fixtureReplay?.all()[0];
	const fixtureTransport = firstFixtureWire
		? firstFixtureWire.length === 10 || firstFixtureWire[0] === 0x31
			? "bt"
			: "usb"
		: null;
	const hardware = {
		connected: Boolean(device),
		path: device?.path ?? null,
		transport: device?.transport ?? fixtureTransport,
	};

	return {
		host,
		state,
		token,
		fixture: Boolean(fixtureReplay),
		fixtureReplay,
		device,
		liveReader,
		hardware,
		aft: { installed: Boolean(aft.installed), state: aft.state ?? null, version: aft.version ?? null },
		calibrationError,
		sseClients: new Set(),
	};
}

function authOk(req, url, token) {
	if (!token) return true;
	const auth = req.headers.authorization;
	if (typeof auth === "string" && auth.startsWith("Bearer ")) {
		if (auth.slice("Bearer ".length) === token) return true;
	}
	const q = url.searchParams.get("token");
	return q === token;
}

async function handleRequest(context, req, res) {
	applyCors(req, res);
	if (req.method === "OPTIONS") {
		res.writeHead(204);
		res.end();
		return;
	}
	const hostHeader = req.headers.host ?? `${context.host}`;
	let url;
	try {
		url = new URL(req.url ?? "/", `http://${hostHeader}`);
	} catch {
		sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "invalid request URL" });
		return;
	}
	if (!authOk(req, url, context.token)) {
		res.setHeader("WWW-Authenticate", 'Bearer realm="rosebutton-dualsense-bridge"');
		sendJson(res, 401, { ok: false, code: "E_UNAUTHORIZED", message: "unauthorized" });
		return;
	}
	const pathname = url.pathname;
	const { state } = context;
	const requestOrigin = req.headers.origin;
	if (requestOrigin && !isLoopbackOrigin(requestOrigin) && req.method !== "GET") {
		return sendJson(res, 403, {
			ok: false,
			code: "E_ORIGIN",
			message: "cross-origin requests are only allowed from loopback origins",
		});
	}

	if (pathname === "/health") {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		return sendJson(res, 200, {
			ok: true,
			bridge: "rosebutton-dualsense-bridge",
			version: BRIDGE_VERSION,
			hardware: context.hardware,
			fixture: context.fixture,
			aft: { installed: context.aft.installed, state: context.aft.state },
		});
	}

	if (pathname === "/state") {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		return sendJson(res, 200, state.snapshot());
	}

	if (pathname === "/components") {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		return sendJson(res, 200, { ok: true, components: state.components() });
	}

	if (pathname === "/command") {
		if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		const raw = (await readBody(req)).toString("utf8");
		let command;
		const contentType = String(req.headers["content-type"] ?? "");
		if (contentType.includes("application/json") || raw.trim().startsWith("{")) {
			let parsed;
			try {
				parsed = JSON.parse(raw);
			} catch {
				return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "invalid JSON body" });
			}
			if (typeof parsed === "string") command = parsed;
			else if (parsed && typeof parsed.command === "string") command = parsed.command;
			else return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "JSON body must contain a string command" });
		} else {
			command = raw;
		}
		const result = state.applyCommand(command);
		if (result.ok && context.device) {
			try {
				writeOutputFrame(context.device.path, fromHex(result.wire_hex, "wire_hex"));
			} catch (error) {
				return sendJson(res, 502, {
					...result,
					ok: false,
					code: "E_SEND",
					message: error.message,
					write_error: error.message,
					state: state.snapshot(),
				});
			}
		}
		return sendJson(res, 200, { ...result, state: state.snapshot() });
	}

	if (pathname === "/frame") {
		if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		const raw = (await readBody(req)).toString("utf8").trim();
		if (raw === "") return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "empty frame body" });
		try {
			const contentType = String(req.headers["content-type"] ?? "");
			if (contentType.includes("application/json") || raw.startsWith("{")) {
				const body = JSON.parse(raw);
				if (body && typeof body === "object") {
					if (body.vendorId !== undefined && Number(body.vendorId) !== SONY_VENDOR_ID) {
						return sendJson(res, 400, { ok: false, code: "E_VENDOR", message: "only Sony 054c DualSense frames are accepted" });
					}
					if (
						body.productId !== undefined &&
						Number(body.productId) !== PID_DUALSENSE &&
						Number(body.productId) !== PID_DUALSENSE_EDGE
					) {
						return sendJson(res, 400, { ok: false, code: "E_PRODUCT", message: "productId must be 0x0ce6 or 0x0df2" });
					}
					if (body.hex && body.payload === undefined) {
						const result = state.ingestWire(fromHex(body.hex, "frame"), {
							productId: body.productId !== undefined ? Number(body.productId) : undefined,
						});
						return sendJson(res, 200, { ok: true, ...result });
					}
					const reportId = parseReportId(body.reportId);
					if (reportId === null) return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "missing or invalid reportId" });
					if (typeof body.payload !== "string") return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "payload must be a hex string" });
					const productId = body.productId !== undefined ? Number(body.productId) : PID_DUALSENSE;
					const result = state.ingestReport(reportId, fromHex(body.payload, "payload"), { productId });
					return sendJson(res, 200, { ok: true, ...result });
				}
				return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "invalid frame JSON" });
			}
			const line = raw
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean)[0];
			const result = state.ingestWire(fromHex(line, "frame"));
			return sendJson(res, 200, { ok: true, ...result });
		} catch (error) {
			return sendJson(res, 400, { ok: false, code: "E_FRAME", message: error.message });
		}
	}

	if (pathname === "/calibration") {
		if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		const raw = (await readBody(req)).toString("utf8").trim();
		try {
			let hex = raw;
			if (raw.startsWith("{")) {
				const body = JSON.parse(raw);
				hex = body.hex ?? body.calibration;
			}
			if (typeof hex !== "string") throw new Error("calibration body must be hex");
			state.setCalibration(fromHex(hex, "calibration"));
			return sendJson(res, 200, { ok: true });
		} catch (error) {
			return sendJson(res, 400, { ok: false, code: "E_CALIBRATION", message: error.message });
		}
	}

	if (pathname === "/correlation") {
		if (req.method === "GET") {
			return sendJson(res, 200, state.correlation);
		}
		if (req.method === "POST") {
			const raw = (await readBody(req)).toString("utf8").trim();
			try {
				const report = JSON.parse(raw);
				if (!report || typeof report !== "object" || Array.isArray(report)) {
					return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: "correlation report must be a JSON object" });
				}
				state.setCorrelation(report);
				return sendJson(res, 200, report);
			} catch (error) {
				return sendJson(res, 400, { ok: false, code: "E_SYNTAX", message: `invalid correlation JSON: ${error.message}` });
			}
		}
		return sendJson(res, 405, { ok: false, error: "method not allowed" });
	}

	if (pathname === "/stream") {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		});
		res.write(`event: state\ndata: ${JSON.stringify(state.snapshot())}\n\n`);
		const listener = () => {
			try {
				res.write(`event: state\ndata: ${JSON.stringify(state.snapshot())}\n\n`);
			} catch {
				// client disconnected
			}
		};
		const unsubscribe = state.onUpdate(listener);
		const heartbeat = setInterval(() => {
			try {
				res.write(": ping\n\n");
			} catch {
				// ignore
			}
		}, 15000);
		heartbeat.unref?.();
		const client = { res, heartbeat, unsubscribe };
		context.sseClients.add(client);
		const cleanup = () => {
			unsubscribe();
			clearInterval(heartbeat);
			context.sseClients.delete(client);
		};
		req.on("close", cleanup);
		res.on("close", cleanup);
		return;
	}

	return sendJson(res, 404, { ok: false, error: "not found" });
}

export function createBridgeServer(options = {}) {
	const context = createBridgeContext(options);
	const server = http.createServer((req, res) => {
		handleRequest(context, req, res).catch((error) => {
			if (!res.headersSent) {
				sendJson(res, error.statusCode ?? 500, {
					ok: false,
					code: error.code ?? "E_INTERNAL",
					message: error.message,
				});
			} else {
				try {
					res.end();
				} catch {
					// ignore
				}
			}
		});
	});
	return { server, context };
}

export function startBridgeServer(options = {}) {
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 5189;
	if (!isLoopbackHost(host)) {
		return Promise.reject(new Error(`bridge server is loopback-only; refusing host "${host}"`));
	}
	const { server, context } = createBridgeServer(options);
	return new Promise((resolve, reject) => {
		const onError = (error) => reject(error);
		server.once("error", onError);
		server.listen(port, host, () => {
			server.off("error", onError);
			const address = server.address();
			const actualPort = typeof address === "object" && address ? address.port : port;
			const urlHost = host === "::1" ? "[::1]" : host;
			const close = () =>
				new Promise((res) => {
					context.liveReader?.stop();
					for (const client of [...context.sseClients]) {
						clearInterval(client.heartbeat);
						client.unsubscribe();
						try {
							client.res.end();
						} catch {
							// ignore
						}
					}
					context.sseClients.clear();
					server.close(() => res());
					server.closeAllConnections?.();
				});
			resolve({
				server,
				context,
				host,
				port: actualPort,
				url: `http://${urlHost}:${actualPort}`,
				close,
			});
		});
	});
}

export { profileSummary, listComponents, toHex };
