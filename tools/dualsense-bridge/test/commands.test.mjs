import test from "node:test";
import assert from "node:assert/strict";
import { COMMAND_ERROR_CODES, formatCommand, isBridgeCommand, parseCommand } from "../src/commands.mjs";
import { ForceState } from "../src/force.mjs";

test("valid command grammar cases", () => {
	const cases = [
		["rumble 0 255 1", { name: "rumble", args: { left: 0, right: 255, variant: "v2" }, duration_ms: 1 }],
		["rumble 200 120 250 v1", { name: "rumble", args: { left: 200, right: 120, variant: "v1" }, duration_ms: 250 }],
		["rumble 10 20 30", { name: "rumble", args: { left: 10, right: 20, variant: "v2" }, duration_ms: 30 }],
		["rumble stop", { name: "rumble", args: { stop: true }, duration_ms: 0 }],
		["trigger l2 off", { name: "trigger", args: { side: "l2", mode: "off" } }],
		["trigger r2 feedback 1023 7", { name: "trigger", args: { side: "r2", mode: "feedback", mask: 1023, strength: 7 } }],
		["trigger l2 weapon 0 9 8", { name: "trigger", args: { side: "l2", mode: "weapon", start: 0, end: 9, strength: 8 } }],
		[
			"trigger r2 vibration 1023 7 255",
			{ name: "trigger", args: { side: "r2", mode: "vibration", mask: 1023, amplitude: 7, frequency: 255 } },
		],
		["trigger l2 simple-feedback 9 0", { name: "trigger", args: { side: "l2", mode: "simple-feedback", position: 9, strength: 0 } }],
		[
			"trigger r2 simple-weapon 0 9 7",
			{ name: "trigger", args: { side: "r2", mode: "simple-weapon", start: 0, end: 9, strength: 7 } },
		],
		["lightbar 255 140 0", { name: "lightbar", args: { red: 255, green: 140, blue: 0 } }],
		["player-leds 4", { name: "player-leds", args: { mask: 4, instant: false } }],
		["player-leds 31 instant", { name: "player-leds", args: { mask: 31, instant: true } }],
		["haptic-power 7", { name: "haptic-power", args: { level: 7 } }],
		["audio path headphones", { name: "audio", args: { target: "path", path: "headphones" } }],
		["audio path speaker", { name: "audio", args: { target: "path", path: "speaker" } }],
		["audio speaker-volume 255", { name: "audio", args: { target: "speaker-volume", value: 255 } }],
		["audio headphone-volume 127", { name: "audio", args: { target: "headphone-volume", value: 127 } }],
		["audio preamp 7", { name: "audio", args: { target: "preamp", gain: 7 } }],
		["mic toggle", { name: "mic", args: { action: "toggle" } }],
		["mic mute", { name: "mic", args: { action: "mute" } }],
		["mic unmute", { name: "mic", args: { action: "unmute" } }],
		["stop-all", { name: "stop-all", args: {} }],
	];
	for (const [line, expected] of cases) {
		const parsed = parseCommand(line);
		assert.equal(parsed.ok, true, `expected ok for "${line}"`);
		assert.deepEqual(parsed.command, expected, `command mismatch for "${line}"`);
		assert.equal(isBridgeCommand(line), true);
		assert.equal(formatCommand(parsed.command), line, `formatCommand roundtrip for "${line}"`);
	}
	// leading/trailing/multiple whitespace is fine
	assert.equal(parseCommand("  lightbar   1  2\t3  ").ok, true);
});

