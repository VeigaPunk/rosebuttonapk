import test from "node:test";
import assert from "node:assert/strict";
import {
	ANDROID_KEYCODES,
	defaultProfile,
	GyroMapper,
	parseProfileToml,
	PLAYER_LED_MASKS,
	PROFILE_CONTROLS,
	ProfileSession,
	profileCheckSummary,
	resolveAction,
	resolveControlMapping,
	resolvePress,
	ScrollMapper,
	StickMouse,
	TouchpadPointer,
} from "../src/profile.mjs";

const SAMPLE_TOML = `
# comment at top
profiles = 3
long_press_ms = 500
profile_lightbar = [[255,0,0],[0,255,0],[0,0,255]]

[buttons]
cross = "android:key:enter"
cross_long = "android:key:escape"
circle = "android:text:hello world"
square = "android:tap:100,200"
triangle = "android:swipe:1,2,3,4,300"
l1 = "android:am:start -n com.example/.MainActivity"
r1 = "android:am:broadcast com.example.ACTION"
l2 = "bridge:rumble 0 96 60"
r2 = "rumble:10,20,30"
l3 = "profile:next"
r3 = "launcher:godspeed"
ps = "mouse:left"
touchpad = "hold:mouse:right"
mute = "repeat:android:key:volume-up"
dpad_up = "seq:android:key:enter android:key:tab"
dpad_down = 'macro:+enter ~100 "hi there" -enter'
dpad_left = "text:abc def"
dpad_right = "line:xyz"
share = "mic:toggle"
options = "android:keycode:66"
l2_full = "profile:prev"
r2_full = "profile:2"

[profile_1]
cross = "back"

[launchers.godspeed]
text = "hello"
enter = true

[touchpad]
enabled = true
sensitivity = 1.0
acceleration = true

[stick_mouse]
enabled = true
sensitivity = 7.0
dead_zone = 6

[scroll]
dead_zone = 20
sensitivity = 1.0
horizontal = true

[gyro]
enabled = false
sensitivity = 12.0
dead_zone = 1.5
activate = ""
invert_x = false
invert_y = false

[lightbar]
r = 255
g = 140
b = 0

[rumble]
on_profile_switch = true
`;

test("TOML-subset parser and profile defaults", () => {
	const parsed = parseProfileToml(SAMPLE_TOML);
	assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
	const p = parsed.profile;
	assert.equal(p.profiles, 3);
	assert.equal(p.long_press_ms, 500);
	assert.deepEqual(p.profile_lightbar, [
		[255, 0, 0],
		[0, 255, 0],
		[0, 0, 255],
	]);
	assert.deepEqual(p.lightbar, { red: 255, green: 140, blue: 0 });
	assert.deepEqual(p.touchpad, { enabled: true, sensitivity: 1, acceleration: true });
	assert.deepEqual(p.stick_mouse, { enabled: true, sensitivity: 7, dead_zone: 6 });
	assert.deepEqual(p.scroll, { dead_zone: 20, sensitivity: 1, horizontal: true });
	assert.deepEqual(p.gyro, {
		enabled: false,
		sensitivity: 12,
		dead_zone: 1.5,
		activate: "",
		invert_x: false,
		invert_y: false,
	});
	assert.deepEqual(p.rumble, { on_profile_switch: true });
	assert.deepEqual(p.launchers.godspeed, { text: "hello", enter: true });
	assert.equal(p.profile_maps.length, 3);
	assert.equal(p.profile_maps[0].cross, "android:key:enter");
	assert.equal(p.profile_maps[1].cross, "back");
	assert.deepEqual(p.profile_maps[2], {});
	assert.equal(PROFILE_CONTROLS.length, 21);
	assert.equal(p.name, "android");

	const def = defaultProfile();
	assert.equal(def.profiles, 2);
	assert.equal(def.long_press_ms, 750);
	assert.deepEqual(def.lightbar, { red: 255, green: 140, blue: 0 });
	assert.deepEqual(def.launchers.godspeed, { text: "| godspeed", enter: true });
	assert.equal(def.profile_maps.length, 2);
	assert.deepEqual(PLAYER_LED_MASKS, [0x04, 0x0a, 0x1b, 0x1f, 0x15]);

	// PS defaults to profile:next unless explicitly mapped; explicit "" is unmapped
	assert.equal(resolveControlMapping(def, "ps", 0).base.action.kind, "next");
	const psEmpty = parseProfileToml("[buttons]\nps = \"\"\n").profile;
	assert.equal(resolveControlMapping(psEmpty, "ps", 0).base.action, null);
	const psLongOnly = parseProfileToml("profiles = 2\n[buttons]\nps_long = \"android:key:escape\"\n").profile;
	assert.equal(resolveControlMapping(psLongOnly, "ps", 0).base.action.kind, "next");

	const summary = profileCheckSummary(p);
	assert.equal(summary.ok, undefined);
	assert.equal(summary.profiles, 3);
	assert.equal(summary.buttons, 21);
	assert.deepEqual(summary.mappings, [21, 1, 0]);
	assert.deepEqual(summary.launchers, ["godspeed"]);
});

