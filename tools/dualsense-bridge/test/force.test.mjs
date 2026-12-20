import test from "node:test";
import assert from "node:assert/strict";
import {
	buildBtOutputFrame,
	buildUsbOutputFrame,
	decodeTriggerEffect,
	encodeTriggerEffect,
	ForceState,
	interpretCommon,
	parseOutputReport,
	USB_OUTPUT_BYTES,
	BT_OUTPUT_BYTES,
} from "../src/force.mjs";
import { appendCrc32, checkCrc32, fromHex, toHex, PS_OUTPUT_CRC_SEED } from "../src/reports.mjs";

test("trigger effect encoder/decoder roundtrip for all modes", () => {
	const off = encodeTriggerEffect({ mode: "off" });
	assert.equal(off.length, 11);
	assert.equal(off[0], 0x05);
	assert.ok(off.subarray(1).every((b) => b === 0));
	assert.deepEqual(decodeTriggerEffect(off), { mode: "off" });

	const feedback = encodeTriggerEffect({ mode: "feedback", mask: 0x005, strength: 5 });
	assert.equal(feedback[0], 0x21);
	assert.equal(feedback[1], 0x05);
	assert.equal(feedback[2], 0x00);
	assert.deepEqual(decodeTriggerEffect(feedback), {
		mode: "feedback",
		mask: 0x005,
		strengths: [5, 0, 5, 0, 0, 0, 0, 0, 0, 0],
		zones: [5, 0, 5, 0, 0, 0, 0, 0, 0, 0],
	});
	// full mask 10 zones x 3-bit packing LSB-first
	const full = encodeTriggerEffect({ mode: "feedback", mask: 1023, strength: 7 });
	const decodedFull = decodeTriggerEffect(full);
	assert.equal(decodedFull.mask, 1023);
	assert.ok(decodedFull.strengths.every((v) => v === 7));
	assert.equal(full[6] & 0xc0, 0); // top 2 bits unused
	// zone 9 occupies bits 27..29
	const zone9 = encodeTriggerEffect({ mode: "feedback", mask: 1 << 9, strength: 3 });
	assert.equal(zone9[6], 0x18); // 3 << 27 = 0x18000000 -> byte6 0x18
	assert.deepEqual(decodeTriggerEffect(zone9).strengths, [0, 0, 0, 0, 0, 0, 0, 0, 0, 3]);

	const vibration = encodeTriggerEffect({ mode: "vibration", mask: 0x3ff, amplitude: 7, frequency: 200 });
	assert.equal(vibration[0], 0x26);
	assert.equal(vibration[9], 200);
	const dv = decodeTriggerEffect(vibration);
	assert.equal(dv.mode, "vibration");
	assert.equal(dv.mask, 1023);
	assert.ok(dv.amplitudes.every((v) => v === 7));
	assert.equal(dv.frequency, 200);

	const weapon = encodeTriggerEffect({ mode: "weapon", start: 2, end: 7, strength: 8 });
	assert.deepEqual([...weapon.subarray(0, 4)], [0x25, 2, 7, 7]);
	assert.deepEqual(decodeTriggerEffect(weapon), { mode: "weapon", start: 2, end: 7, strength: 8 });

	const sf = encodeTriggerEffect({ mode: "simple-feedback", position: 4, strength: 3 });
	assert.deepEqual([...sf.subarray(0, 3)], [0x01, 4, 3]);
	assert.deepEqual(decodeTriggerEffect(sf), { mode: "simple-feedback", position: 4, strength: 3 });

	const sw = encodeTriggerEffect({ mode: "simple-weapon", start: 1, end: 9, strength: 6 });
	assert.deepEqual([...sw.subarray(0, 4)], [0x02, 1, 9, 6]);
	assert.deepEqual(decodeTriggerEffect(sw), { mode: "simple-weapon", start: 1, end: 9, strength: 6 });

	const unknownBytes = new Uint8Array(11);
	unknownBytes[0] = 0x99;
	unknownBytes[5] = 0x42;
	assert.deepEqual(decodeTriggerEffect(unknownBytes), { mode: "unknown", raw_hex: toHex(unknownBytes) });
	assert.throws(() => decodeTriggerEffect(new Uint8Array(10)), /11 bytes/);
	assert.throws(() => encodeTriggerEffect({ mode: "bogus" }), /unknown trigger effect mode/);
});

