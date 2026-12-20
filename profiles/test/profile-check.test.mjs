// node --test profiles/test/profile-check.test.mjs
// Tests for tools/profile-check.mjs and profiles/android.toml.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  CONTROLS,
  BUTTON_KEYS,
  ANDROID_KEYS,
  validateBridgeCommand,
  validateProfile,
  resolveControl,
  parseTomlSubset,
} from "../../tools/profile-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const profilePath = path.join(repoRoot, "profiles", "android.toml");
const checkerPath = path.join(repoRoot, "tools", "profile-check.mjs");
const validText = fs.readFileSync(profilePath, "utf8");

function replaceOnce(text, oldStr, newStr) {
  assert.ok(text.includes(oldStr), `expected test fixture to contain: ${oldStr}`);
  return text.replace(oldStr, newStr);
}

function codesOf(text) {
  const { summary } = validateProfile(text);
  return (summary.errors ?? []).map((e) => e.code);
}

function errorPaths(text) {
  const { summary } = validateProfile(text);
  return (summary.errors ?? []).map((e) => e.path);
}

test("profiles/android.toml is valid and reports the expected summary", () => {
  const { summary, parsed } = validateProfile(validText);
  assert.equal(summary.ok, true, JSON.stringify(summary.errors));
  assert.equal(summary.profiles, 3);
  assert.equal(summary.longPressMs, undefined);
  assert.equal(parsed.longPressMs, 750);
  assert.deepEqual(summary.buttons_per_profile, [21, 21, 21]);
  assert.deepEqual(summary.warnings, []);
  assert.deepEqual(summary.tables, [
    "buttons",
    "profile_1",
    "profile_2",
    "launchers.godspeed",
    "lightbar",
    "rumble",
    "touchpad",
    "stick_mouse",
    "scroll",
    "gyro",
  ]);
  assert.deepEqual(parsed.profileLightbar, [[255, 140, 0], [0, 120, 255], [150, 70, 240]]);
  assert.equal(parsed.sections.rumble.on_profile_switch, true);
  assert.equal(parsed.sections.touchpad.acceleration, true);
  assert.equal(parsed.launchers.get("godspeed").text, "| godspeed");
  assert.equal(parsed.launchers.get("godspeed").enter, true);
});

test("CLI exits 0 with JSON summary for valid profile and --json", () => {
  const r = spawnSync(process.execPath, [checkerPath, profilePath, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.profiles, 3);
  assert.deepEqual(out.buttons_per_profile, [21, 21, 21]);
  assert.ok(Array.isArray(out.tables));
  assert.ok(Array.isArray(out.warnings));
});

test("CLI exits 2 with typed E_FILE for missing file", () => {
  const r = spawnSync(process.execPath, [checkerPath, path.join(here, "does-not-exist.toml"), "--json"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.equal(out.errors[0].code, "E_FILE");
});

test("CLI exits 2 with typed errors on an invalid profile file", () => {
  const tmpPath = path.join(here, `.tmp-invalid-${process.pid}.toml`);
  const bad = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "exec:reboot"');
  try {
    fs.writeFileSync(tmpPath, bad);
    const r = spawnSync(process.execPath, [checkerPath, tmpPath, "--json"], { encoding: "utf8" });
    assert.equal(r.status, 2);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => e.code === "E_ACTION" && e.path === "buttons.cross"));
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
});

test("top-level range checks: profiles, long_press_ms, profile_lightbar", () => {
  assert.ok(codesOf(replaceOnce(validText, "profiles = 3", "profiles = 6")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "profiles = 3", "profiles = 0")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "profiles = 3", 'profiles = "3"')).includes("E_TYPE"));
  assert.ok(codesOf(replaceOnce(validText, "long_press_ms = 750", "long_press_ms = -1")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "long_press_ms = 750", "long_press_ms = 600001")).includes("E_RANGE"));
  assert.equal(validateProfile(replaceOnce(validText, "long_press_ms = 750", "long_press_ms = 0")).summary.ok, true);
  assert.equal(validateProfile(replaceOnce(validText, "long_press_ms = 750", "long_press_ms = 600000")).summary.ok, true);
  assert.ok(
    codesOf(replaceOnce(validText, "profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240]]", "profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240], [1, 2, 3]]")).includes("E_RANGE"),
  );
  assert.ok(
    codesOf(replaceOnce(validText, "profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240]]", "profile_lightbar = [[255, 140], [0, 120, 255]]")).includes("E_TYPE"),
  );
});