test("action grammar resolution produces contract action JSON", () => {
	const p = parseProfileToml(SAMPLE_TOML).profile;
	const resolve = (control, profileIndex = 0) => {
		const m = resolveControlMapping(p, control, profileIndex);
		assert.equal(m.ok, true, `${control}: ${m.error}`);
		return m.base;
	};
	const cross = resolve("cross");
	assert.deepEqual(cross.action, {
		raw: "android:key:enter",
		type: "android",
		kind: "key",
		keycode: 66,
		name: "enter",
	});
	assert.equal(cross.android_command, "input keyevent 66");
	assert.equal(cross.bridge_command, null);
	assert.equal(cross.pointer, null);
	const crossLong = resolveControlMapping(p, "cross", 0).long;
	assert.equal(crossLong.action.keycode, 111);
	assert.equal(crossLong.android_command, "input keyevent 111");

	assert.equal(resolve("circle").android_command, "input text hello%sworld");
	assert.equal(resolve("square").android_command, "input tap 100 200");
	assert.deepEqual(resolve("square").action, {
		raw: "android:tap:100,200",
		type: "android",
		kind: "tap",
		x: 100,
		y: 200,
	});
	assert.equal(resolve("triangle").android_command, "input swipe 1 2 3 4 300");
	assert.equal(resolve("l1").android_command, "am start -n com.example/.MainActivity");
	assert.equal(resolve("l1").action.kind, "am-start");
	assert.equal(resolve("r1").android_command, "am broadcast -a com.example.ACTION");
	assert.equal(resolve("l2").bridge_command, "rumble 0 96 60");
	assert.equal(resolve("l2").action.type, "bridge");
	assert.equal(resolve("r2").bridge_command, "rumble 10 20 30");
	assert.equal(resolve("r2").action.kind, "rumble");
	assert.deepEqual(resolve("l3").action, { raw: "profile:next", type: "profile", kind: "next" });
	assert.equal(resolve("r3").android_command, "input text hello; sleep 0.016; input keyevent 66");
	assert.equal(resolve("r3").action.kind, "launcher");
	assert.deepEqual(resolve("ps").pointer, { dx: 0, dy: 0, button: "left" });
	assert.equal(resolve("touchpad").action.kind, "hold");
	assert.deepEqual(resolve("touchpad").pointer, { dx: 0, dy: 0, button: "right" });
	const repeat = resolve("mute");
	assert.equal(repeat.action.type, "repeat");
	assert.equal(repeat.action.delay_ms, 300);
	assert.equal(repeat.action.interval_ms, 100);
	assert.equal(repeat.action.inner.keycode, 24);
	assert.equal(repeat.android_command, "input keyevent 24");
	const seq = resolve("dpad_up");
	assert.equal(seq.action.kind, "seq");
	assert.equal(seq.action.actions.length, 2);
	assert.equal(seq.android_command, "input keyevent 66; input keyevent 61");
	const macro = resolve("dpad_down");
	assert.equal(macro.action.kind, "macro");
	assert.deepEqual(macro.action.steps, [
		{ type: "down", key: "enter" },
		{ type: "wait", ms: 100 },
		{ type: "text", text: "hi there" },
		{ type: "up", key: "enter" },
	]);
	assert.equal(macro.android_command, "input keyevent 66; sleep 0.100; input text hi%sthere; input keyevent 66");
	assert.equal(resolve("dpad_left").android_command, "input text abc%sdef");
	assert.equal(resolve("dpad_right").android_command, "input text xyz; sleep 0.016; input keyevent 66");
	assert.equal(resolve("share").bridge_command, "mic toggle");
	assert.equal(resolve("share").action.kind, "mic-toggle");
	// bridge:mic toggle is accepted by the strict bridge command grammar
	const micBridge = resolveAction(p, "bridge:mic toggle");
	assert.equal(micBridge.ok, true);
	assert.equal(micBridge.bridge_command, "mic toggle");
	assert.equal(resolve("options").action.keycode, 66);
	assert.equal(resolve("options").action.name, null);
	assert.equal(resolve("l2_full").action.kind, "prev");
	assert.deepEqual(resolve("r2_full").action, { raw: "profile:2", type: "profile", kind: "select", profile: 2 });
	// bare Android alias in profile_1
	assert.equal(resolve("cross", 1).android_command, "input keyevent 4");
	assert.equal(resolve("cross", 1).action.name, "back");

	// text with spaces becomes %s
	const esc = resolveAction(p, "android:text:tab here");
	assert.equal(esc.ok, true);
	assert.equal(esc.android_command, "input text tab%shere");
	assert.equal(resolveAction(p, 'macro:+enter "a\\"b" -enter').ok, true);
	assert.equal(ANDROID_KEYCODES["volume-up"], 24);

	// shell metacharacters are quoted so android_command is safe for su -c
	assert.equal(resolveAction(p, "text:a;id").android_command, "input text 'a;id'");
	assert.equal(
		resolveAction(p, "line:a && id").android_command,
		"input text 'a%s&&%sid'; sleep 0.016; input keyevent 66",
	);
	assert.equal(resolveAction(p, "android:text:it's").android_command, "input text 'it'\\''s'");
	assert.equal(
		resolveAction(p, "android:am:start -n pkg.$x/act").android_command,
		"am start -n 'pkg.$x/act'",
	);
	// empty quoted macro text and single-line text violations are rejected; unknown macro keys too
	const emptyText = resolveAction(p, 'macro:+enter "" -enter');
	assert.equal(emptyText.ok, false);
	assert.match(emptyText.error, /empty quoted text/);
	assert.equal(resolveAction(p, "android:text:a\nb").ok, false);
	assert.equal(resolveAction(p, "text:a\nb").ok, false);
	assert.equal(resolveAction(p, "line:a\nb").ok, false);
	assert.equal(resolveAction(p, "macro:+nope").ok, false);
	assert.equal(resolveAction(p, "macro:+constructor").ok, false);
	assert.equal(resolveAction(p, "android:key:toString").ok, false);
	assert.equal(resolveAction(p, "constructor").ok, false);
	// rumble ms=0 maps to stop, matching the checker and Android resolver
	const r0 = resolveAction(p, "rumble:10,20,0");
	assert.equal(r0.ok, true);
	assert.equal(r0.bridge_command, "rumble stop");
	assert.equal(r0.action.duration_ms, 0);
	// seq exposes structured steps for non-android elements
	const seqMouse = resolveAction(p, "seq:mouse:left mouse:right");
	assert.equal(seqMouse.ok, true);
	assert.equal(seqMouse.android_command, null);
	assert.equal(seqMouse.bridge_command, null);
	assert.equal(seqMouse.action.steps.length, 2);
	assert.deepEqual(seqMouse.action.steps[0].pointer, { dx: 0, dy: 0, button: "left" });
	const seqBridge = resolveAction(p, "seq:bridge:stop-all bridge:stop-all");
	assert.equal(seqBridge.ok, true);
	assert.equal(seqBridge.bridge_command, null);
	assert.equal(seqBridge.action.steps[0].bridge_command, "stop-all");
});

