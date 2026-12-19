#!/usr/bin/env node
// rosebutton-dualsense-bridge — host CLI for the DualSense integration bridge.
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
	DEFAULT_CALIBRATION_PATH,
	calibrationFromSpec,
	decodeInputWire,
	fromHex,
	loadCalibrationFile,
	parseFixtureText,
} from "../src/reports.mjs";
import { computePhysics, sampleFromInput } from "../src/physics.mjs";
import { buildSnapshot, clampWindow, filterSamplesByWindow, isUsableInput, response as spatialResponse } from "../src/spatial.mjs";
import { fromJson as spatialDirectionFromJson } from "../src/spatial-direction.mjs";
import { ForceState, parseOutputReport as parseOut } from "../src/force.mjs";
import { parseProfileToml, profileCheckSummary } from "../src/profile.mjs";
import { measureCorrelate } from "../src/correlate.mjs";
import { aftStatus } from "../src/aft.mjs";
import { startBridgeServer } from "../src/server.mjs";
import { writeOutputFrame } from "../src/hid.mjs";

const VERSION = "0.1.0";

const USAGE = `rosebutton-dualsense-bridge ${VERSION}

Usage:
  rosebutton-dualsense-bridge parse-input <hex|@file> [--calibration <hex|@file>] [--json]
  rosebutton-dualsense-bridge spatial --input <file|@hex> [--calibration <file>] [--window-ms N] [--json]
  rosebutton-dualsense-bridge spatial-direction [<file|->] [--input <file|->] [--json]
  rosebutton-dualsense-bridge parse-output <hex> [--json]
  rosebutton-dualsense-bridge command "<line>" [--json] [--send --device PATH]
  rosebutton-dualsense-bridge profile check <toml> [--json]
  rosebutton-dualsense-bridge serve [--port 5189] [--host 127.0.0.1] [--device auto|PATH]
                                    [--fixture FILE] [--token-file PATH] [--calibration <hex|@file>]
                                    [--profile <toml>]
  rosebutton-dualsense-bridge measure correlate --left N --right N --cycles N --on-ms N --off-ms N
                                    [--device auto|PATH] [--pre-ms N] [--post-ms N]
                                    [--audio <media>] [--reports <hexfile>] [--simulate] [--json]
  rosebutton-dualsense-bridge aft status [--json]
`;

class UsageError extends Error {}

function parseArgs(args, { flags = [], values = [] } = {}) {
	const flagSet = new Set(flags);
	const valueSet = new Set(values);
	const out = { positional: [], flags: {}, values: {} };
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			out.positional.push(...args.slice(i + 1));
			break;
		}
		if (arg.startsWith("--")) {
			const eq = arg.indexOf("=");
			const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
			if (flagSet.has(name)) {
				if (eq !== -1) throw new UsageError(`flag --${name} does not take a value`);
				out.flags[name] = true;
			} else if (valueSet.has(name)) {
				let value;
				if (eq !== -1) value = arg.slice(eq + 1);
				else {
					value = args[i + 1];
					if (value === undefined) throw new UsageError(`missing value for --${name}`);
					i++;
				}
				out.values[name] = value;
			} else {
				throw new UsageError(`unknown flag --${name}`);
			}
		} else {
			out.positional.push(arg);
		}
	}
	return out;
}