test("profile table presence: missing [profile_2] and inactive profile warning", () => {
  const missing = validText.replace(/\[profile_2\][\s\S]*?(?=\n\[launchers\.godspeed\])/, "");
  assert.ok(codesOf(missing).includes("E_PROFILE"));
  const inactive = replaceOnce(
    replaceOnce(validText, "profiles = 3", "profiles = 2"),
    "profile_lightbar = [[255, 140, 0], [0, 120, 255], [150, 70, 240]]",
    "profile_lightbar = [[255, 140, 0], [0, 120, 255]]",
  );
  const { summary } = validateProfile(inactive);
  assert.equal(summary.ok, true, JSON.stringify(summary.errors));
  assert.ok(summary.warnings.some((w) => w.includes("W_PROFILE_INACTIVE")));
});

test("unknown button key rejected; sparse table accepted with warning and ps default", () => {
  const unknown = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "android:key:enter"\nbogus = "android:key:home"');
  assert.ok(codesOf(unknown).includes("E_BUTTON"));
  assert.ok(errorPaths(unknown).includes("buttons.bogus"));

  const missing = replaceOnce(validText, 'cross = "android:key:enter"\n', "");
  const missingRes = validateProfile(missing);
  assert.equal(missingRes.summary.ok, true, JSON.stringify(missingRes.summary.errors));
  assert.ok(missingRes.summary.warnings.some((w) => w.includes("W_SPARSE_TABLE") && w.includes("buttons")));
  assert.equal(resolveControl(missing, "cross", 1).press, null);

  const sparse = 'profiles = 1\n[buttons]\ncross = "android:key:home"\n';
  const sparseRes = validateProfile(sparse);
  assert.equal(sparseRes.summary.ok, true, JSON.stringify(sparseRes.summary.errors));
  assert.ok(sparseRes.summary.warnings.some((w) => w.includes("W_SPARSE_TABLE")));
  const psDefault = resolveControl(sparse, "ps", 1);
  assert.equal(psDefault.ok, true);
  assert.deepEqual(psDefault.press.action, { raw: "profile:next", type: "profile", kind: "next" });
  assert.equal(psDefault.press.android_command, null);
  assert.equal(psDefault.press.bridge_command, null);
  assert.equal(psDefault.press.pointer, null);
  const absent = resolveControl(sparse, "square", 1);
  assert.equal(absent.ok, true);
  assert.equal(absent.press, null);
  assert.equal(absent.long, null);
  const explicitEmpty = 'profiles = 1\n[buttons]\nps = ""\n';
  assert.equal(validateProfile(explicitEmpty).summary.ok, true);
  assert.equal(resolveControl(explicitEmpty, "ps", 1).press, null);
});

test("malformed actions are rejected with E_ACTION / E_RANGE / E_LAUNCHER", () => {
  const cases = [
    ['cross = "android:key:enter"', 'cross = "android:key:nope"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "exec:rm -rf /"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "sh:id"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "android:keycode:361"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "android:keycode:abc"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "android:text:"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "android:tap:10"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "android:tap:10,100001"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "android:swipe:1,2,3,100001,100"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "android:swipe:1,2,3,4,0"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "rumble:256,0,10"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "rumble:0,0,70000"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "profile:6"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "profile:sideways"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "launcher:missing"', "E_LAUNCHER"],
    ['cross = "android:key:enter"', 'cross = "seq:android:key:up"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "macro:+bogus ~10 -bogus"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "macro:+enter ~6000 -enter"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "mouse:side"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "hold:ctrl+a"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "unknown:thing"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "constructor"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "android:keycode:066"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "seq:seq:android:key:up android:key:down"', "E_ACTION"],
    ['cross = "android:key:enter"', 'cross = "bridge:rumble 0 0 0"', "E_RANGE"],
    ['cross = "android:key:enter"', 'cross = "bridge:lightbar 1 2"', "E_ACTION"],
  ];
  for (const [oldStr, newStr, code] of cases) {
    const { summary } = validateProfile(replaceOnce(validText, oldStr, newStr));
    assert.equal(summary.ok, false, `expected invalid for ${newStr}`);
    assert.ok(
      (summary.errors ?? []).some((e) => e.code === code && e.path === "buttons.cross"),
      `expected ${code} at buttons.cross for ${newStr}, got ${JSON.stringify(summary.errors)}`,
    );
  }
});