test("USB 48 B and BT 78 B output frames with CRC seed 0xA2", () => {
	const common = new Uint8Array(47);
	common[0] = 0x02;
	common[3] = 200;
	common[44] = 255;
	const usb = buildUsbOutputFrame(common);
	assert.equal(usb.length, USB_OUTPUT_BYTES);
	assert.equal(usb.length, 48);
	assert.equal(usb[0], 0x02);
	assert.equal(usb[4], 200);
	assert.equal(usb[45], 255);
	const bt = buildBtOutputFrame(common, 5);
	assert.equal(bt.length, BT_OUTPUT_BYTES);
	assert.equal(bt.length, 78);
	assert.equal(bt[0], 0x31);
	assert.equal(bt[1], 0x50);
	assert.equal(bt[2], 0x10);
	assert.deepEqual([...bt.subarray(3, 50)], [...common]);
	assert.ok(bt.subarray(50, 74).every((b) => b === 0));
	const crc = checkCrc32(PS_OUTPUT_CRC_SEED, bt);
	assert.equal(crc.ok, true);
	// Wrong seed fails
	assert.equal(checkCrc32(0xa1, bt).ok, false);
});

test("ForceState valid flag accumulation and command wire output", () => {
	const force = new ForceState();
	const initial = force.view();
	assert.equal(initial.valid_flags.flag0, 0);
	assert.equal(initial.motors.left, 0);
	assert.equal(initial.last_command, null);
	assert.deepEqual(initial.history, []);
	assert.equal(initial.frame_usb.length, 96);
	assert.equal(initial.frame_bt.length, 156);

	const r1 = force.applyCommand("rumble 200 120 250 v1");
	assert.equal(r1.ok, true);
	assert.equal(r1.command.name, "rumble");
	assert.equal(r1.command.args.left, 200);
	assert.equal(r1.command.args.right, 120);
	assert.equal(r1.command.args.variant, "v1");
	assert.equal(r1.command.duration_ms, 250);
	assert.equal(r1.interpretation.kind, "rumble");
	assert.equal(r1.wire_hex.length, 96);
	assert.equal(r1.wire_bt_hex.length, 156);
	assert.equal(r1.valid_flags.flag0, 0x02 | 0x01);
	assert.equal(r1.valid_flags.flag2, 0);
	// motors: left = strong = motor_left at common[3] -> USB byte 4; right = weak at common[2] -> USB byte 3
	const usbBytes = fromHex(r1.wire_hex);
	assert.equal(usbBytes.length, 48);
	assert.equal(usbBytes[0], 0x02);
	assert.equal(usbBytes[4], 200);
	assert.equal(usbBytes[3], 120);
	// BT seq starts at 0 for first built frame, then increments
	const btBytes = fromHex(r1.wire_bt_hex);
	assert.equal(btBytes[1], 0x00);
	assert.equal(checkCrc32(PS_OUTPUT_CRC_SEED, btBytes).ok, true);

	const r2 = force.applyCommand("rumble 10 20 50");
	assert.equal(r2.valid_flags.flag0, 0x03); // union keeps v1 bit
	assert.equal(r2.valid_flags.flag2, 0x04);
	assert.equal(fromHex(r2.wire_bt_hex)[1], 0x10);

	const lb = force.applyCommand("lightbar 255 140 0");
	assert.equal(lb.valid_flags.flag1, 0x04);
	assert.equal(lb.valid_flags.flag2, 0x06);
	const parsed = parseOutputReport(lb.wire_hex);
	assert.equal(parsed.lightbar.red, 255);
	assert.equal(parsed.lightbar.green, 140);
	assert.equal(parsed.lightbar.blue, 0);
	assert.equal(parsed.lightbar_setup, 0x02);
	assert.ok(parsed.interpretations.some((r) => r.kind === "lightbar"));
	assert.ok(parsed.interpretations.some((r) => r.kind === "rumble"));

	const pl = force.applyCommand("player-leds 31 instant");
	assert.equal(pl.valid_flags.flag1, 0x04 | 0x10 | 0x20);
	const plView = force.view();
	assert.deepEqual(plView.player_leds, { mask: 31, instant: true });

	const hp = force.applyCommand("haptic-power 5");
	assert.equal(hp.valid_flags.flag1 & 0x40, 0x40);
	assert.equal(force.view().haptic_power_level, 5);

	const ap = force.applyCommand("audio path speaker");
	assert.equal(ap.valid_flags.flag0 & 0x80, 0x80);
	assert.equal(force.view().audio.path, "speaker");
	const sp = force.applyCommand("audio speaker-volume 180");
	assert.equal(sp.valid_flags.flag0 & 0x20, 0x20);
	const hvol = force.applyCommand("audio headphone-volume 90");
	assert.equal(hvol.valid_flags.flag0 & 0x80, 0x80);
	const pre = force.applyCommand("audio preamp 2");
	assert.equal(pre.valid_flags.flag1 & 0x80, 0x80);
	const audioView = force.view().audio;
	assert.deepEqual(audioView, {
		path: "speaker",
		speaker_volume: 180,
		headphone_volume: 90,
		preamp_gain: 2,
	});
	assert.equal(force.view().history.length, 9);
	assert.equal(force.view().history[0].command, "rumble 200 120 250 v1");
	assert.equal(typeof force.view().history[0].timestamp_ms, "number");
	assert.equal(force.view().last_command.ok, true);
});

