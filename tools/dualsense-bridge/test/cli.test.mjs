import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fixture, hasAft, hasFfmpeg, runCli, scratchDir, writePulseWav } from "./helpers.mjs";
import { parseFixtureText } from "../src/reports.mjs";

test("CLI parse-input fixture goldens", () => {
	const rest = runCli(["parse-input", `@${fixture("rest.hex")}`, "--calibration", `@${fixture("calibration.hex")}`, "--json"]);
	assert.equal(rest.status, 0, rest.stderr);
	const body = JSON.parse(rest.stdout);
	assert.equal(body.ok, true);
	assert.equal(body.count, 50);
	assert.equal(body.input.decoder, "dualsense-usb-0x01");
	assert.equal(body.physics.count, 50);
	assert.ok(Math.abs(body.physics.rate_hz - 249.665) < 0.001);
	assert.ok(Math.abs(body.physics.pitch_deg - -9.9) < 0.1);
	assert.ok(Math.abs(body.physics.roll_deg - -0.3) < 0.1);
	assert.equal(body.physics.tilt, "flat face up");
	assert.equal(body.physics.still, true);

	// default calibration when --calibration omitted
	const restDefault = runCli(["parse-input", `@${fixture("rest.hex")}`, "--json"]);
	assert.equal(restDefault.status, 0, restDefault.stderr);
	const bodyDefault = JSON.parse(restDefault.stdout);
	assert.ok(Math.abs(bodyDefault.physics.pitch_deg - body.physics.pitch_deg) < 1e-12);

	const pr = runCli(["parse-input", `@${fixture("pitch-roll-30-45.hex")}`, "--json"]);
	assert.equal(pr.status, 0, pr.stderr);
	const prBody = JSON.parse(pr.stdout);
	assert.ok(Math.abs(prBody.physics.pitch_deg - 30) < 0.05);
	assert.ok(Math.abs(prBody.physics.roll_deg - 45) < 0.05);
	assert.equal(prBody.physics.tilt, "tilted right 45 deg");

	const touch = runCli(["parse-input", `@${fixture("touch-two.hex")}`, "--json"]);
	assert.equal(touch.status, 0, touch.stderr);
	const touchBody = JSON.parse(touch.stdout);
	assert.equal(touchBody.input.touch.length, 2);
	assert.equal(touchBody.input.touch[0].id, 3);
	assert.equal(touchBody.input.touch[1].x, 1800);

	const firstLine = fs.readFileSync(fixture("rest.hex"), "utf8").split(/\r?\n/)[0];
	const single = runCli(["parse-input", firstLine, "--json"]);
	assert.equal(single.status, 0, single.stderr);
	const singleBody = JSON.parse(single.stdout);
	assert.equal(singleBody.count, 1);
	assert.equal(singleBody.input.seq, 247);
	assert.equal(singleBody.physics.count, 1);
	assert.equal(singleBody.physics.rate_hz, 0);

	const human = runCli(["parse-input", `@${fixture("rest.hex")}`]);
	assert.equal(human.status, 0);
	assert.match(human.stdout, /input: decoder=dualsense-usb-0x01/);
	assert.match(human.stdout, /physics: count=50/);

	const missing = runCli(["parse-input", "@/nonexistent/file.hex", "--json"]);
	assert.equal(missing.status, 1);
	assert.equal(JSON.parse(missing.stdout).ok, false);
});