test("long-press restrictions: profile/repeat/hold forbidden on _long, including seq wrappers", () => {
  const longActions = [
    "profile:next",
    "repeat:android:key:up",
    "hold:mouse:left",
    "seq:profile:next android:key:home",
    "seq:repeat:android:key:up android:key:home",
    "seq:hold:mouse:left android:key:home",
  ];
  for (const longAction of longActions) {
    const text = replaceOnce(validText, 'cross_long = "bridge:trigger r2 feedback 512 4"', `cross_long = "${longAction}"`);
    const { summary } = validateProfile(text);
    assert.equal(summary.ok, false, `expected invalid long action: ${longAction}`);
    assert.ok(
      summary.errors.some((e) => e.code === "E_LONGPRESS" && e.path === "buttons.cross_long"),
      JSON.stringify(summary.errors),
    );
  }
});

test("_long on base repeat: is a warning and base remains valid", () => {
  const text = replaceOnce(
    validText,
    'dpad_up = "repeat:android:key:up"',
    'dpad_up = "repeat:android:key:up"\ndpad_up_long = "android:key:home"',
  );
  const { summary } = validateProfile(text);
  assert.equal(summary.ok, true, JSON.stringify(summary.errors));
  assert.ok(summary.warnings.some((w) => w.includes("W_LONG_IGNORED") && w.includes("dpad_up_long")));
  // Runtime discards _long when the base is repeat:/hold:; --resolve mirrors that.
  assert.equal(resolveControl(text, "dpad_up", 1).long, null);
  assert.equal(resolveControl(text, "dpad_up_long", 1).long, null);
});

test("android:am rejects shell metacharacters and malformed components", () => {
  const badAms = [
    "android:am:start -n com.foo/.Bar;reboot",
    "android:am:start -n com.foo/.Bar$(id)",
    "android:am:start -n com.foo/.Bar | sh",
    "android:am:start -n com.foo",
    "android:am: start -n com.foo/.Bar",
    "android:am:broadcast com.foo.ACTION;rm",
    "android:am:broadcast `id`",
    "android:am:broadcast a b",
    "android:am:force-stop com.foo",
  ];
  for (const action of badAms) {
    const text = replaceOnce(validText, 'cross = "android:key:enter"', `cross = "${action}"`);
    const { summary } = validateProfile(text);
    assert.equal(summary.ok, false, `expected invalid: ${action}`);
    assert.ok(
      summary.errors.some((e) => e.code === "E_ACTION" && e.path === "buttons.cross"),
      `expected E_ACTION for ${action}, got ${JSON.stringify(summary.errors)}`,
    );
  }
  // Valid forms from android.toml parse cleanly.
  const { summary } = validateProfile(validText);
  assert.equal(summary.ok, true);
});