test("invalid profiles are rejected with errors", () => {
	const bad = [
		["unknown table", "[foo]\na = 1\n", /unknown table/],
		["profiles range", "profiles = 6\n", /profiles must be an integer 1\.\.5/],
		["long_press type", "long_press_ms = \"x\"\n", /long_press_ms/],
		["profile_lightbar shape", "profile_lightbar = [[1,2]]\n", /profile_lightbar/],
		["unknown button", "[buttons]\nnot_a_button = \"text:x\"\n", /unknown button/],
		["duplicate key", "[buttons]\ncross = \"text:a\"\ncross = \"text:b\"\n", /duplicate key/],
		["top-level after table", "[buttons]\ncross = \"text:a\"\nprofiles = 3\n", /top-level key/],
		["bad long profile", "[buttons]\ncross = \"text:a\"\ncross_long = \"profile:next\"\n", /_long cannot be/],
		["bad long repeat", "[buttons]\ncross = \"text:a\"\ncross_long = \"repeat:android:key:enter\"\n", /_long cannot be/],
		["bad long hold", "[buttons]\ncross = \"text:a\"\ncross_long = \"hold:mouse:left\"\n", /_long cannot be/],
		["bad long seq profile", "[buttons]\ncross = \"text:a\"\ncross_long = \"seq:android:key:enter profile:next\"\n", /_long cannot be/],
		["bad long seq repeat", "[buttons]\ncross = \"text:a\"\ncross_long = \"seq:android:key:enter repeat:android:key:tab\"\n", /_long cannot be/],
		["newline android text", "[buttons]\ncircle = \"android:text:a\\nb\"\n", /single-line/],
		["unsafe am", "[buttons]\nl1 = \"android:am:start -n pkg/act;rm\"\n", /unsafe|target/],
		["empty android text", "[buttons]\ncircle = \"android:text:\"\n", /non-empty/],
		["swipe zero duration", "[buttons]\nshare = \"android:swipe:1,2,3,4,0\"\n", /swipe/],
		["swipe long duration", "[buttons]\nshare = \"android:swipe:1,2,3,4,60001\"\n", /swipe/],
		["unknown android key", "[buttons]\ncross = \"android:key:nope\"\n", /unknown android key/],
		["unknown action", "[buttons]\ncross = \"bogus:x\"\n", /unknown action/],
		["missing launcher", "[buttons]\nr3 = \"launcher:nope\"\n", /no non-empty text/],
		["bad gyro activate", "[gyro]\nactivate = \"nope\"\n", /not a known control/],
		["unknown lightbar key", "[lightbar]\nx = 1\n", /unknown key/],
		["bad macro escape", "[buttons]\ncross = 'macro:\"a\\n\"'\n", /macro text only supports/],
		["bad macro wait", "[buttons]\ncross = \"macro:~5001\"\n", /0\.\.5000/],
		["bad macro key", "[buttons]\ncross = \"macro:+nope\"\n", /unknown macro key/],
		["bad macro boundary wait", "[buttons]\ncross = \"macro:~100+enter\"\n", /separated by whitespace/],
		["bad macro boundary text", "[buttons]\ncross = 'macro:\"a\"+enter'\n", /separated by whitespace/],
		["prototype android key", "[buttons]\ncross = \"android:key:toString\"\n", /unknown android key/],
		["prototype bare alias", "[buttons]\ncross = \"constructor\"\n", /unknown action/],
		["inactive profile mapping", "profiles = 2\n[profile_2]\ncross = \"bogus:x\"\n", /profile 3 cross: unknown action/],
		["seq single", "[buttons]\ncross = \"seq:android:key:enter\"\n", /2 or more/],
		["unterminated string", "[buttons]\ncross = \"text:abc\n", /unterminated/],
		["unknown table key", "[touchpad]\nfoo = true\n", /unknown key/],
		["invalid value", "[buttons]\ncross = 123\n", /must be a string/],
	];
	for (const [name, toml, pattern] of bad) {
		const res = parseProfileToml(toml);
		assert.equal(res.ok, false, `${name} should fail`);
		assert.ok(res.errors.length > 0, `${name} should have errors`);
		const text = res.errors.map((e) => e.message).join("; ");
		assert.match(text, pattern, `${name}: ${text}`);
	}
	// base repeat/hold ignore _long (not an error), even when the _long action is invalid
	const ignored = parseProfileToml(
		"[buttons]\nmute = \"repeat:android:key:enter\"\nmute_long = \"android:key:escape\"\ntouchpad = \"hold:mouse:left\"\ntouchpad_long = \"android:key:enter\"\n",
	);
	assert.equal(ignored.ok, true, JSON.stringify(ignored.errors));
	assert.equal(resolveControlMapping(ignored.profile, "mute", 0).longIgnored, true);
	assert.equal(resolveControlMapping(ignored.profile, "mute", 0).long, null);
	assert.equal(resolveControlMapping(ignored.profile, "touchpad", 0).longIgnored, true);
	const ignoredInvalid = parseProfileToml(
		"[buttons]\nmute = \"repeat:android:key:enter\"\nmute_long = \"bogus:x\"\ntouchpad = \"hold:mouse:left\"\ntouchpad_long = \"profile:next\"\n",
	);
	assert.equal(ignoredInvalid.ok, true, JSON.stringify(ignoredInvalid.errors));
	assert.equal(resolveControlMapping(ignoredInvalid.profile, "mute", 0).longIgnored, true);
});