function printJson(value) {
	process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function readSpecText(spec) {
	if (spec.startsWith("@")) return fs.readFileSync(spec.slice(1), "utf8").trim();
	return spec.trim();
}

function defaultCalibration() {
	try {
		if (fs.existsSync(DEFAULT_CALIBRATION_PATH)) return loadCalibrationFile(DEFAULT_CALIBRATION_PATH);
	} catch {
		// no default calibration available
	}
	return null;
}

function formatPhysicsText(physics) {
	if (!physics) return "physics: none";
	return (
		`physics: count=${physics.count} rate_hz=${physics.rate_hz.toFixed(3)} still=${physics.still} ` +
		`pitch=${physics.pitch_deg.toFixed(2)} roll=${physics.roll_deg.toFixed(2)} tilt="${physics.tilt}" ` +
		`accel=[${physics.accel_g.map((v) => v.toFixed(3)).join(",")}] gyro=[${physics.gyro_dps.map((v) => v.toFixed(2)).join(",")}]`
	);
}

function formatInputText(input) {
	return (
		`input: decoder=${input.decoder} model=${input.model} transport=${input.transport} ` +
		`seq=${input.seq} buttons=[${input.buttons.join(",")}] ` +
		`sticks=(${input.sticks.lx.toFixed(2)},${input.sticks.ly.toFixed(2)})/` +
		`(${input.sticks.rx.toFixed(2)},${input.sticks.ry.toFixed(2)}) ` +
		`triggers=(${input.triggers.l2.toFixed(2)},${input.triggers.r2.toFixed(2)}) ` +
		`touch=${input.touch.length} battery=${input.status.battery_percent}% ${input.status.battery_status}`
	);
}

function cmdParseInput(args) {
	const parsed = parseArgs(args, { flags: ["json"], values: ["calibration"] });
	if (parsed.positional.length !== 1) throw new UsageError("parse-input requires <hex|@file>");
	const spec = parsed.positional[0];
	let wires;
	if (spec.startsWith("@")) {
		const text = fs.readFileSync(spec.slice(1), "utf8");
		wires = parseFixtureText(text, spec);
	} else {
		wires = [fromHex(readSpecText(spec), "input")];
	}
	const calibration = parsed.values.calibration ? calibrationFromSpec(parsed.values.calibration) : defaultCalibration();
	const inputs = wires.map((wire) => decodeInputWire(wire, { calibration }));
	const samples = inputs.map(sampleFromInput).filter(Boolean);
	const physics = samples.length > 0 ? computePhysics(samples, { windowMs: 200 }) : null;
	const result = {
		ok: true,
		count: inputs.length,
		input: inputs[inputs.length - 1],
		physics,
	};
	if (parsed.flags.json) printJson(result);
	else {
		process.stdout.write(`${formatInputText(result.input)}\n${formatPhysicsText(result.physics)}\n`);
	}
}

function looksLikeHex(text) {
	const clean = String(text).replace(/\s+/g, "");
	return clean.length > 0 && /^[0-9a-fA-F]+$/.test(clean);
}

function readSpatialInput(spec) {
	if (spec.startsWith("@")) {
		const target = spec.slice(1);
		if (fs.existsSync(target)) {
			const text = fs.readFileSync(target, "utf8");
			return { wires: parseFixtureText(text, target) };
		}
		if (looksLikeHex(target)) return { wires: parseFixtureText(target.trim(), "input") };
		const text = fs.readFileSync(target, "utf8");
		return { wires: parseFixtureText(text, target) };
	}
	if (fs.existsSync(spec)) {
		const text = fs.readFileSync(spec, "utf8");
		return { wires: parseFixtureText(text, spec) };
	}
	if (looksLikeHex(spec) || !/[./\\]/.test(spec)) {
		return { wires: parseFixtureText(spec.trim(), "input") };
	}
	const text = fs.readFileSync(spec, "utf8");
	return { wires: parseFixtureText(text, spec) };
}

function resolveSpatialCalibration(spec) {
	if (spec === undefined) return defaultCalibration();
	if (spec.startsWith("@")) {
		const target = spec.slice(1);
		if (fs.existsSync(target)) return loadCalibrationFile(target);
		if (looksLikeHex(target)) return calibrationFromSpec(target);
		return loadCalibrationFile(target);
	}
	if (fs.existsSync(spec)) return loadCalibrationFile(spec);
	if (looksLikeHex(spec)) return calibrationFromSpec(spec);
	return loadCalibrationFile(spec);
}

function cmdSpatial(args) {
	const parsed = parseArgs(args, { flags: ["json"], values: ["input", "calibration", "window-ms"] });
	if (parsed.positional.length > 0) throw new UsageError(`unexpected argument "${parsed.positional[0]}"`);
	if (parsed.values.input === undefined) throw new UsageError("spatial requires --input <file|@hex>");
	let requestedWindowMs;
	if (parsed.values["window-ms"] !== undefined) {
		const raw = String(parsed.values["window-ms"]).trim();
		const n = raw === "" ? Number.NaN : Number(raw);
		if (!Number.isFinite(n)) throw new UsageError("--window-ms must be a finite number");
		requestedWindowMs = n;
	}
	const calibration = resolveSpatialCalibration(parsed.values.calibration);
	const { wires } = readSpatialInput(parsed.values.input);
	const inputs = wires.map((wire) => decodeInputWire(wire, { calibration }));
	const samples = [];
	let latestInput = null;
	let simpleCount = 0;
	for (const input of inputs) {
		const sample = sampleFromInput(input);
		if (sample && isUsableInput(input)) {
			samples.push(sample);
			latestInput = input;
		} else if (input.decoder === "dualsense-bt-simple-0x01") {
			simpleCount++;
		}
	}
	if (samples.length === 0) {
		const error = new Error(
			simpleCount > 0
				? "DualSense Bluetooth simple report 0x01 has no IMU data; read feature report 0x05 to enable full 0x31 reports"
				: "no IMU samples in input",
		);
		error.code = "E_NO_DATA";
		throw error;
	}
	const windowMs = clampWindow(requestedWindowMs);
	const filtered = filterSamplesByWindow(samples, windowMs);
	const snapshot = buildSnapshot(latestInput, filtered, windowMs);
	if (!snapshot) {
		const error = new Error("no usable IMU samples in input");
		error.code = "E_NO_DATA";
		throw error;
	}
	const result = spatialResponse(snapshot);
	if (parsed.flags.json) printJson(result);
	else process.stdout.write(`${result.text}\n`);
}

function readDirectionInput(spec) {
	if (spec === "-") return fs.readFileSync(0, "utf8");
	const target = spec.startsWith("@") ? spec.slice(1) : spec;
	return fs.readFileSync(target, "utf8");
}

function cmdSpatialDirection(args) {
	const parsed = parseArgs(args, { flags: ["json"], values: ["input"] });
	if (parsed.positional.length > 1) throw new UsageError(`unexpected argument "${parsed.positional[1]}"`);
	if (parsed.positional.length === 1 && parsed.values.input !== undefined) {
		throw new UsageError("spatial-direction accepts a positional file or --input, not both");
	}
	const spec = parsed.values.input ?? parsed.positional[0] ?? "-";
	const result = spatialDirectionFromJson(readDirectionInput(spec));
	if (parsed.flags.json) printJson(result);
	else {
		const grid = result.grid ? `${result.grid.col},${result.grid.row}` : "null";
		process.stdout.write(
			`source=${result.source} focal=${result.focal.x},${result.focal.y} ` +
				`crop=${result.crop.x},${result.crop.y},${result.crop.w},${result.crop.h} zoom=${result.zoom} ` +
				`nav=${result.nav} pan=${result.pan.dx},${result.pan.dy} grid=${grid} ` +
				`target=${result.target.width}x${result.target.height}\n`,
		);
	}
}

function cmdParseOutput(args) {
	const parsed = parseArgs(args, { flags: ["json"] });
	if (parsed.positional.length !== 1) throw new UsageError("parse-output requires <hex>");
	const bytes = fromHex(readSpecText(parsed.positional[0]), "output");
	const view = parseOut(bytes);
	if (parsed.flags.json) printJson({ ok: true, ...view });
	else {
		process.stdout.write(
			`output ${view.transport} len=${view.length} valid_flags=0x${view.valid_flags.flag0.toString(16).padStart(2, "0")}/` +
				`0x${view.valid_flags.flag1.toString(16).padStart(2, "0")}/0x${view.valid_flags.flag2.toString(16).padStart(2, "0")} ` +
				`motors L=${view.motors.left} R=${view.motors.right} ` +
				`triggers l2=${view.triggers.l2.mode} r2=${view.triggers.r2.mode} ` +
				`lightbar=rgb(${view.lightbar.red},${view.lightbar.green},${view.lightbar.blue}) ` +
				`player_leds=0x${view.player_leds.mask.toString(16).padStart(2, "0")} ` +
				`haptic=${view.haptic_power_level} audio=${view.audio.path}\n`,
		);
		for (const rec of view.interpretations) process.stdout.write(`  ${rec.kind}: ${rec.summary}\n`);
	}
}

function cmdCommand(args) {
	const parsed = parseArgs(args, { flags: ["json", "send"], values: ["device"] });
	if (parsed.positional.length === 0) throw new UsageError('command requires "<line>"');
	const line = parsed.positional.join(" ");
	const force = new ForceState();
	const result = force.applyCommand(line);
	if (result.ok && parsed.flags.send) {
		if (!parsed.values.device) throw new UsageError("--send requires --device PATH");
		try {
			const sent = writeOutputFrame(parsed.values.device, fromHex(result.wire_hex, "wire_hex"));
			result.sent = sent;
		} catch (error) {
			if (parsed.flags.json) printJson({ ok: false, code: "E_SEND", message: error.message, result });
			else process.stderr.write(`error: ${error.message}\n`);
			process.exitCode = 1;
			return;
		}
	}
	if (!result.ok) {
		if (parsed.flags.json) printJson(result);
		else process.stderr.write(`${result.code}: ${result.message}\n`);
		process.exitCode = 1;
		return;
	}
	if (parsed.flags.json) printJson(result);
	else {
		process.stdout.write(`${result.interpretation.summary}\nusb: ${result.wire_hex}\nbt:  ${result.wire_bt_hex}\n`);
	}
}

function cmdProfile(args) {
	if (args[0] !== "check") throw new UsageError("profile requires subcommand: profile check <toml>");
	const parsed = parseArgs(args.slice(1), { flags: ["json"] });
	if (parsed.positional.length !== 1) throw new UsageError("profile check requires <toml>");
	const path = parsed.positional[0];
	let text;
	try {
		text = fs.readFileSync(path, "utf8");
	} catch (error) {
		const out = { ok: false, errors: [{ line: 0, message: `cannot read ${path}: ${error.code ?? error.message}` }] };
		if (parsed.flags.json) printJson(out);
		else process.stderr.write(`${out.errors[0].message}\n`);
		process.exitCode = 1;
		return;
	}
	const result = parseProfileToml(text);
	if (!result.ok) {
		const out = { ok: false, errors: result.errors };
		if (parsed.flags.json) printJson(out);
		else for (const e of result.errors) process.stderr.write(`${path}${e.line ? `:${e.line}` : ""}: ${e.message}\n`);
		process.exitCode = 1;
		return;
	}
	const summary = profileCheckSummary(result.profile);
	const out = { ok: true, ...summary };
	if (parsed.flags.json) printJson(out);
	else {
		process.stdout.write(
			`profile ${out.name}: ${out.profiles} profiles, ${out.long_press_ms} ms long press, ${out.buttons} controls, ` +
				`mappings=[${out.mappings.join(",")}], launchers=[${out.launchers.join(",")}]\n`,
		);
	}
}

async function cmdServe(args) {
	const parsed = parseArgs(args, {
		flags: ["json"],
		values: ["port", "host", "device", "fixture", "token-file", "calibration", "profile"],
	});
	if (parsed.positional.length > 0) throw new UsageError(`unexpected argument "${parsed.positional[0]}"`);
	const port = parsed.values.port !== undefined ? Number(parsed.values.port) : 5189;
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError("--port must be 0..65535");
	const options = {
		port,
		host: parsed.values.host ?? "127.0.0.1",
		device: parsed.values.device ?? "auto",
		fixture: parsed.values.fixture,
		tokenFile: parsed.values["token-file"],
		calibration: parsed.values.calibration,
		profilePath: parsed.values.profile,
	};
	const started = await startBridgeServer(options);
	process.stdout.write(`rosebutton-dualsense-bridge listening on ${started.url}\n`);
	await new Promise((resolve) => {
		let closing = false;
		const shutdown = () => {
			if (closing) return;
			closing = true;
			started.close().then(resolve);
		};
		process.on("SIGINT", shutdown);
		process.on("SIGTERM", shutdown);
	});
}

function cmdMeasure(args) {
	if (args[0] !== "correlate") throw new UsageError("measure requires subcommand: measure correlate ...");
	const parsed = parseArgs(args.slice(1), {
		flags: ["simulate", "json"],
		values: [
			"left",
			"right",
			"cycles",
			"on-ms",
			"off-ms",
			"device",
			"pre-ms",
			"post-ms",
			"audio",
			"reports",
			"calibration",
			"tmp-root",
			"aft-bin",
		],
	});
	if (parsed.positional.length > 0) throw new UsageError(`unexpected argument "${parsed.positional[0]}"`);
	const num = (name, fallback) => {
		if (parsed.values[name] === undefined) return fallback;
		const n = Number(parsed.values[name]);
		if (!Number.isFinite(n)) throw new UsageError(`--${name} must be a number`);
		return n;
	};
	const options = {
		left: num("left", 200),
		right: num("right", 120),
		cycles: num("cycles", 2),
		on_ms: num("on-ms", 300),
		off_ms: num("off-ms", 300),
		device: parsed.values.device ?? "auto",
		pre_ms: num("pre-ms", 1000),
		post_ms: num("post-ms", 1000),
		audio: parsed.values.audio,
		reports: parsed.values.reports,
		simulate: Boolean(parsed.flags.simulate),
		calibration: parsed.values.calibration ? calibrationFromSpec(parsed.values.calibration) : null,
		tmpRoot: parsed.values["tmp-root"],
		aftBin: parsed.values["aft-bin"],
	};
	const report = measureCorrelate(options);
	if (parsed.flags.json) printJson(report);
	else {
		process.stdout.write(
			`correlation ${report.schema} source=${report.source} rumble=${report.rumble.left}/${report.rumble.right} ` +
				`cycles=${report.rumble.cycles} on=${report.rumble.on_ms} off=${report.rumble.off_ms}ms\n`,
		);
		for (const [name, c] of Object.entries(report.motion.components)) {
			process.stdout.write(
				`  motion ${name}: r=${c.r.toFixed(4)} lag=${c.lag_ms}ms pulse=${c.pulse_mean.toFixed(4)} base=${c.baseline_mean.toFixed(4)}\n`,
			);
		}
		for (const [name, c] of Object.entries(report.audio.components)) {
			process.stdout.write(
				`  audio  ${name}: r=${c.r.toFixed(4)} lag=${c.lag_ms}ms pulse=${c.pulse_mean.toFixed(4)} base=${c.baseline_mean.toFixed(4)}\n`,
			);
		}
		process.stdout.write(`  audio via=${report.audio.via} media=${report.audio.media ?? "-"} balance=${report.audio.stereo_balance.toFixed(4)}\n`);
		for (const note of report.notes) process.stdout.write(`  note: ${note}\n`);
	}
}

function cmdAft(args) {
	if (args[0] !== "status") throw new UsageError("aft requires subcommand: aft status [--json]");
	const parsed = parseArgs(args.slice(1), { flags: ["json"] });
	if (parsed.positional.length > 0) throw new UsageError(`unexpected argument "${parsed.positional[0]}"`);
	const status = aftStatus();
	if (parsed.flags.json) printJson(status);
	else {
		process.stdout.write(
			`aft: installed=${status.installed} state=${status.state ?? "unknown"} version=${status.version ?? "?"}\n`,
		);
	}
	if (!status.installed || status.ok === false || status.state === "error") process.exitCode = 1;
}

async function main() {
	const argv = process.argv.slice(2);
	if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
		process.stdout.write(USAGE);
		return;
	}
	const cmd = argv[0];
	if (cmd === "--version") {
		process.stdout.write(`${VERSION}\n`);
		return;
	}
	const rest = argv.slice(1);
	try {
		switch (cmd) {
			case "parse-input":
				cmdParseInput(rest);
				break;
			case "spatial":
				cmdSpatial(rest);
				break;
			case "spatial-direction":
				cmdSpatialDirection(rest);
				break;
			case "parse-output":
				cmdParseOutput(rest);
				break;
			case "command":
				cmdCommand(rest);
				break;
			case "profile":
				cmdProfile(rest);
				break;
			case "serve":
				await cmdServe(rest);
				break;
			case "measure":
				cmdMeasure(rest);
				break;
			case "aft":
				cmdAft(rest);
				break;
			default:
				throw new UsageError(`unknown command "${cmd}"`);
		}
	} catch (error) {
		if (error instanceof UsageError) {
			process.stderr.write(`usage error: ${error.message}\n${USAGE}`);
			process.exitCode = 2;
			return;
		}
		const wantsJson = argv.includes("--json");
		if (wantsJson) {
			printJson({ ok: false, code: error.code ?? "E_ERROR", message: error.message });
		} else {
			process.stderr.write(`error: ${error.message}\n`);
		}
		process.exitCode = 1;
	}
}

await main();