test("bridge command grammar valid and invalid cases", () => {
  const valid = [
    "rumble 0 96 60",
    "rumble 255 255 65535 v1",
    "rumble 10 20 30 v2",
    "rumble stop",
    "trigger l2 off",
    "trigger r2 feedback 1023 7",
    "trigger l2 weapon 0 9 8",
    "trigger r2 vibration 512 7 255",
    "trigger l2 simple-feedback 9 7",
    "trigger r2 simple-weapon 0 9 7",
    "lightbar 255 140 0",
    "player-leds 31",
    "player-leds 4 instant",
    "haptic-power 7",
    "audio path headphones",
    "audio path speaker",
    "audio speaker-volume 255",
    "audio headphone-volume 127",
    "audio preamp 7",
    "mic toggle",
    "mic mute",
    "mic unmute",
    "stop-all",
  ];
  for (const cmd of valid) assert.equal(validateBridgeCommand(cmd).ok, true, cmd);

  const invalid = [
    "",
    "RUMBLE 0 0 1",
    "rumble 0 0 0",
    "rumble 256 0 1",
    "rumble 0 0 65536",
    "rumble 0 0 10 v3",
    "rumble stop now",
    "trigger l3 off",
    "trigger l2 feedback 1024 0",
    "trigger l2 feedback 0 8",
    "trigger l2 weapon 0 9 0",
    "trigger l2 weapon 0 9 9",
    "trigger l2 vibration 0 8 0",
    "trigger l2 vibration 0 0 256",
    "trigger l2 simple-feedback 10 0",
    "trigger l2 simple-weapon 0 9 8",
    "lightbar 256 0 0",
    "player-leds 32",
    "player-leds 4 slow",
    "haptic-power 8",
    "audio path earbuds",
    "audio speaker-volume 256",
    "audio headphone-volume 128",
    "audio preamp 8",
    "mic",
    "mic hold",
    "mic toggle extra",
    "mic:toggle",
    "stop-all 1",
    "unknown 1",
  ];
  for (const cmd of invalid) assert.equal(validateBridgeCommand(cmd).ok, false, cmd);
});

test("valid full action grammar coverage", () => {
  const actions = [
    'android:key:recents',
    'android:key:app-switch',
    'android:key:volume-mute',
    'android:keycode:0',
    'android:keycode:360',
    'android:text:hello world',
    'android:tap:0,0',
    'android:tap:100000,100000',
    'android:swipe:540,1500,540,600,250',
    'android:swipe:0,0,100000,100000,60000',
    'android:am:start -n com.android.settings/.Settings',
    'android:am:broadcast dev.rosebutton.apk.PROFILE',
    'bridge:trigger r2 simple-weapon 0 9 5',
    'rumble:0,96,60',
    'rumble:255,255,65535',
    'profile:next',
    'profile:prev',
    'profile:1',
    'profile:5',
    'launcher:godspeed',
    'text:hello',
    'line:ok',
    'mouse:left',
    'mouse:right',
    'mouse:middle',
    'hold:mouse:left',
    'repeat:android:key:up',
    'repeat:android:keycode:66',
    'repeat:enter',
    'repeat:line:ok',
    'repeat:text:hi',
    'seq:android:key:up android:key:down',
    'seq:android:key:up bridge:stop-all',
    'macro:+enter ~15 -enter',
    'macro:"hello \\"world\\"" +enter ~0 -enter',
    'macro:+return -return',
    'macro:+a -a',
    'macro:+A -A +control +7 -0',
    'enter',
    'home',
    'media-play',
    'mic:toggle',
  ];
  for (const action of actions) {
    // Replace a non-long control mapping; seq tokens with spaces are still valid grammar.
    const escaped = action.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const text = replaceOnce(validText, 'cross = "android:key:enter"', `cross = "${escaped}"`);
    const { summary } = validateProfile(text);
    assert.equal(summary.ok, true, `expected valid: ${action} -> ${JSON.stringify(summary.errors)}`);
  }
});

test("all 42 button keys are accepted and unknown _long keys rejected", () => {
  assert.equal(CONTROLS.length, 21);
  assert.equal(new Set(CONTROLS).size, 21);
  assert.equal(BUTTON_KEYS.length, 42);
  assert.equal(new Set(BUTTON_KEYS).size, 42);
  const { summary } = validateProfile(validText);
  assert.equal(summary.ok, true);
  for (const key of ["recents", "app-switch", "back", "home", "enter", "volume-up", "volume-down", "media-play"]) {
    assert.ok(key in ANDROID_KEYS);
  }
  assert.equal(ANDROID_KEYS.recents, 187);
  assert.equal(ANDROID_KEYS["app-switch"], 187);
  // Inject a valid mapping for every one of the 42 button keys into [buttons].
  let all42 = validText;
  for (const c of CONTROLS) {
    if (!all42.includes(`${c}_long =`)) {
      all42 = replaceOnce(all42, `${c} = "`, `${c}_long = "android:key:home"\n${c} = "`);
    }
  }
  assert.equal(validateProfile(all42).summary.ok, true, JSON.stringify(validateProfile(all42).summary.errors));
  const unknownLong = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "android:key:enter"\nbogus_long = "android:key:home"');
  assert.ok(validateProfile(unknownLong).summary.errors.some((e) => e.code === "E_BUTTON" && e.path === "buttons.bogus_long"));
});