test("ProfileSession long press, short release, repeat and hold state machines", () => {
	const p = parseProfileToml(SAMPLE_TOML).profile;
	const session = new ProfileSession(p);
	const press = session.press("cross", 0);
	assert.equal(press.fired, false);
	assert.equal(press.pending_long, true);
	assert.equal(press.action.keycode, 66);
	assert.deepEqual(session.update(499), []);
	const fired = session.update(500);
	assert.equal(fired.length, 1);
	assert.equal(fired[0].event, "long");
	assert.equal(fired[0].action.keycode, 111);
	assert.equal(fired[0].long, true);
	assert.deepEqual(session.update(700), []);
	const rel = session.release("cross", 800);
	assert.equal(rel.fired, false);
	assert.equal(rel.consumed_by_long, true);
	assert.equal(rel.action, null);

	const shortSession = new ProfileSession(p);
	assert.equal(shortSession.press("cross", 0).fired, false);
	const shortRel = shortSession.release("cross", 200);
	assert.equal(shortRel.fired, true);
	assert.equal(shortRel.fired_on_release, true);
	assert.equal(shortRel.action.keycode, 66);

	// release after the long threshold without an update tick still resolves to the long action
	const lateSession = new ProfileSession(p);
	assert.equal(lateSession.press("cross", 0).fired, false);
	const lateRel = lateSession.release("cross", 600);
	assert.equal(lateRel.fired, true);
	assert.equal(lateRel.long, true);
	assert.equal(lateRel.action.keycode, 111);

	const repeatSession = new ProfileSession(p);
	const rp = repeatSession.press("mute", 0);
	assert.equal(rp.fired, false);
	assert.equal(rp.repeat_pending, true);
	// The second frame only confirms the press; the first repeat fires at 300 ms.
	assert.deepEqual(repeatSession.update(4), []);
	assert.deepEqual(repeatSession.update(200), []);
	const first = repeatSession.update(300);
	assert.equal(first.length, 1);
	assert.equal(first[0].event, "repeat");
	assert.equal(first[0].action.keycode, 24);
	assert.deepEqual(repeatSession.update(350), []);
	const second = repeatSession.update(400);
	assert.equal(second.length, 1);
	assert.deepEqual(repeatSession.update(420), []);
	const rr = repeatSession.release("mute", 430);
	assert.equal(rr.repeat_release, true);
	assert.equal(rr.fired, false);

	// Late confirmation at >= 300 ms fires once and then obeys the 100 ms interval.
	const lateRepeat = new ProfileSession(p);
	lateRepeat.press("mute", 0);
	assert.equal(lateRepeat.update(400).length, 1);
	assert.deepEqual(lateRepeat.update(404), []);
	assert.equal(lateRepeat.update(500).length, 1);

	const holdSession = new ProfileSession(p);
	const hp = holdSession.press("touchpad", 0);
	assert.equal(hp.fired, true);
	assert.equal(hp.action.kind, "hold");
	assert.deepEqual(hp.pointer, { dx: 0, dy: 0, button: "right" });
	const hr = holdSession.release("touchpad", 100);
	assert.equal(hr.fired, true);
	assert.equal(hr.hold_release, true);

	const unmapped = new ProfileSession(p);
	const up = unmapped.press("l1", 0);
	assert.equal(up.fired, true);
	const release = unmapped.release("l1", 10);
	assert.equal(release.fired, false);
	assert.equal(unmapped.release("l1", 20).fired, false);

	// hold/repeat release removes the slot (double release is harmless)
	const doubleHold = new ProfileSession(p);
	doubleHold.press("touchpad", 0);
	assert.equal(doubleHold.release("touchpad", 10).hold_release, true);
	assert.equal(doubleHold.release("touchpad", 20).fired, false);
	const doubleRepeat = new ProfileSession(p);
	doubleRepeat.press("mute", 0);
	assert.equal(doubleRepeat.release("mute", 10).repeat_release, true);
	assert.equal(doubleRepeat.release("mute", 20).fired, false);

	// long_press_ms = 0 fires the long action on the press frame
	const zeroLong = parseProfileToml(
		"long_press_ms = 0\n[buttons]\ncross = \"android:key:enter\"\ncross_long = \"android:key:escape\"\n",
	).profile;
	const zeroSession = new ProfileSession(zeroLong);
	const zeroPress = zeroSession.press("cross", 0);
	assert.equal(zeroPress.fired, true);
	assert.equal(zeroPress.event, "long");
	assert.equal(zeroPress.action.keycode, 111);
	assert.equal(zeroSession.release("cross", 10).consumed_by_long, true);

	// base profile: + _long defers the switch; short release switches, long fires long
	const psLong = parseProfileToml(
		"profiles = 2\n[buttons]\nps = \"profile:next\"\nps_long = \"android:key:escape\"\n",
	).profile;
	const psShort = new ProfileSession(psLong);
	const psPress = psShort.press("ps", 0);
	assert.equal(psPress.fired, false);
	assert.equal(psPress.pending_long, true);
	assert.equal(psShort.profileState().active, 0);
	const psRelease = psShort.release("ps", 100);
	assert.equal(psRelease.fired, true);
	assert.equal(psRelease.side_effects.profile_switched, true);
	assert.equal(psShort.profileState().active, 1);
	const psLongSession = new ProfileSession(psLong);
	assert.equal(psLongSession.press("ps", 0).pending_long, true);
	const psFired = psLongSession.update(750);
	assert.equal(psFired.length, 1);
	assert.equal(psFired[0].action.keycode, 111);
	assert.equal(psLongSession.profileState().active, 0);
	assert.equal(psLongSession.release("ps", 800).consumed_by_long, true);
});