test("CLI command valid/invalid and parse-output roundtrip", () => {
	const ok = runCli(["command", "rumble 200 120 100", "--json"]);
	assert.equal(ok.status, 0, ok.stderr);
	const result = JSON.parse(ok.stdout);
	assert.equal(result.ok, true);
	assert.equal(result.command.name, "rumble");
	assert.equal(result.command.duration_ms, 100);
	assert.equal(result.interpretation.kind, "rumble");
	assert.equal(result.wire_hex.length, 96);
	assert.equal(result.wire_bt_hex.length, 156);
	assert.deepEqual(result.valid_flags, { flag0: 2, flag1: 0, flag2: 4 });

	const outUsb = runCli(["parse-output", result.wire_hex, "--json"]);
	assert.equal(outUsb.status, 0, outUsb.stderr);
	const parsedUsb = JSON.parse(outUsb.stdout);
	assert.equal(parsedUsb.ok, true);
	assert.equal(parsedUsb.transport, "usb");
	assert.deepEqual(parsedUsb.motors, { left: 200, right: 120 });
	assert.ok(parsedUsb.interpretations.some((r) => r.kind === "rumble"));

	const outBt = runCli(["parse-output", result.wire_bt_hex, "--json"]);
	assert.equal(outBt.status, 0, outBt.stderr);
	const parsedBt = JSON.parse(outBt.stdout);
	assert.equal(parsedBt.transport, "bt");
	assert.equal(parsedBt.crc_ok, true);
	assert.deepEqual(parsedBt.motors, { left: 200, right: 120 });

	const human = runCli(["command", "lightbar 255 140 0"]);
	assert.equal(human.status, 0);
	assert.match(human.stdout, /lightbar rgb\(255,140,0\)/);

	const invalid = runCli(["command", "rumble 999 0 100", "--json"]);
	assert.equal(invalid.status, 1);
	const invalidBody = JSON.parse(invalid.stdout);
	assert.equal(invalidBody.ok, false);
	assert.equal(invalidBody.code, "E_RANGE");

	const invalidSyntax = runCli(["command", "lightbar 1 2", "--json"]);
	assert.equal(invalidSyntax.status, 1);
	assert.equal(JSON.parse(invalidSyntax.stdout).code, "E_SYNTAX");

	const empty = runCli(["command", "", "--json"]);
	assert.equal(empty.status, 1);
	assert.equal(JSON.parse(empty.stdout).code, "E_EMPTY");

	const usage = runCli(["command", "rumble 1 2 3", "--bogus-flag"]);
	assert.equal(usage.status, 2);

	const badSend = runCli(["command", "rumble 1 2 3", "--send", "--device", "/dev/null", "--json"]);
	assert.equal(badSend.status, 1);
	const badSendBody = JSON.parse(badSend.stdout);
	assert.equal(badSendBody.ok, false);
	assert.equal(badSendBody.code, "E_SEND");
	assert.match(badSendBody.message, /non-Sony/);
});

test("CLI profile check valid and invalid", () => {
	const dir = scratchDir("profile-cli-");
	const valid = path.join(dir, "valid.toml");
	fs.writeFileSync(
		valid,
		'profiles = 2\nlong_press_ms = 750\n[buttons]\ncross = "android:key:enter"\ncircle = "bridge:rumble 0 96 60"\n',
	);
	const res = runCli(["profile", "check", valid, "--json"]);
	assert.equal(res.status, 0, res.stderr);
	const body = JSON.parse(res.stdout);
	assert.equal(body.ok, true);
	assert.equal(body.profiles, 2);
	assert.equal(body.buttons, 21);
	assert.deepEqual(body.mappings, [2, 0]);

	const invalid = path.join(dir, "invalid.toml");
	fs.writeFileSync(invalid, "[buttons]\ncross = \"android:key:nope\"\n");
	const bad = runCli(["profile", "check", invalid, "--json"]);
	assert.equal(bad.status, 1);
	const badBody = JSON.parse(bad.stdout);
	assert.equal(badBody.ok, false);
	assert.ok(badBody.errors.length > 0);
	assert.match(badBody.errors[0].message, /unknown android key/);

	const missing = runCli(["profile", "check", path.join(dir, "missing.toml"), "--json"]);
	assert.equal(missing.status, 1);
	assert.equal(JSON.parse(missing.stdout).ok, false);
});

test("CLI measure correlate simulate and reports", () => {
	const sim = runCli([
		"measure",
		"correlate",
		"--left",
		"200",
		"--right",
		"120",
		"--cycles",
		"2",
		"--on-ms",
		"300",
		"--off-ms",
		"300",
		"--simulate",
		"--json",
	]);
	assert.equal(sim.status, 0, sim.stderr);
	const report = JSON.parse(sim.stdout);
	assert.equal(report.schema, "rosebutton.correlation.v1");
	assert.equal(report.source, "simulate");
	assert.ok(report.motion.components.accel_magnitude_g.r > 0.8);
	assert.ok(Math.abs(report.motion.components.pitch_deg.r) < 0.3);
	assert.ok(report.audio.components.left_rms.r > 0.8);

	const rep = runCli([
		"measure",
		"correlate",
		"--left",
		"200",
		"--right",
		"120",
		"--cycles",
		"1",
		"--on-ms",
		"100",
		"--off-ms",
		"100",
		"--reports",
		fixture("rest.hex"),
		"--json",
	]);
	assert.equal(rep.status, 0, rep.stderr);
	const repBody = JSON.parse(rep.stdout);
	assert.equal(repBody.source, "fixture");
	assert.equal(repBody.motion.samples, 50);
	assert.equal(repBody.audio.via, "none");

	const human = runCli([
		"measure",
		"correlate",
		"--left",
		"200",
		"--right",
		"120",
		"--cycles",
		"1",
		"--on-ms",
		"100",
		"--off-ms",
		"100",
		"--simulate",
	]);
	assert.equal(human.status, 0, human.stderr);
	assert.match(human.stdout, /correlation rosebutton\.correlation\.v1 source=simulate/);

	const bad = runCli(["measure", "correlate", "--cycles", "0", "--simulate", "--json"]);
	assert.equal(bad.status, 1);
	assert.equal(JSON.parse(bad.stdout).ok, false);
});