test("optional sections reject out-of-range and unknown keys", () => {
  assert.ok(codesOf(replaceOnce(validText, "sensitivity = 1.0\nacceleration = true", "sensitivity = 0.0\nacceleration = true")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "dead_zone = 6", "dead_zone = 128")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "dead_zone = 20", "dead_zone = -1")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "horizontal = true", "horizontal = true\nbogus = 1")).includes("E_KEY"));
  assert.ok(codesOf(replaceOnce(validText, 'activate = ""', 'activate = "notabutton"')).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "enabled = false", "enabled = false\nsensitivity = 0")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "r = 255", "r = 300")).includes("E_RANGE"));
  assert.ok(codesOf(replaceOnce(validText, "on_profile_switch = true", "on_profile_switch = 1")).includes("E_TYPE"));

  const sectionOk = (section, body) =>
    validateProfile(`profiles = 1\n[buttons]\ncross = "android:key:enter"\n[${section}]\n${body}\n`).summary.ok;
  assert.equal(sectionOk("touchpad", "sensitivity = 0.05"), true);
  assert.equal(sectionOk("touchpad", "sensitivity = 20"), true);
  assert.equal(sectionOk("touchpad", "sensitivity = 0.0"), false);
  assert.equal(sectionOk("touchpad", "sensitivity = 20.1"), false);
  assert.equal(sectionOk("touchpad", 'sensitivity = "1"'), false);
  assert.equal(sectionOk("stick_mouse", "sensitivity = 0.1\ndead_zone = 127"), true);
  assert.equal(sectionOk("stick_mouse", "sensitivity = 0.09"), false);
  assert.equal(sectionOk("stick_mouse", "sensitivity = 50.1"), false);
  assert.equal(sectionOk("stick_mouse", "sensitivity = 50"), true);
  assert.equal(sectionOk("scroll", "sensitivity = 0.1\ndead_zone = 0"), true);
  assert.equal(sectionOk("scroll", "sensitivity = 20\ndead_zone = 127"), true);
  assert.equal(sectionOk("scroll", "sensitivity = 0.09"), false);
  assert.equal(sectionOk("scroll", "sensitivity = 20.1"), false);
  assert.equal(sectionOk("gyro", "sensitivity = 0.1\ndead_zone = 0"), true);
  assert.equal(sectionOk("gyro", "sensitivity = 100\ndead_zone = 100"), true);
  assert.equal(sectionOk("gyro", "sensitivity = 200.0"), false);
  assert.equal(sectionOk("gyro", "sensitivity = 0.09"), false);
  assert.equal(sectionOk("gyro", "dead_zone = 100.1"), false);
});

test("launcher and bridge reject newlines/control whitespace; macro requires step separation", () => {
  const launcherNewline = replaceOnce(validText, 'text = "| godspeed"', 'text = "| godspeed\\necho pwn"');
  assert.ok(validateProfile(launcherNewline).summary.errors.some((e) => e.code === "E_LAUNCHER"));
  for (const action of ["text:a\\nb", "android:text:a\\nb", "line:a\\nb"]) {
    const badText = replaceOnce(validText, 'cross = "android:key:enter"', `cross = "${action}"`);
    assert.equal(validateProfile(badText).summary.ok, false, action);
  }
  for (const action of ["text:a\rb", "android:text:a\x00b", "line:a\x00b"]) {
    const badControl = replaceOnce(validText, 'cross = "android:key:enter"', `cross = "${action}"`);
    assert.equal(validateProfile(badControl).summary.ok, false, JSON.stringify(action));
  }
  const launcherNul = replaceOnce(validText, 'text = "| godspeed"', 'text = "a\x00b"');
  assert.equal(validateProfile(launcherNul).summary.ok, false);
  assert.equal(validateBridgeCommand("rumble 0 0\n10").ok, false);
  assert.equal(validateBridgeCommand("rumble\u00a00\u00a00\u00a010").ok, false);
  assert.equal(validateBridgeCommand("rumble\t0\t0\t10").ok, true);
  const macroAdjacent = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "macro:\\"hi\\"+enter"');
  assert.ok(validateProfile(macroAdjacent).summary.errors.some((e) => e.code === "E_ACTION"));
  const leadingZero = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "android:keycode:007"');
  assert.ok(validateProfile(leadingZero).summary.errors.some((e) => e.code === "E_ACTION"));
});