test("profile switching updates LEDs/lightbar and triggers rumble-on-switch", () => {
	const switchToml = `
profiles = 3
profile_lightbar = [[255,0,0],[0,255,0],[0,0,255]]
[buttons]
l3 = "profile:next"
l2_full = "profile:prev"
r2_full = "profile:2"
[profile_1]
l3 = "profile:next"
l2_full = "profile:prev"
r2_full = "profile:2"
[profile_2]
l3 = "profile:next"
l2_full = "profile:prev"
r2_full = "profile:2"
[rumble]
on_profile_switch = true
`;
	const parsedSwitch = parseProfileToml(switchToml);
	assert.equal(parsedSwitch.ok, true, JSON.stringify(parsedSwitch.errors));
	const p = parsedSwitch.profile;
	const session = new ProfileSession(p);
	assert.deepEqual(session.profileState(), {
		active: 0,
		profile: 1,
		player_leds_mask: 0x04,
		lightbar: { red: 255, green: 0, blue: 0 },
	});
	const first = session.press("l3", 0);
	assert.equal(first.fired, true);
	assert.equal(first.profile, 2);
	assert.equal(first.side_effects.profile_switched, true);
	assert.equal(first.side_effects.player_leds_mask, 0x0a);
	assert.deepEqual(first.side_effects.lightbar, { red: 0, green: 255, blue: 0 });
	assert.equal(first.side_effects.bridge_command, "rumble 0 96 60");
	session.release("l3", 10);
	const second = session.press("l3", 20);
	assert.equal(second.profile, 3);
	assert.equal(second.side_effects.player_leds_mask, 0x1b);
	assert.deepEqual(second.side_effects.lightbar, { red: 0, green: 0, blue: 255 });
	session.release("l3", 30);
	const wrapped = session.press("l3", 40);
	assert.equal(wrapped.profile, 1);
	assert.equal(wrapped.side_effects.player_leds_mask, 0x04);
	assert.deepEqual(wrapped.side_effects.lightbar, { red: 255, green: 0, blue: 0 });
	session.release("l3", 50);
	const prev = session.press("l2_full", 60);
	assert.equal(prev.profile, 3);
	assert.equal(prev.side_effects.player_leds_mask, 0x1b);
	session.release("l2_full", 70);
	const select = session.press("r2_full", 80);
	assert.equal(select.profile, 2);
	assert.deepEqual(select.side_effects.lightbar, { red: 0, green: 255, blue: 0 });
	session.release("r2_full", 90);
	// same profile selection is a no-op
	const noop = session.press("r2_full", 100);
	assert.equal(noop.fired, false);
	assert.equal(noop.side_effects, undefined);
	// fallback lightbar when profile_lightbar has no entry
	const p2 = parseProfileToml("profiles = 3\n[buttons]\nl3 = \"profile:next\"\n[lightbar]\nr = 10\ng = 20\nb = 30\n").profile;
	const s2 = new ProfileSession(p2);
	const sw = s2.press("l3", 0);
	assert.deepEqual(sw.side_effects.lightbar, { red: 10, green: 20, blue: 30 });
	assert.equal(sw.side_effects.bridge_command, null);
});