test("CLI aft status", { skip: !hasAft() }, () => {
	const res = runCli(["aft", "status", "--json"]);
	assert.equal(res.status, 0, res.stderr);
	const body = JSON.parse(res.stdout);
	assert.equal(body.installed, true);
	assert.equal(typeof body.state, "string");
	assert.equal(typeof body.version, "string");
	const human = runCli(["aft", "status"]);
	assert.equal(human.status, 0);
	assert.match(human.stdout, /aft: installed=true/);
});

test("CLI aft status typed failures and stray args", () => {
	const env = { ...process.env };
	const failed = runCli(["aft", "status", "--json"], { env: { ...env, AFT_BIN: "/bin/false" } });
	assert.equal(failed.status, 1);
	const failedBody = JSON.parse(failed.stdout);
	assert.equal(failedBody.installed, true);
	assert.equal(failedBody.state, "error");
	assert.equal(failedBody.ok, false);
	const missing = runCli(["aft", "status", "--json"], { env: { ...env, AFT_BIN: "/nonexistent/aft-binary" } });
	assert.equal(missing.status, 1);
	const missingBody = JSON.parse(missing.stdout);
	assert.equal(missingBody.installed, false);
	assert.equal(missingBody.state, "missing");
	const stray = runCli(["aft", "status", "extra"]);
	assert.equal(stray.status, 2);
});

test("CLI measure correlate --audio through real aft CLI and missing media error", { skip: !hasAft() || !hasFfmpeg() }, () => {
	const dir = scratchDir("cli-aft-");
	const wav = path.join(dir, "pulse.wav");
	writePulseWav(wav, { left: 200, right: 120, cycles: 1, on_ms: 300, off_ms: 300 });
	const res = runCli([
		"measure",
		"correlate",
		"--left",
		"200",
		"--right",
		"120",
		"--cycles",
		"1",
		"--on-ms",
		"300",
		"--off-ms",
		"300",
		"--audio",
		wav,
		"--json",
	]);
	assert.equal(res.status, 0, res.stderr);
	const body = JSON.parse(res.stdout);
	assert.equal(body.audio.via, "aft");
	assert.equal(body.audio.media, wav);
	assert.ok(body.audio.components.left_rms.r > 0.8);
	assert.ok(body.derived_axes.left_rms.vs_rumble);
	const missing = runCli([
		"measure",
		"correlate",
		"--left",
		"200",
		"--right",
		"120",
		"--cycles",
		"1",
		"--on-ms",
		"300",
		"--off-ms",
		"300",
		"--audio",
		path.join(dir, "missing.wav"),
		"--json",
	]);
	assert.equal(missing.status, 1);
	const missingBody = JSON.parse(missing.stdout);
	assert.equal(missingBody.ok, false);
	assert.equal(missingBody.code, "E_AFT_MEDIA_NOT_FOUND");
});

test("CLI parse-output on all-zero trigger block reports unknown mode", () => {
	const wire = parseFixtureText(fs.readFileSync(fixture("rest.hex"), "utf8"), "rest.hex")[0];
	const bytes = new Uint8Array(48);
	bytes[0] = 0x02;
	// put a lightbar via common offset 44..46 -> usb 45..47
	bytes[1] = 0x00;
	bytes[45] = 1;
	bytes[46] = 2;
	bytes[47] = 3;
	const res = runCli(["parse-output", Buffer.from(bytes).toString("hex"), "--json"]);
	assert.equal(res.status, 0, res.stderr);
	const body = JSON.parse(res.stdout);
	assert.equal(body.triggers.l2.mode, "unknown");
	assert.equal(body.triggers.r2.mode, "unknown");
	assert.deepEqual(body.lightbar, { red: 1, green: 2, blue: 3 });
	assert.equal(wire.length, 64);
});