test("mic command toggles mute, sets enable flags and writes wire fields", () => {
	const force = new ForceState();
	// Initially unmuted: toggle mutes (power_save_control bit4, mic_volume 0).
	const mute = force.applyCommand("mic toggle");
	assert.equal(mute.ok, true);
	assert.deepEqual(mute.command, { name: "mic", args: { action: "toggle" } });
	assert.equal(mute.interpretation.kind, "mic");
	assert.equal(mute.interpretation.detail.muted, true);
	assert.equal(mute.interpretation.detail.mic_volume, 0);
	assert.equal(mute.interpretation.detail.action, "toggle");
	assert.match(mute.interpretation.summary, /muted/);
	assert.equal(mute.valid_flags.flag0 & 0x40, 0x40);
	assert.equal(mute.valid_flags.flag1 & 0x02, 0x02);
	const usbMute = fromHex(mute.wire_hex);
	assert.equal(usbMute.length, 48);
	assert.equal(usbMute[0], 0x02);
	assert.equal(usbMute[1], 0x40); // valid_flag0 mic volume enable
	assert.equal(usbMute[2], 0x02); // valid_flag1 power save enable
	assert.equal(usbMute[7], 0); // common[6] mic_volume
	assert.equal(usbMute[10], 0x10); // common[9] power_save_control bit4
	const btMute = fromHex(mute.wire_bt_hex);
	assert.equal(btMute.length, 78);
	assert.equal(btMute[0], 0x31);
	assert.equal(checkCrc32(PS_OUTPUT_CRC_SEED, btMute).ok, true);
	assert.equal(btMute[12], 0x10);
	assert.deepEqual(force.view().mic, { muted: true, mic_volume: 0, power_save_control: 0x10 });
	const parsed = parseOutputReport(mute.wire_hex);
	assert.ok(parsed.interpretations.some((r) => r.kind === "mic" && r.detail.muted === true));
	assert.equal(parsed.audio.mic_volume, 0);
	assert.equal(parsed.audio.audio_control, 0);

	// toggle again unmutes: mic_volume 64, bit4 cleared, flags stay set.
	const unmute = force.applyCommand("mic toggle");
	assert.equal(unmute.ok, true);
	assert.equal(unmute.interpretation.detail.muted, false);
	assert.equal(unmute.interpretation.detail.mic_volume, 64);
	assert.equal(unmute.valid_flags.flag0 & 0x40, 0x40);
	assert.equal(unmute.valid_flags.flag1 & 0x02, 0x02);
	const usbUnmute = fromHex(unmute.wire_hex);
	assert.equal(usbUnmute[2], 0x02);
	assert.equal(usbUnmute[7], 64);
	assert.equal(usbUnmute[10] & 0x10, 0);
	assert.equal(checkCrc32(PS_OUTPUT_CRC_SEED, fromHex(unmute.wire_bt_hex)).ok, true);
	assert.deepEqual(force.view().mic, { muted: false, mic_volume: 64, power_save_control: 0 });

	// explicit mute/unmute are idempotent
	const explicitMute = force.applyCommand("mic mute");
	assert.equal(explicitMute.interpretation.detail.muted, true);
	assert.equal(fromHex(explicitMute.wire_hex)[7], 0);
	const explicitMuteAgain = force.applyCommand("mic mute");
	assert.equal(explicitMuteAgain.interpretation.detail.muted, true);
	assert.equal(fromHex(explicitMuteAgain.wire_hex)[7], 0);
	const explicitUnmute = force.applyCommand("mic unmute");
	assert.equal(explicitUnmute.interpretation.detail.muted, false);
	assert.equal(fromHex(explicitUnmute.wire_hex)[7], 64);
	// flags accumulate with prior state (e.g. rumble) and history records command lines
	const rumble = force.applyCommand("rumble 10 20 30");
	assert.equal(rumble.valid_flags.flag0 & 0x40, 0x40);
	assert.equal(force.view().history.at(-1).command, "rumble 10 20 30");

	// reject invalid mic forms
	for (const [line, code] of [
		["mic", "E_SYNTAX"],
		["mic toggle extra", "E_SYNTAX"],
		["mic hold", "E_ARGUMENT"],
		["mic:toggle", "E_UNKNOWN"],
	]) {
		const bad = force.applyCommand(line);
		assert.equal(bad.ok, false, line);
		assert.equal(bad.code, code, line);
	}
});