test("stateless resolvePress mirrors long-press decisions", () => {
	const p = parseProfileToml(SAMPLE_TOML).profile;
	const pressShort = resolvePress(p, "cross", "press", 100);
	assert.equal(pressShort.ok, true);
	assert.equal(pressShort.event, "press");
	assert.equal(pressShort.profile, 1);
	assert.equal(pressShort.action.keycode, 66);
	assert.equal(pressShort.fires_on_release, true);
	const pressLong = resolvePress(p, "cross", "press", 600);
	assert.equal(pressLong.action.keycode, 111);
	assert.equal(pressLong.long, true);
	const releaseLong = resolvePress(p, "cross", "release", 600);
	assert.equal(releaseLong.action, null);
	assert.equal(releaseLong.consumed_by_long, true);
	const releaseShort = resolvePress(p, "cross", "release", 100);
	assert.equal(releaseShort.action.keycode, 66);
	assert.equal(releaseShort.fired_on_release, true);
	const unmapped = resolvePress(p, "l1", "press", 0, { profileIndex: 2 });
	assert.equal(unmapped.ok, true);
	assert.equal(unmapped.unmapped, true);
	assert.equal(unmapped.action, null);
	// Profile-switch base with _long arms the long threshold and fires base on short release.
	const psProfile = parseProfileToml(
		'profiles = 2\n[buttons]\nps = "profile:next"\nps_long = "android:key:escape"\n',
	).profile;
	const psShort = resolvePress(psProfile, "ps", "press", 100);
	assert.equal(psShort.action.kind, "next");
	assert.equal(psShort.fires_on_release, true);
	assert.equal(psShort.pending_long, true);
	const psLong = resolvePress(psProfile, "ps", "press", 800);
	assert.equal(psLong.action.keycode, 111);
	assert.equal(psLong.long, true);
	const psRel = resolvePress(psProfile, "ps", "release", 100);
	assert.equal(psRel.action.kind, "next");
	assert.equal(psRel.fired_on_release, true);
	const badEvent = resolvePress(p, "cross", "tap", 0);
	assert.equal(badEvent.ok, false);
	assert.equal(badEvent.code, "E_ARGUMENT");
	const badControl = resolvePress(p, "not_a_control", "press", 0);
	assert.equal(badControl.ok, false);
	assert.equal(badControl.code, "E_ARGUMENT");
	const badProfile = resolvePress(p, "cross", "press", 0, { profileIndex: 5 });
	assert.equal(badProfile.ok, false);
	assert.equal(badProfile.code, "E_ARGUMENT");
});