test("TOML subset parser: escapes, literal strings, comments, duplicates, ordering, unknown tables", () => {
  const ok = parseTomlSubset(
    [
      "# comment",
      "[buttons]",
      'a = "line\\nbreak \\"q\\" tab\\t slash\\\\" # trailing comment',
      "b = 'literal # not comment'",
      "c = 3",
      "d = 1.5",
      "e = true",
      "f = [[1, 2, 3]]",
    ].join("\n"),
  );
  assert.equal(ok.errors.length, 0);
  const bt = ok.tables.get("buttons");
  assert.equal(bt.get("a").value, 'line\nbreak "q" tab\t slash\\');
  assert.equal(bt.get("b").value, "literal # not comment");
  assert.equal(bt.get("c").value, 3);
  assert.equal(bt.get("d").value, 1.5);
  assert.equal(bt.get("e").value, true);
  assert.deepEqual(bt.get("f").value, [[1, 2, 3]]);

  const badEscape = parseTomlSubset('a = "bad\\u0041"');
  assert.equal(badEscape.errors[0].code, "E_SYNTAX");

  const dup = parseTomlSubset("[buttons]\ncross = \"a\"\ncross = \"b\"");
  assert.ok(dup.errors.some((e) => e.code === "E_DUPLICATE"));

  const order = validateProfile(validText + "\nprofiles = 3\n");
  assert.ok(order.summary.errors.some((e) => e.code === "E_ORDER"));

  const unknownTable = validateProfile(validText + "\n[tmux]\nauto_detect = true\n");
  assert.ok(unknownTable.summary.errors.some((e) => e.code === "E_TABLE"));

  const unknownTop = validateProfile("schema = \"x\"\n" + validText);
  assert.ok(unknownTop.summary.errors.some((e) => e.code === "E_KEY"));
});