test("trigger commands write correct blocks and flags", () => {
	const force = new ForceState();
	const r2 = force.applyCommand("trigger r2 feedback 1023 6");
	assert.equal(r2.valid_flags.flag0 & 0x04, 0x04);
	assert.equal(r2.valid_flags.flag0 & 0x08, 0);
	const usb = fromHex(r2.wire_hex);
	const r2Block = decodeTriggerEffect(usb.subarray(11, 22)); // common[10..20] -> usb[11..21]
	assert.equal(r2Block.mode, "feedback");
	assert.equal(r2Block.mask, 1023);
	assert.ok(r2Block.strengths.every((v) => v === 6));
	const l2 = force.applyCommand("trigger l2 simple-weapon 1 9 7");
	assert.equal(l2.valid_flags.flag0 & 0x08, 0x08);
	const view = force.view();
	assert.equal(view.triggers.l2.mode, "simple-weapon");
	assert.deepEqual(view.triggers.l2, { mode: "simple-weapon", start: 1, end: 9, strength: 7 });
	assert.equal(view.triggers.r2.mode, "feedback");
	const off = force.applyCommand("trigger l2 off");
	assert.equal(force.view().triggers.l2.mode, "off");
	assert.equal(off.valid_flags.flag0 & 0x08, 0x08);
});

test("stop-all clears motors/triggers and only rumble valid flag bits", () => {
	const force = new ForceState();
	force.applyCommand("rumble 200 120 100");
	force.applyCommand("trigger r2 weapon 0 9 5");
	force.applyCommand("trigger l2 vibration 1023 7 100");
	force.applyCommand("lightbar 255 140 0");
	force.applyCommand("audio path speaker");
	force.applyCommand("audio preamp 3");
	const before = force.view().valid_flags;
	const result = force.applyCommand("stop-all");
	assert.equal(result.ok, true);
	assert.equal(result.interpretation.kind, "stop-all");
	assert.equal(result.valid_flags.flag0 & 0x0f, 0);
	assert.equal(result.valid_flags.flag2 & 0x04, 0);
	assert.equal(result.valid_flags.flag1 & 0x04, 0x04); // lightbar preserved
	assert.equal(result.valid_flags.flag2 & 0x02, 0x02); // lightbar setup preserved
	assert.equal(result.valid_flags.flag0 & 0x80, 0x80); // audio control preserved
	assert.equal(result.valid_flags.flag1 & 0x80, 0x80); // audio control2 preserved
	const view = force.view();
	assert.deepEqual(view.motors, { left: 0, right: 0 });
	assert.equal(view.triggers.l2.mode, "off");
	assert.equal(view.triggers.r2.mode, "off");
	assert.deepEqual(view.lightbar, { red: 255, green: 140, blue: 0 });
	assert.equal(view.audio.path, "speaker");
	assert.equal(view.audio.preamp_gain, 3);
	assert.ok(before.flag0 & 0x0f);
});