test("TouchpadPointer omegag algorithm: first frame, acceleration, subpixel carry, click suppression, slot handoff", () => {
	const ptr = new TouchpadPointer({ enabled: true, sensitivity: 1, acceleration: true });
	const c = (slot, active, x, y) => {
		const arr = [
			{ active: false, x: 0, y: 0 },
			{ active: false, x: 0, y: 0 },
		];
		if (active) arr[slot] = { active: true, x, y };
		return arr;
	};
	assert.equal(ptr.feed(c(0, true, 100, 100), { nowMs: 0 }), null);
	// 10 raw units in 10 ms = 1000 raw units/s; gain = 0.35 + 1.25*smoothstep((1000-300)/3700)
	const t = (1000 - 300) / 3700;
	const gain = 0.35 + 1.25 * (t * t * (3 - 2 * t));
	const move = ptr.feed(c(0, true, 110, 100), { nowMs: 10 });
	assert.deepEqual(move, { dx: Math.trunc(10 * gain), dy: 0 });
	// fast flick: 100 units in 10 ms = 10000 raw/s -> gain 1.6 -> 160 px
	const fast = new TouchpadPointer({ enabled: true, sensitivity: 1, acceleration: true });
	fast.feed(c(0, true, 0, 0), { nowMs: 0 });
	assert.deepEqual(fast.feed(c(0, true, 100, 0), { nowMs: 10 }), { dx: 160, dy: 0 });
	// unaccelerated mode: raw 3 x sensitivity 10 = 30
	const lin = new TouchpadPointer({ enabled: true, sensitivity: 10, acceleration: false });
	lin.feed(c(0, true, 100, 100), { nowMs: 0 });
	assert.deepEqual(lin.feed(c(0, true, 103, 102), { nowMs: 10 }), { dx: 30, dy: 20 });
	// click suppression: click frame + next 2 frames suppressed, 4th moves
	const sup = new TouchpadPointer({ enabled: true, sensitivity: 1, acceleration: false });
	assert.equal(sup.feed(c(0, true, 100, 100), { click: false, nowMs: 0 }), null);
	assert.equal(sup.feed(c(0, true, 110, 100), { click: true, nowMs: 10 }), null);
	assert.equal(sup.feed(c(0, true, 120, 100), { click: false, nowMs: 20 }), null);
	assert.equal(sup.feed(c(0, true, 130, 100), { click: false, nowMs: 30 }), null);
	assert.deepEqual(sup.feed(c(0, true, 140, 100), { click: false, nowMs: 40 }), { dx: 10, dy: 0 });
	// slot handoff starts fresh without jump; tracked slot is not stolen by slot 0
	const hand = new TouchpadPointer({ enabled: true, sensitivity: 1, acceleration: false });
	const two = (s0, s1) => [s0 ?? { active: false, x: 0, y: 0 }, s1 ?? { active: false, x: 0, y: 0 }];
	assert.equal(hand.feed(two({ active: true, x: 100, y: 100 }, { active: true, x: 500, y: 500 }), { nowMs: 0 }), null);
	assert.deepEqual(
		hand.feed(two({ active: true, x: 110, y: 100 }, { active: true, x: 520, y: 520 }), { nowMs: 10 }),
		{ dx: 10, dy: 0 },
	);
	// slot0 lifts, slot1 active -> switch resets, first frame still
	assert.equal(hand.feed(two(null, { active: true, x: 530, y: 530 }), { nowMs: 20 }), null);
	assert.deepEqual(hand.feed(two(null, { active: true, x: 540, y: 530 }), { nowMs: 30 }), { dx: 10, dy: 0 });
	// no active contact resets
	assert.equal(hand.feed(two(null, null), { nowMs: 40 }), null);
	assert.equal(hand.feed(two(null, { active: true, x: 540, y: 530 }), { nowMs: 50 }), null);
	// accepts input.touch style active contacts with slot field
	const fromInput = new TouchpadPointer({ enabled: true, sensitivity: 1, acceleration: false });
	assert.equal(fromInput.feed([{ slot: 1, active: true, x: 10, y: 10 }], { nowMs: 0 }), null);
	assert.deepEqual(fromInput.feed([{ slot: 1, active: true, x: 20, y: 10 }], { nowMs: 10 }), { dx: 10, dy: 0 });
	// disabled
	const off = new TouchpadPointer({ enabled: false });
	assert.equal(off.feed(c(0, true, 10, 10), { nowMs: 0 }), null);
});