test("additional grammar edge cases: bare keys, macros, gyro activate, launcher text, repeat inner, lightbar keys", () => {
  const bare = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "enter"');
  assert.equal(validateProfile(bare).summary.ok, true, JSON.stringify(validateProfile(bare).summary.errors));
  const bareProto = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "constructor"');
  assert.ok(validateProfile(bareProto).summary.errors.some((e) => e.code === "E_ACTION" && e.path === "buttons.cross"));
  const bareAliasNotCanonical = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "return"');
  assert.ok(
    validateProfile(bareAliasNotCanonical).summary.errors.some((e) => e.code === "E_ACTION" && e.path === "buttons.cross"),
  );
  const macroAlias = replaceOnce(
    validText,
    'cross = "android:key:enter"',
    `cross = 'macro:+return ~10 "Hi" -return +a -A +control +7 -0'`,
  );
  const macroAliasRes = validateProfile(macroAlias);
  assert.equal(macroAliasRes.summary.ok, true, JSON.stringify(macroAliasRes.summary.errors));
  const macroAliasPress = resolveControl(macroAlias, "cross", 1).press;
  assert.deepEqual(
    macroAliasPress.action.steps.filter((s) => s.key !== undefined).map((s) => s.key),
    ["return", "return", "a", "A", "control", "7", "0"],
  );
  assert.equal(
    macroAliasPress.android_command,
    "input keyevent 66; sleep 0.010; input text Hi; input keyevent 66; input keyevent 29; input keyevent 29; input keyevent 113; input keyevent 14; input keyevent 7",
  );
  assert.ok(
    validateProfile(replaceOnce(validText, 'activate = ""', 'activate = "r2_full"')).summary.ok,
  );
  assert.ok(
    validateProfile(replaceOnce(validText, 'text = "| godspeed"', 'text = ""')).summary.errors.some((e) => e.code === "E_LAUNCHER"),
  );
  assert.ok(
    validateProfile(replaceOnce(validText, 'text = "| godspeed"', "")).summary.errors.some((e) => e.code === "E_LAUNCHER"),
  );
  const lightbarMissingB = validateProfile(replaceOnce(validText, "r = 255\ng = 140\nb = 0", "r = 255\ng = 140"));
  assert.equal(lightbarMissingB.summary.ok, true, JSON.stringify(lightbarMissingB.summary.errors));
  assert.deepEqual(lightbarMissingB.parsed.sections.lightbar, { r: 255, g: 140, b: 0 });
  const lightbarOnlyR = validateProfile(replaceOnce(validText, "r = 255\ng = 140\nb = 0", "r = 10"));
  assert.equal(lightbarOnlyR.summary.ok, true, JSON.stringify(lightbarOnlyR.summary.errors));
  assert.deepEqual(lightbarOnlyR.parsed.sections.lightbar, { r: 10, g: 140, b: 0 });
  const repeatBridge = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "repeat:bridge:stop-all"');
  assert.ok(validateProfile(repeatBridge).summary.errors.some((e) => e.code === "E_ACTION"));
  const badLong = replaceOnce(validText, 'cross_long = "bridge:trigger r2 feedback 512 4"', 'cross_long = "android:key:nope"');
  assert.ok(validateProfile(badLong).summary.errors.some((e) => e.code === "E_ACTION" && e.path === "buttons.cross_long"));
  const rumbleZero = replaceOnce(validText, 'r3_long = "rumble:0,96,60"', 'r3_long = "rumble:0,0,0"');
  assert.ok(validateProfile(rumbleZero).summary.ok);
  assert.equal(resolveControl(rumbleZero, "r3", 1).long.bridge_command, "rumble stop");
  // Literal text containing shell metacharacters is valid grammar; the resolver shell-quotes it.
  const textMeta = replaceOnce(validText, 'square = "text:hello"', 'square = "text:hello; id"');
  const metaRes = resolveControl(textMeta, "square", 3);
  assert.equal(metaRes.ok, true);
  assert.equal(metaRes.press.android_command, "input text 'hello;%sid'");
});