test("invalid command grammar cases and error codes", () => {
	const cases = [
		["", "E_EMPTY"],
		["   \t ", "E_EMPTY"],
		["rumble", "E_SYNTAX"],
		["rumble 0 0", "E_SYNTAX"],
		["rumble 0 0 100 v3", "E_ARGUMENT"],
		["rumble 256 0 100", "E_RANGE"],
		["rumble 0 256 100", "E_RANGE"],
		["rumble 0 0 0", "E_RANGE"],
		["rumble 0 0 65536", "E_RANGE"],
		["rumble -1 0 100", "E_RANGE"],
		["rumble a 0 100", "E_SYNTAX"],
		["rumble stop now", "E_SYNTAX"],
		["rumble 0 0 100 extra", "E_ARGUMENT"],
		["trigger", "E_SYNTAX"],
		["trigger l3 off", "E_ARGUMENT"],
		["trigger l2 spin", "E_UNKNOWN"],
		["trigger l2 feedback 1024 7", "E_RANGE"],
		["trigger l2 feedback 1 8", "E_RANGE"],
		["trigger l2 feedback 1", "E_SYNTAX"],
		["trigger l2 weapon 0 9 0", "E_RANGE"],
		["trigger l2 weapon 0 9 9", "E_RANGE"],
		["trigger l2 weapon 10 9 5", "E_RANGE"],
		["trigger l2 vibration 1 8 0", "E_RANGE"],
		["trigger l2 vibration 1 1 256", "E_RANGE"],
		["trigger l2 simple-feedback 10 1", "E_RANGE"],
		["trigger l2 simple-weapon 0 9 8", "E_RANGE"],
		["trigger l2 off x", "E_SYNTAX"],
		["lightbar 1 2", "E_SYNTAX"],
		["lightbar 256 0 0", "E_RANGE"],
		["lightbar 1 2 x", "E_SYNTAX"],
		["player-leds 32", "E_RANGE"],
		["player-leds 1 now", "E_ARGUMENT"],
		["player-leds 1 instant extra", "E_SYNTAX"],
		["haptic-power", "E_SYNTAX"],
		["haptic-power 8", "E_RANGE"],
		["audio", "E_SYNTAX"],
		["audio path", "E_SYNTAX"],
		["audio path bluetooth", "E_ARGUMENT"],
		["audio speaker-volume 256", "E_RANGE"],
		["audio headphone-volume 128", "E_RANGE"],
		["audio preamp 8", "E_RANGE"],
		["audio eq 1", "E_UNKNOWN"],
		["mic", "E_SYNTAX"],
		["mic toggle now", "E_SYNTAX"],
		["mic hold", "E_ARGUMENT"],
		["mic:toggle", "E_UNKNOWN"],
		["MIC toggle", "E_UNKNOWN"],
		["stop-all extra", "E_SYNTAX"],
		["unknown", "E_UNKNOWN"],
		["RUMBLE 0 0 100", "E_UNKNOWN"],
	];
	for (const [line, code] of cases) {
		const result = parseCommand(line);
		assert.equal(result.ok, false, `expected failure for "${line}"`);
		assert.equal(result.code, code, `code mismatch for "${line}": got ${result.code} (${result.message})`);
		assert.ok(COMMAND_ERROR_CODES.includes(result.code));
		assert.equal(typeof result.message, "string");
		assert.ok(result.message.length > 0);
	}
});

test("full command result shape and wire fields", () => {
	const force = new ForceState();
	const result = force.applyCommand("rumble 200 120 250");
	assert.equal(result.ok, true);
	assert.deepEqual(result.command, {
		name: "rumble",
		args: { left: 200, right: 120, variant: "v2" },
		duration_ms: 250,
	});
	assert.equal(result.interpretation.kind, "rumble");
	assert.equal(typeof result.interpretation.summary, "string");
	assert.equal(typeof result.interpretation.detail, "object");
	assert.equal(result.wire_hex.length, 96);
	assert.equal(result.wire_bt_hex.length, 156);
	assert.match(result.wire_hex, /^02[0-9a-f]+$/);
	assert.match(result.wire_bt_hex, /^31[0-9a-f]+$/);
	assert.deepEqual(result.valid_flags, { flag0: 0x02, flag1: 0, flag2: 0x04 });

	const invalid = force.applyCommand("lightbar 300 0 0");
	assert.equal(invalid.ok, false);
	assert.equal(invalid.code, "E_RANGE");
	// invalid commands do not append history
	assert.equal(force.view().history.length, 1);

	// parsed object input is revalidated through the strict grammar
	const badObject = force.applyCommand({
		ok: true,
		command: { name: "trigger", args: { side: "r2", mode: "feedback", mask: 99999, strength: 99 } },
	});
	assert.equal(badObject.ok, false);
	assert.equal(badObject.code, "E_RANGE");
	const emptyObject = force.applyCommand({ ok: true });
	assert.equal(emptyObject.ok, false);
	assert.equal(emptyObject.code, "E_EMPTY");
	const goodObject = force.applyCommand({ name: "lightbar", args: { red: 1, green: 2, blue: 3 } });
	assert.equal(goodObject.ok, true);
	assert.deepEqual(force.view().lightbar, { red: 1, green: 2, blue: 3 });
	assert.equal(force.view().history.length, 2);
});