test("parseOutputReport accepts USB 48..63 and BT 78, rejects bad CRC/length", () => {
	const force = new ForceState();
	const result = force.applyCommand("rumble 40 80 100");
	const usb = fromHex(result.wire_hex);
	const padded = new Uint8Array(63);
	padded.set(usb);
	const parsedUsb = parseOutputReport(padded);
	assert.equal(parsedUsb.transport, "usb");
	assert.equal(parsedUsb.length, 63);
	assert.deepEqual(parsedUsb.motors, { left: 40, right: 80 });
	assert.equal(parsedUsb.trailing_hex.length, 30);
	const parsedBt = parseOutputReport(fromHex(result.wire_bt_hex));
	assert.equal(parsedBt.transport, "bt");
	assert.equal(parsedBt.length, 78);
	assert.equal(parsedBt.tag, 0x10);
	assert.equal(parsedBt.crc_ok, true);
	assert.deepEqual(parsedBt.motors, { left: 40, right: 80 });
	assert.equal(parsedBt.framing, "kernel-sdl");
	assert.ok(parsedBt.interpretations.some((r) => r.kind === "rumble" && r.detail.left === 40));

	// DS4Windows BT header [0x02] places the common block at byte 2 instead of byte 3.
	const lb = force.applyCommand("lightbar 255 140 0");
	const lbCommon = fromHex(lb.wire_hex).subarray(1, 48);
	const dw = new Uint8Array(74);
	dw[0] = 0x31;
	dw[1] = 0x02;
	dw.set(lbCommon, 2);
	const parsedDw = parseOutputReport(appendCrc32(PS_OUTPUT_CRC_SEED, dw));
	assert.equal(parsedDw.framing, "ds4windows");
	assert.deepEqual(parsedDw.lightbar, { red: 255, green: 140, blue: 0 });
	const bad = fromHex(result.wire_bt_hex);
	bad[10] ^= 0xff;
	assert.throws(() => parseOutputReport(bad), /CRC mismatch/);
	assert.equal(parsedDw.crc_ok, true);
	assert.throws(() => parseOutputReport(new Uint8Array(47)), /expected 48..63/);
	assert.throws(() => parseOutputReport(new Uint8Array(64)), /expected 48..63/);
	assert.throws(() => parseOutputReport(new Uint8Array(79)), /expected 48..63/);
	const wrongId = new Uint8Array(48);
	wrongId[0] = 0x03;
	assert.throws(() => parseOutputReport(wrongId), /not 0x02/);
	const wrongBtId = new Uint8Array(BT_OUTPUT_BYTES);
	wrongBtId[0] = 0x32;
	assert.throws(() => parseOutputReport(wrongBtId), /not 0x31/);
	const shortBt = new Uint8Array(BT_OUTPUT_BYTES - 1);
	shortBt[0] = 0x31;
	assert.throws(() => parseOutputReport(shortBt), /expected 48..63/);
});

test("interpretCommon reports trigger/audio/player-leds/haptic records", () => {
	const common = new Uint8Array(47);
	common[0] = 0x04 | 0x08 | 0x80 | 0x20;
	common[1] = 0x10 | 0x40 | 0x80;
	common[5] = 99;
	common[7] = 0x30;
	common.set(encodeTriggerEffect({ mode: "feedback", mask: 1, strength: 2 }), 10);
	common.set(encodeTriggerEffect({ mode: "off" }), 21);
	common[36] = 3;
	common[37] = 2;
	common[43] = 0x0a;
	const records = interpretCommon(common);
	const kinds = records.map((r) => r.kind);
	assert.ok(kinds.includes("trigger"));
	assert.ok(kinds.includes("player-leds"));
	assert.ok(kinds.includes("haptic-power"));
	assert.ok(kinds.includes("audio"));
	const r2 = records.find((r) => r.kind === "trigger" && r.detail.side === "r2");
	assert.equal(r2.detail.effect.mode, "feedback");
});