test("dry-run resolver produces CONTRACT-shaped commands", () => {
  const cross = resolveControl(validText, "cross", 1);
  assert.equal(cross.ok, true);
  assert.equal(cross.press.action.raw, "android:key:enter");
  assert.equal(cross.press.android_command, "input keyevent 66");
  assert.equal(cross.press.bridge_command, null);
  assert.equal(cross.long.bridge_command, "trigger r2 feedback 512 4");

  const mic = resolveControl(validText, "mute", 1);
  assert.equal(mic.ok, true);
  assert.equal(mic.press.action.type, "mic");
  assert.equal(mic.press.bridge_command, "mic toggle");

  const touchpad = resolveControl(validText, "touchpad", 1);
  assert.equal(touchpad.press.android_command, null);
  assert.deepEqual(touchpad.press.pointer, { dx: 0, dy: 0, button: "left" });

  const squareP3 = resolveControl(validText, "square", 3);
  assert.equal(squareP3.press.android_command, "input text hello");
  assert.equal(squareP3.long.android_command, "input text ok; sleep 0.016; input keyevent 66");

  const launcherEnter = resolveControl(validText, "triangle", 1).long;
  assert.equal(launcherEnter.android_command, "input text '|%sgodspeed'; sleep 0.016; input keyevent 66");
  const launcherNoEnter = replaceOnce(validText, "enter = true", "enter = false");
  assert.equal(resolveControl(launcherNoEnter, "triangle", 1).long.android_command, "input text '|%sgodspeed'");
  const repeatPress = resolveControl(validText, "dpad_up", 1).press;
  assert.equal(repeatPress.action.type, "repeat");
  assert.equal(repeatPress.android_command, "input keyevent 19");
  const androidText = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "android:text:hello world"');
  assert.equal(resolveControl(androidText, "cross", 1).press.android_command, "input text hello%sworld");
  const macroText = replaceOnce(
    validText,
    'cross = "android:key:enter"',
    `cross = 'macro:+return ~100 "hi there" -esc +a -A +control +7 -0'`,
  );
  const macroPress = resolveControl(macroText, "cross", 1).press;
  assert.equal(macroText === validText, false);
  assert.equal(
    macroPress.android_command,
    "input keyevent 66; sleep 0.100; input text hi%sthere; input keyevent 111; input keyevent 29; input keyevent 29; input keyevent 113; input keyevent 14; input keyevent 7",
  );
  assert.deepEqual(
    macroPress.action.steps.filter((s) => s.key !== undefined).map((s) => s.key),
    ["return", "esc", "a", "A", "control", "7", "0"],
  );
  const seqAllAndroid = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "seq:android:key:up android:key:down"');
  assert.equal(resolveControl(seqAllAndroid, "cross", 1).press.android_command, "input keyevent 19; input keyevent 20");
  const seqAllBridge = replaceOnce(
    validText,
    'cross = "android:key:enter"',
    'cross = "seq:bridge:stop-all rumble:0,96,60"',
  );
  assert.equal(resolveControl(seqAllBridge, "cross", 1).press.bridge_command, "stop-all; rumble 0 96 60");
  assert.equal(resolveControl(seqAllBridge, "cross", 1).press.android_command, null);
  const seqMixed = replaceOnce(validText, 'cross = "android:key:enter"', 'cross = "seq:android:key:up bridge:stop-all"');
  const seqMixedPress = resolveControl(seqMixed, "cross", 1).press;
  assert.equal(seqMixedPress.android_command, null);
  assert.equal(seqMixedPress.bridge_command, null);
  assert.equal(seqMixedPress.action.steps[0].android_command, "input keyevent 19");
  assert.equal(seqMixedPress.action.steps[1].bridge_command, "stop-all");
  const textSpace = replaceOnce(validText, 'square = "text:hello"', 'square = "text:hello world"');
  assert.equal(resolveControl(textSpace, "square", 3).press.android_command, "input text hello%sworld");

  const l3P3 = resolveControl(validText, "l3_long", 3);
  assert.equal(l3P3.ok, true);
  assert.equal(l3P3.press, null);
  assert.equal(l3P3.long.android_command, "am start -n com.android.settings/.Settings");

  const am = resolveControl(validText, "l3", 3);
  assert.equal(am.long.android_command, "am start -n com.android.settings/.Settings");
  // `$` is allowed by the am token allowlist but is shell-expanded unless quoted.
  const amDollar = replaceOnce(
    validText,
    'l3_long = "android:am:start -n com.android.settings/.Settings"',
    'l3_long = "android:am:start -n com.$HOME/.X"',
  );
  assert.equal(resolveControl(amDollar, "l3", 3).long.android_command, "am start -n 'com.$HOME'/.X");

  const unknownControl = resolveControl(validText, "nope", 1);
  assert.equal(unknownControl.ok, false);
});

test("CLI --resolve success and invalid usage paths", () => {
  const ok = spawnSync(process.execPath, [checkerPath, profilePath, "--resolve", "cross", "--profile", "1", "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const out = JSON.parse(ok.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.resolution.press.android_command, "input keyevent 66");
  const repeatCli = spawnSync(process.execPath, [checkerPath, profilePath, "--resolve", "dpad_up", "--profile", "1", "--json"], {
    encoding: "utf8",
  });
  assert.equal(repeatCli.status, 0, repeatCli.stderr);
  assert.equal(JSON.parse(repeatCli.stdout).resolution.press.android_command, "input keyevent 19");
  const badProfile = spawnSync(process.execPath, [checkerPath, profilePath, "--profile", "99", "--json"], { encoding: "utf8" });
  assert.equal(badProfile.status, 2);
  const badResolve = spawnSync(process.execPath, [checkerPath, profilePath, "--resolve", "--json"], { encoding: "utf8" });
  assert.equal(badResolve.status, 2);
});