test("StickMouse, ScrollMapper and GyroMapper match omegag math", () => {
	const stick = new StickMouse({ enabled: true, sensitivity: 7, dead_zone: 6 });
	assert.equal(stick.feed(130, 128), null); // inside per-axis dead zone, resets
	assert.equal(stick.feed(123, 122), null); // dx -5 zeroed, dy -6 passes but <1 px -> accum
	let moved = null;
	for (let i = 0; i < 40; i++) moved = stick.feed(255, 128) ?? moved;
	assert.deepEqual(stick.feed(255, 128), { dx: 7, dy: 0 });
	assert.equal(stick.feed(128, 128), null);
	// curve 0.5^1.7 * 7 = 2.15 px per frame
	const curveStick = new StickMouse({ enabled: true, sensitivity: 7, dead_zone: 6 });
	const expected = Math.trunc(Math.sign(64 / 127) * Math.abs(64 / 127) ** 1.7 * 7);
	assert.deepEqual(curveStick.feed(192, 128), { dx: expected, dy: 0 });
	const disabledStick = new StickMouse({ enabled: false });
	assert.equal(disabledStick.feed(255, 255), null);

	// dx=20 is not < 20 so it passes the dead zone
	const sc = new ScrollMapper({ dead_zone: 20, sensitivity: 1, horizontal: true });
	assert.deepEqual(sc.feed(148, 128, 0), { horizontal: 18, vertical: 0 });
	assert.equal(sc.feed(148, 128, 100), null);
	assert.deepEqual(sc.feed(148, 128, 174), { horizontal: 18, vertical: 0 });
	assert.equal(sc.feed(128, 128, 200), null);
	assert.deepEqual(sc.feed(128, 255, 300), { horizontal: 0, vertical: -120 });
	const scNoH = new ScrollMapper({ dead_zone: 20, sensitivity: 1, horizontal: false });
	assert.equal(scNoH.feed(255, 128, 0), null);
	assert.deepEqual(scNoH.feed(255, 255, 0), { horizontal: 0, vertical: -120 });

	const gyro = new GyroMapper({ enabled: true, sensitivity: 10, dead_zone: 2, activate: "", invert_x: false, invert_y: false });
	assert.equal(gyro.feed([0, -10, 0], { nowMs: 0 }), null);
	assert.deepEqual(gyro.feed([0, -10, 0], { nowMs: 100 }), { dx: 10, dy: 0 });
	assert.equal(gyro.feed([1, 1, 0], { nowMs: 200 }), null); // below dead zone resets
	assert.equal(gyro.feed([0, -10, 0], { nowMs: 300 }), null);
	const gyroInv = new GyroMapper({ enabled: true, sensitivity: 10, dead_zone: 2, invert_x: true, invert_y: true });
	assert.equal(gyroInv.feed([0, -10, 0], { nowMs: 0 }), null);
	assert.deepEqual(gyroInv.feed([0, -10, 0], { nowMs: 100 }), { dx: -10, dy: 0 });
	const gyroAct = new GyroMapper({ enabled: true, sensitivity: 10, dead_zone: 2, activate: "r1" });
	assert.equal(gyroAct.feed([10, 0, 0], { nowMs: 0, activateDown: false }), null);
	assert.equal(gyroAct.feed([10, 0, 0], { nowMs: 100, activateDown: false }), null);
	assert.equal(gyroAct.feed([10, 0, 0], { nowMs: 200, activateDown: true }), null);
	assert.deepEqual(gyroAct.feed([10, 0, 0], { nowMs: 300, activateDown: true }), { dx: 0, dy: 10 });
});
