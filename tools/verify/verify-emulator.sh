#!/usr/bin/env bash
# Isolated emulator verification for rosebuttonapk on the andypip vanilla ROM.
# Never touches the shared adb server on 5037 or any other andypip instance:
# all commands run with a private ANDYPIP_STATE / ANDYPIP_INSTANCE / ANDYPIP_PORT /
# ANDYPIP_ADB_PORT. Evidence goes to /fast/scratch/rosebuttonapk/evidence/ and
# scratch files to /fast/scratch/rosebuttonapk/tmp/verify/.

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
ROM_BIN="${ANDYPIP_ROM_BIN:-/home/vgpnk/Projects/andypip/rom/bin/andypip-rom}"

EVIDENCE_DIR="${EVIDENCE_DIR:-/fast/scratch/rosebuttonapk/evidence}"
SCRATCH_DIR="${SCRATCH_DIR:-/fast/scratch/rosebuttonapk/tmp/verify}"
LOG_FILE=""
JSON_FILE=""
SHOT_FILE=""
UI_FILE=""
LOGCAT_FILE=""
STUDIO_SHOT_FILE=""
STUDIO_SCROLL_FILE=""
STUDIO_UI_FILE=""
LIVE_EVIDENCE_FILE=""
LABEL=""

STATE_DIR="${ANDYPIP_STATE:-/fast/scratch/rosebuttonapk/tmp/verify-andypip-state}"
INSTANCE="${ANDYPIP_INSTANCE:-rosebuttonapk-verify}"
PORT="${ANDYPIP_PORT:-5730}"
ADB_PORT="${ANDYPIP_ADB_PORT:-15730}"
HOST_BRIDGE_PORT="${VERIFY_BRIDGE_PORT:-5190}"
RELAY_PORT="${VERIFY_RELAY_PORT:-5189}"
PACKAGE="dev.rosebutton.apk"
ACTIVITY="dev.rosebutton.apk/.MainActivity"
APK_PATH="${APK_PATH:-}"
FORCE_DEBUG_APK=0
NO_LIVE=0
REQUIRE_RELEASE="${REQUIRE_RELEASE:-0}"
ROUND2_MODE="unknown"

PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
STARTED=0
STOPPED=0
FORWARD_ADDED=0
FORWARD_STATE="not-added"
STOPPED_CHECKED=0
FINALIZED=0
WORK_DIR=""
NODE_BIN=""
HELPER=""
CHECKS_FILE=""
META_KV=()

usage() {
  cat <<'EOF'
usage: tools/verify/verify-emulator.sh [options]

Isolated andypip vanilla ROM verification of the rosebuttonapk APK.
Never touches the shared adb server on 5037 or other andypip instances
(live demo 5590/5037, parent 5582/15042 are forbidden ports).

Options:
  --apk <path>              APK to install (default: release APK if built, else debug APK)
  --port <n>                emulator port (even; guest adb uses n+1; default 5730)
  --adb-port <n>            private adb server port (default 15730)
  --bridge-port <n>         host-side forward port for APK loopback bridge (default 5190)
  --relay-port <n>          reserved relay/host bridge port (default 5189)
  --state-dir <dir>         isolated andypip state dir
  --instance <name>         isolated andypip instance name
  --evidence-dir <dir>      evidence output dir (default /fast/scratch/rosebuttonapk/evidence)
  --label <name>            suffix for evidence filenames (emulator-verify-<name>.json, ...)
  --no-live                 skip live DualSense relay even if RBAPK_LIVE_DUAL=1
  --debug                   prefer the debug APK default path over release
  --help, -h                show this help

Environment overrides: ANDYPIP_STATE, ANDYPIP_INSTANCE, ANDYPIP_PORT,
ANDYPIP_ADB_PORT, APK_PATH, EVIDENCE_DIR, VERIFY_BRIDGE_PORT, VERIFY_RELAY_PORT,
REQUIRE_RELEASE=1 (require non-debuggable 0.2.1 release APK),
RBAPK_LIVE_DUAL=1 (enable read-only live DualSense relay check via
tools/verify/verify-live-dualsense.mjs).

Outputs (default): $EVIDENCE_DIR/emulator-verify.{log,json},
  emulator-bridge.png, emulator-ui.xml, emulator-logcat.txt (+ round-2
  emulator-studio.png / emulator-ui-studio.xml / emulator-tab-*.png).
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --apk)
      [ $# -ge 2 ] || { echo "verify-emulator: --apk requires a path" >&2; exit 2; }
      APK_PATH="$2"
      shift 2
      ;;
    --port)
      [ $# -ge 2 ] || { echo "verify-emulator: --port requires a number" >&2; exit 2; }
      PORT="$2"; shift 2 ;;
    --adb-port)
      [ $# -ge 2 ] || { echo "verify-emulator: --adb-port requires a number" >&2; exit 2; }
      ADB_PORT="$2"; shift 2 ;;
    --bridge-port)
      [ $# -ge 2 ] || { echo "verify-emulator: --bridge-port requires a number" >&2; exit 2; }
      HOST_BRIDGE_PORT="$2"; shift 2 ;;
    --relay-port)
      [ $# -ge 2 ] || { echo "verify-emulator: --relay-port requires a number" >&2; exit 2; }
      RELAY_PORT="$2"; shift 2 ;;
    --state-dir)
      [ $# -ge 2 ] || { echo "verify-emulator: --state-dir requires a path" >&2; exit 2; }
      STATE_DIR="$2"; shift 2 ;;
    --instance)
      [ $# -ge 2 ] || { echo "verify-emulator: --instance requires a name" >&2; exit 2; }
      INSTANCE="$2"; shift 2 ;;
    --evidence-dir)
      [ $# -ge 2 ] || { echo "verify-emulator: --evidence-dir requires a path" >&2; exit 2; }
      EVIDENCE_DIR="$2"; shift 2 ;;
    --label)
      [ $# -ge 2 ] || { echo "verify-emulator: --label requires a name" >&2; exit 2; }
      LABEL="$2"; shift 2 ;;
    --no-live)
      NO_LIVE=1; shift ;;
    --debug)
      FORCE_DEBUG_APK=1; shift ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "verify-emulator: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$APK_PATH" ]; then
  if [ "$FORCE_DEBUG_APK" -eq 1 ]; then
    APK_PATH="$REPO_ROOT/app/build/outputs/apk/debug/app-debug.apk"
  elif [ -s "$REPO_ROOT/app/build/outputs/apk/release/app-release.apk" ]; then
    APK_PATH="$REPO_ROOT/app/build/outputs/apk/release/app-release.apk"
  else
    APK_PATH="$REPO_ROOT/app/build/outputs/apk/debug/app-debug.apk"
  fi
fi

# Release runs default to a -release evidence suffix so they never overwrite an
# unsuffixed debug/round-1 evidence set unless the caller passes an explicit --label.
if [ -z "$LABEL" ]; then
  case "$(basename "$APK_PATH")" in
    *release*) LABEL="release" ;;
  esac
fi
if [ -n "$LABEL" ] && ! printf '%s\n' "$LABEL" | grep -Eq '^[A-Za-z0-9._-]+$'; then
  echo "verify-emulator: --label must match [A-Za-z0-9._-]+" >&2
  exit 2
fi
SUFFIX=""
[ -n "$LABEL" ] && SUFFIX="-$LABEL"
LOG_FILE="$EVIDENCE_DIR/emulator-verify${SUFFIX}.log"
JSON_FILE="$EVIDENCE_DIR/emulator-verify${SUFFIX}.json"
SHOT_FILE="$EVIDENCE_DIR/emulator-bridge${SUFFIX}.png"
UI_FILE="$EVIDENCE_DIR/emulator-ui${SUFFIX}.xml"
LOGCAT_FILE="$EVIDENCE_DIR/emulator-logcat${SUFFIX}.txt"
STUDIO_SHOT_FILE="$EVIDENCE_DIR/emulator-studio${SUFFIX}.png"
STUDIO_SCROLL_FILE="$EVIDENCE_DIR/emulator-studio-scroll${SUFFIX}.png"
STUDIO_UI_FILE="$EVIDENCE_DIR/emulator-ui-studio${SUFFIX}.xml"
LIVE_EVIDENCE_FILE="$EVIDENCE_DIR/emulator-live-dualsense${SUFFIX}.json"

for _p in "$PORT" "$ADB_PORT" "$HOST_BRIDGE_PORT" "$RELAY_PORT"; do
  if ! printf '%s' "$_p" | grep -Eq '^[0-9]+$' || [ "$_p" -lt 1024 ] || [ "$_p" -gt 65535 ]; then
    echo "verify-emulator: invalid port: $_p" >&2
    exit 2
  fi
done
if [ $((PORT % 2)) -ne 0 ]; then
  echo "verify-emulator: --port/ANDYPIP_PORT must be even (got $PORT)" >&2
  exit 2
fi

# Resolve a working Node >= 18, preferring fnm's default alias over PATH.
NODE_BIN=""
for cand in "$HOME/.local/share/fnm/aliases/default/bin/node" "$(command -v node 2>/dev/null || true)"; do
  [ -n "$cand" ] && [ -x "$cand" ] || continue
  if "$cand" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' >/dev/null 2>&1; then
    NODE_BIN="$cand"
    break
  fi
done

mkdir -p "$EVIDENCE_DIR" "$SCRATCH_DIR" "$STATE_DIR" 2>/dev/null || true
rm -f "$JSON_FILE" "$SHOT_FILE" "$UI_FILE" "$LOGCAT_FILE" "$STUDIO_SHOT_FILE" "$STUDIO_SCROLL_FILE" "$STUDIO_UI_FILE" "$LIVE_EVIDENCE_FILE" 2>/dev/null || true
rm -f "$EVIDENCE_DIR"/emulator-tab-*"${SUFFIX}".png 2>/dev/null || true
: > "$LOG_FILE" 2>/dev/null || true
exec > >(tee "$LOG_FILE") 2>&1

echo "rosebuttonapk emulator verification (root: $REPO_ROOT)"
echo "rom: $ROM_BIN | instance: $INSTANCE | ports: $PORT/$((PORT + 1)), adb $ADB_PORT, bridge $HOST_BRIDGE_PORT relay $RELAY_PORT${LABEL:+ | label $LABEL}"
echo "apk: $APK_PATH"

write_minimal_failure_json() { # id detail
  printf '{"schema":"rosebutton.verify.emulator.v2","ok":false,"counts":{"pass":0,"fail":1,"skip":0},"checks":[{"id":"%s","status":"FAIL","detail":"%s"}]}\n' "$1" "$2" > "$JSON_FILE" 2>/dev/null || true
}
write_minimal_failure_json runStarted "verification did not complete"

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "FAIL preflight: no working node >= 18 (looked at fnm default alias and PATH)"
  write_minimal_failure_json preflight "no working node >= 18"
  exit 1
fi

WORK_DIR="$(mktemp -d "$SCRATCH_DIR/emulator-run.XXXXXX")"
if [ -z "$WORK_DIR" ] || [ ! -d "$WORK_DIR" ]; then
  echo "FAIL preflight: cannot create work directory under $SCRATCH_DIR"
  write_minimal_failure_json preflight "cannot create work directory"
  exit 1
fi
trap 'rm -rf "${WORK_DIR:-}" 2>/dev/null' EXIT
HELPER="$WORK_DIR/validate.mjs"
CHECKS_FILE="$WORK_DIR/checks.tsv"
: > "$CHECKS_FILE"

cat > "$HELPER" <<'NODE'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [cmd, ...args] = process.argv.slice(2);

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}
function fail(msg) {
  console.log(msg);
  process.exit(1);
}
function pass(msg) {
  console.log(msg);
  process.exit(0);
}
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function isHex(s, re) {
  return typeof s === 'string' && re.test(s);
}
function check(cond, msg, failures) {
  if (!cond) failures.push(msg);
}
function finish(failures, detail) {
  if (failures.length > 0) fail(failures.slice(0, 6).join('; '));
  pass(detail);
}
function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function setPath(obj, keys, value) {
  let cursor = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (typeof cursor[keys[i]] !== 'object' || cursor[keys[i]] === null) cursor[keys[i]] = {};
    cursor = cursor[keys[i]];
  }
  cursor[keys[keys.length - 1]] = value;
}

try {
  if (cmd === 'health') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.bridge === 'rosebutton' || j?.bridge === 'rosebutton-dualsense-bridge', `bridge=${j?.bridge}`, f);
    check(typeof j?.version === 'string' && j.version.length > 0, 'version missing', f);
    check(j?.hardware && typeof j.hardware === 'object', 'hardware missing', f);
    if (j?.hardware) {
      if ('usb' in j.hardware) {
        check(j.hardware.usb && typeof j.hardware.usb.connected === 'boolean', 'hardware.usb.connected not boolean', f);
        if (j.hardware.usb && 'status' in j.hardware.usb) check(typeof j.hardware.usb.status === 'string', 'hardware.usb.status not string', f);
      } else {
        check(typeof j.hardware.connected === 'boolean', 'hardware.connected not boolean', f);
        check('path' in j.hardware, 'hardware.path missing', f);
        check('transport' in j.hardware, 'hardware.transport missing', f);
      }
      if ('loopback' in j.hardware) check(j.hardware.loopback && typeof j.hardware.loopback === 'object', 'hardware.loopback invalid', f);
    }
    if ('fixture' in j) check(typeof j.fixture === 'boolean', 'fixture not boolean', f);
    if ('aft' in j) {
      check(j.aft && typeof j.aft === 'object', 'aft invalid', f);
      if (j.aft && typeof j.aft === 'object') check(typeof j.aft.installed === 'boolean', 'aft.installed not boolean', f);
    }
    if ('profile' in j && j.profile !== null) {
      check(j.profile && typeof j.profile === 'object', 'profile invalid', f);
      if (j.profile && typeof j.profile === 'object' && 'name' in j.profile) check(typeof j.profile.name === 'string', 'profile.name not string', f);
    }
    finish(f, `ok bridge=${j?.bridge} version=${j?.version} hardware=${'usb' in (j?.hardware ?? {}) ? `usb.connected=${j?.hardware?.usb?.connected}` : `connected=${j?.hardware?.connected}`}`);
  } else if (cmd === 'components') {
    const j = readJson(args[0]);
    const f = [];
    check(j?.ok === true, `ok=${j?.ok}`, f);
    const comps = Array.isArray(j?.components) ? j.components : null;
    check(comps !== null, 'components not array', f);
    const ids = comps ? comps.map((c) => c?.id) : [];
    for (const id of ['motion', 'force', 'audio', 'touchpad', 'commands', 'profile']) {
      check(ids.includes(id), `missing component ${id}`, f);
    }
    check(ids.length === 6, `components length=${ids.length} (contract keeps exactly the 6 existing ids)`, f);
    for (const c of comps ?? []) {
      check(typeof c?.id === 'string' && c.id.length > 0, 'component id missing', f);
      check(Array.isArray(c?.provides) && c.provides.length > 0, `${c?.id}: provides missing`, f);
      check(c && 'replaces' in c, `${c?.id}: replaces missing`, f);
      check(typeof c?.available === 'boolean', `${c?.id}: available not boolean`, f);
    }
    finish(f, `ok components=${ids.join(',')}`);
  } else if (cmd === 'profile') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    const profile = j?.profile;
    check(profile && typeof profile === 'object', 'profile missing', f);
    if (profile && typeof profile === 'object') {
      check(profile.name === 'android', `profile.name=${profile.name}`, f);
      check(profile.buttons === 21, `profile.buttons=${profile.buttons} (expected 21)`, f);
      check(isNum(profile.profiles) && profile.profiles >= 1, 'profile.profiles invalid', f);
    }
    const mappings = Array.isArray(j?.mappings) ? j.mappings : null;
    check(mappings !== null, 'mappings not array', f);
    const expectedControls = ['l1', 'r1', 'l2', 'r2', 'l2_full', 'r2_full', 'square', 'share', 'options', 'cross', 'circle', 'triangle', 'l3', 'r3', 'ps', 'touchpad', 'mute', 'dpad_up', 'dpad_down', 'dpad_left', 'dpad_right'];
    if (mappings) {
      check(mappings.length === 21, `mappings length=${mappings.length} (expected 21)`, f);
      const byControl = new Map();
      for (const entry of mappings) {
        if (!entry || typeof entry !== 'object' || typeof entry.control !== 'string') {
          f.push('mapping entry missing control');
          continue;
        }
        byControl.set(entry.control, entry);
        if (typeof entry.action_raw !== 'string') f.push(`${entry.control}: action_raw not string`);
        if (typeof entry.long_raw !== 'string') f.push(`${entry.control}: long_raw not string`);
        if (!('action' in entry) || !('long_action' in entry)) f.push(`${entry.control}: action keys missing`);
      }
      for (const control of expectedControls) check(byControl.has(control), `mapping missing control ${control}`, f);
      const cross = byControl.get('cross');
      check(cross && typeof cross.action_raw === 'string' && cross.action_raw.length > 0, 'cross mapping action_raw empty (default profile not loaded?)', f);
    }
    const crossEntry = mappings?.find((m) => m?.control === 'cross');
    finish(f, `ok profile=${profile?.name} profiles=${profile?.profiles} mappings=${mappings?.length ?? 0} cross=${crossEntry?.action_raw ?? '<missing>'}`);
  } else if (cmd === 'state') {
    const j = readJson(args[0]);
    const mode = args[1] ?? 'basic';
    const cmdFile = args[2];
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.schema === 'rosebutton.bridge.v1', `schema=${j?.schema}`, f);
    check(isNum(j?.updated_ms), 'updated_ms not numeric', f);
    check(j?.touchpad && Array.isArray(j.touchpad.contacts) && typeof j.touchpad.click === 'boolean', 'touchpad invalid', f);
    check(Array.isArray(j?.components), 'components not array', f);
    check(j?.profile && typeof j.profile === 'object', 'profile missing', f);
    if (j?.profile) {
      check(typeof j.profile.name === 'string' && j.profile.name.length > 0, 'profile.name missing', f);
      check(isNum(j.profile.buttons), 'profile.buttons not numeric', f);
    }
    check(j && 'correlation' in j, 'correlation field missing', f);
    check(j && 'host_state' in j, 'host_state field missing', f);
    if (mode === 'basic') {
      for (const key of ['input', 'physics', 'force']) check(j && key in j, `${key} field missing`, f);
      finish(f, `ok schema=${j?.schema} profile=${j?.profile?.name} buttons=${j?.profile?.buttons} input=${j?.input ? 'present' : 'null'}`);
    }
    const input = j?.input;
    check(input && typeof input === 'object', 'input missing', f);
    if (input) {
      check(input.decoder === 'dualsense-usb-0x01', `input.decoder=${input.decoder}`, f);
      check(input.model === 'dualsense', `input.model=${input.model}`, f);
      check(input.transport === 'usb', `input.transport=${input.transport}`, f);
      check(input.controls && typeof input.controls === 'object' && Object.keys(input.controls).length > 0, 'input.controls missing', f);
      check(input.sticks && ['lx', 'ly', 'rx', 'ry'].every((k) => isNum(input.sticks[k])), 'input.sticks invalid', f);
      check(input.triggers && isNum(input.triggers.l2) && isNum(input.triggers.r2), 'input.triggers invalid', f);
      check(Array.isArray(input.buttons), 'input.buttons not array', f);
      check(Array.isArray(input.touch), 'input.touch not array', f);
      check(input.raw && Array.isArray(input.raw.gyro) && input.raw.gyro.length === 3 && Array.isArray(input.raw.accel) && input.raw.accel.length === 3, 'input.raw invalid', f);
    }
    const p = j?.physics;
    check(p && typeof p === 'object', 'physics missing', f);
    if (p) {
      check(isNum(p.window_ms), 'physics.window_ms missing', f);
      check(isNum(p.count) && p.count >= 2, `physics.count=${p.count}`, f);
      check(isNum(p.rate_hz) && p.rate_hz >= 235 && p.rate_hz <= 265, `physics.rate_hz=${p.rate_hz}`, f);
      check(p.still === true, `physics.still=${p.still}`, f);
      check(Array.isArray(p.accel_g) && p.accel_g.length === 3 && p.accel_g.every(isNum), 'physics.accel_g invalid', f);
      if (Array.isArray(p.accel_g) && p.accel_g.length === 3) {
        const mag = Math.hypot(...p.accel_g);
        check(mag >= 0.9 && mag <= 1.1, `|accel_g|=${mag.toFixed(3)}`, f);
        check(isNum(p.accel_magnitude_g) && Math.abs(p.accel_magnitude_g - mag) <= 0.05, `accel_magnitude_g=${p.accel_magnitude_g} vs ${mag}`, f);
      }
      check(isNum(p.accel_variance_g2) && p.accel_variance_g2 >= 0, 'accel_variance_g2 invalid', f);
      check(Array.isArray(p.gyro_dps) && p.gyro_dps.length === 3 && p.gyro_dps.every(isNum), 'physics.gyro_dps invalid', f);
      check(isNum(p.gyro_magnitude_dps) && p.gyro_magnitude_dps >= 0, 'gyro_magnitude_dps invalid', f);
      check(isNum(p.pitch_deg) && isNum(p.roll_deg), 'pitch/roll not numeric', f);
      check(typeof p.tilt === 'string' && p.tilt.startsWith('flat face up'), `physics.tilt=${p.tilt}`, f);
      const da = p.derived_axes;
      check(da && typeof da === 'object', 'derived_axes missing', f);
      if (da) {
        for (const key of ['vertical_g', 'lateral_g', 'fore_aft_g', 'pitch_rate_dps', 'yaw_rate_dps', 'roll_rate_dps', 'motion_energy_g2', 'angular_energy_dps2']) {
          check(isNum(da[key]), `derived_axes.${key} invalid`, f);
        }
      }
    }
    const force = j?.force;
    check(force && typeof force === 'object', 'force missing', f);
    if (force) {
      const vf = force.valid_flags;
      check(vf && isNum(vf.flag0) && isNum(vf.flag1) && isNum(vf.flag2), 'force.valid_flags invalid', f);
      if (vf) {
        check((vf.flag0 & 0x02) !== 0, `flag0=0x${Number(vf.flag0).toString(16)} missing rumble bit 0x02`, f);
        check((vf.flag2 & 0x04) !== 0, `flag2=0x${Number(vf.flag2).toString(16)} missing v2 bit 0x04`, f);
      }
      check(force.motors && force.motors.left === 200 && force.motors.right === 120, `force.motors=${JSON.stringify(force.motors)}`, f);
      const modes = ['off', 'feedback', 'weapon', 'vibration', 'simple-feedback', 'simple-weapon', 'unknown'];
      for (const side of ['l2', 'r2']) {
        const trig = force.triggers?.[side];
        check(trig && typeof trig === 'object' && modes.includes(trig.mode), `force.triggers.${side} invalid`, f);
      }
      check(force.lightbar && ['red', 'green', 'blue'].every((k) => isNum(force.lightbar[k])), 'force.lightbar invalid', f);
      check(force.player_leds && isNum(force.player_leds.mask) && typeof force.player_leds.instant === 'boolean', 'force.player_leds invalid', f);
      check(isNum(force.haptic_power_level), 'force.haptic_power_level invalid', f);
      const audio = force.audio;
      check(audio && (audio.path === 'headphones' || audio.path === 'speaker') && isNum(audio.speaker_volume) && isNum(audio.headphone_volume) && isNum(audio.preamp_gain), 'force.audio invalid', f);
      check(isHex(force.frame_usb, /^02[0-9a-f]{94}$/), 'force.frame_usb invalid', f);
      check(isHex(force.frame_bt, /^31[0-9a-f]{154}$/), 'force.frame_bt invalid', f);
      check(force.last_command && typeof force.last_command === 'object' && force.last_command.ok === true, 'force.last_command invalid', f);
      check(Array.isArray(force.history) && force.history.length > 0, 'force.history empty/missing', f);
      if (Array.isArray(force.history) && force.history.length > 0) {
        const last = force.history[force.history.length - 1];
        check(last && typeof last === 'object' && typeof last.wire_hex === 'string' && isNum(last.timestamp_ms), 'force.history entry invalid', f);
      }
      if (cmdFile) {
        try {
          const cmdJson = readJson(cmdFile);
          check(force.frame_usb === cmdJson.wire_hex, 'force.frame_usb != command wire_hex', f);
          check(force.frame_bt === cmdJson.wire_bt_hex, 'force.frame_bt != command wire_bt_hex', f);
        } catch (error) {
          f.push(`command response unreadable: ${error.message}`);
        }
      }
    }
    finish(f, `ok physics count=${p?.count} rate=${p?.rate_hz} tilt=${p?.tilt} motors=${force?.motors?.left}/${force?.motors?.right}`);
  } else if (cmd === 'frame') {
    const j = readJson(args[0]);
    const f = [];
    check(j?.ok === true, `ok=${j?.ok}`, f);
    const input = j?.input;
    check(input && typeof input === 'object', 'input missing', f);
    if (input) {
      check(input.decoder === 'dualsense-usb-0x01', `decoder=${input.decoder}`, f);
      check(input.model === 'dualsense', `model=${input.model}`, f);
      check(input.transport === 'usb', `transport=${input.transport}`, f);
      check(input.sticks && ['lx', 'ly', 'rx', 'ry'].every((k) => isNum(input.sticks[k])), 'sticks invalid', f);
      check(input.triggers && isNum(input.triggers.l2) && isNum(input.triggers.r2), 'triggers invalid', f);
      check(Array.isArray(input.buttons), 'buttons not array', f);
      check(input.dpad && ['up', 'down', 'left', 'right'].every((k) => typeof input.dpad[k] === 'boolean'), 'dpad invalid', f);
      check(input.controls && typeof input.controls === 'object' && Object.keys(input.controls).length > 0, 'controls missing', f);
      check(input.raw && Array.isArray(input.raw.gyro) && input.raw.gyro.length === 3 && Array.isArray(input.raw.accel) && input.raw.accel.length === 3, 'raw invalid', f);
      check(Array.isArray(input.buttons) && input.buttons.length === 0, `rest frame buttons=${JSON.stringify(input.buttons)}`, f);
      check(input.triggers && Math.abs(input.triggers.l2) <= 0.01 && Math.abs(input.triggers.r2) <= 0.01, 'rest triggers nonzero', f);
      check(input.dpad && !input.dpad.up && !input.dpad.down && !input.dpad.left && !input.dpad.right, 'rest dpad pressed', f);
    }
    check(j && 'physics' in j, 'physics field missing', f);
    finish(f, `ok decoder=${input?.decoder} buttons=${input?.buttons?.length} controls=${input?.controls ? Object.keys(input.controls).length : 0}`);
  } else if (cmd === 'command') {
    const j = readJson(args[0]);
    const f = [];
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.command?.name === 'rumble', `command.name=${j?.command?.name}`, f);
    check(j?.command?.args && typeof j.command.args === 'object', 'command.args missing', f);
    if (j?.command?.args) {
      check(j.command.args.left === 200 && j.command.args.right === 120, `command.args=${JSON.stringify(j.command.args)}`, f);
    }
    check(j?.command?.duration_ms === 100, `command.duration_ms=${j?.command?.duration_ms}`, f);
    check(j?.interpretation?.kind === 'rumble', `interpretation.kind=${j?.interpretation?.kind}`, f);
    check(typeof j?.interpretation?.summary === 'string' && j.interpretation.summary.length > 0, 'interpretation.summary missing', f);
    check(j?.interpretation?.detail && typeof j.interpretation.detail === 'object', 'interpretation.detail missing', f);
    const wireUsb = j?.wire_hex;
    const wireBt = j?.wire_bt_hex;
    check(isHex(wireUsb, /^02[0-9a-f]{94}$/), 'wire_hex is not 48-byte lowercase USB 0x02 hex', f);
    check(isHex(wireBt, /^31[0-9a-f]{154}$/), 'wire_bt_hex is not 78-byte lowercase BT 0x31 hex', f);
    if (isHex(wireUsb, /^02[0-9a-f]{94}$/)) {
      const buf = Buffer.from(wireUsb, 'hex');
      check(buf.length === 48, 'USB length != 48', f);
      check(buf[3] === 120 && buf[4] === 200, `USB motor bytes right=${buf[3]} left=${buf[4]} (expected 120/200)`, f);
    }
    if (isHex(wireBt, /^31[0-9a-f]{154}$/)) {
      const buf = Buffer.from(wireBt, 'hex');
      check(buf.length === 78, 'BT length != 78', f);
      check(buf[0] === 0x31 && buf[2] === 0x10, 'BT header invalid', f);
      check((buf[1] & 0x0f) === 0, `BT header low nibble=0x${buf[1] & 0x0f}`, f);
      check(buf[5] === 120 && buf[6] === 200, `BT motor bytes right=${buf[5]} left=${buf[6]} (expected 120/200)`, f);
      check(buf.subarray(50, 74).every((b) => b === 0), 'BT padding bytes 50..73 not zero', f);
      const computed = crc32(Buffer.concat([Buffer.from([0xa2]), buf.subarray(0, 74)]));
      const stored = buf.readUInt32LE(74);
      check(computed === stored, `BT CRC=0x${computed.toString(16)} frame=0x${stored.toString(16)}`, f);
    }
    const vf = j?.valid_flags;
    check(vf && isNum(vf.flag0) && isNum(vf.flag1) && isNum(vf.flag2), 'valid_flags invalid', f);
    if (vf) {
      check((vf.flag0 & 0x02) !== 0, `flag0=0x${Number(vf.flag0).toString(16)} missing 0x02`, f);
      check((vf.flag0 & 0x01) === 0, `flag0=0x${Number(vf.flag0).toString(16)} has v1 bit 0x01 for default v2 rumble`, f);
      check((vf.flag2 & 0x04) !== 0, `flag2=0x${Number(vf.flag2).toString(16)} missing 0x04`, f);
    }
    finish(f, `ok wire_usb=${wireUsb?.length}B wire_bt=${wireBt?.length}B flag0=0x${Number(vf?.flag0).toString(16)} flag2=0x${Number(vf?.flag2).toString(16)}`);
  } else if (cmd === 'calibration') {
    const j = readJson(args[0]);
    const f = [];
    check(j?.ok === true, `ok=${j?.ok}`, f);
    finish(f, 'ok calibration accepted');
  } else if (cmd === 'press') {
    const j = readJson(args[0]);
    const expectedEvent = args[1] ?? 'press';
    const f = [];
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.control === 'cross', `control=${j?.control}`, f);
    check(j?.event === expectedEvent, `event=${j?.event}`, f);
    check(isNum(j?.profile), 'profile not numeric', f);
    check(j && 'android_command' in j && 'bridge_command' in j && 'pointer' in j, 'android_command/bridge_command/pointer keys missing', f);
    const action = j?.action;
    if (expectedEvent === 'release') {
      check(action && typeof action === 'object', 'release action missing/null', f);
      if (action && typeof action === 'object') {
        check(typeof action.raw === 'string' && action.raw.length > 0, 'action.raw missing', f);
        check(typeof action.type === 'string' && action.type.length > 0, 'action.type missing', f);
        check(typeof action.kind === 'string' && action.kind.length > 0, 'action.kind missing', f);
        if (action.type === 'android' && action.kind === 'key') {
          check(typeof j.android_command === 'string' && j.android_command.startsWith('input keyevent'), `android_command=${j.android_command}`, f);
        }
      }
    } else if (action !== null && action !== undefined) {
      check(typeof action === 'object' && typeof action.raw === 'string' && typeof action.type === 'string' && typeof action.kind === 'string', 'action object invalid', f);
    }
    finish(f, `ok event=${j?.event} profile=${j?.profile} action=${action ? `${action.type}:${action.kind}:${action.raw}` : 'null'} android=${j?.android_command ?? 'null'} bridge=${j?.bridge_command ?? 'null'}`);
  } else if (cmd === 'png') {
    const buf = readFileSync(args[0]);
    const f = [];
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    check(buf.length > 33 && buf.subarray(0, 8).equals(signature), 'not a PNG signature', f);
    if (f.length === 0) {
      let off = 8;
      let ihdr = null;
      let palette = null;
      const idat = [];
      let sawIend = false;
      while (off + 8 <= buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.toString('ascii', off + 4, off + 8);
        const dataStart = off + 8;
        const dataEnd = dataStart + len;
        if (dataEnd + 4 > buf.length) { f.push('truncated PNG chunk'); break; }
        if (type === 'IHDR') {
          ihdr = {
            width: buf.readUInt32BE(dataStart), height: buf.readUInt32BE(dataStart + 4),
            bitDepth: buf[dataStart + 8], colorType: buf[dataStart + 9],
            compression: buf[dataStart + 10], filter: buf[dataStart + 11], interlace: buf[dataStart + 12],
          };
        } else if (type === 'PLTE') {
          palette = buf.subarray(dataStart, dataEnd);
        } else if (type === 'IDAT') {
          idat.push(buf.subarray(dataStart, dataEnd));
        } else if (type === 'IEND') {
          sawIend = true;
          break;
        }
        off = dataEnd + 4;
      }
      check(ihdr !== null, 'IHDR missing', f);
      check(sawIend, 'IEND missing', f);
      if (ihdr) {
        check(ihdr.width > 0 && ihdr.height > 0, 'invalid PNG dimensions', f);
        const supported =
          (ihdr.colorType === 0 && ihdr.bitDepth === 8) ||
          (ihdr.colorType === 2 && ihdr.bitDepth === 8) ||
          (ihdr.colorType === 3 && [1, 2, 4, 8].includes(ihdr.bitDepth)) ||
          (ihdr.colorType === 4 && ihdr.bitDepth === 8) ||
          (ihdr.colorType === 6 && ihdr.bitDepth === 8);
        check(supported, `unsupported PNG depth=${ihdr.bitDepth} color=${ihdr.colorType}`, f);
        check(ihdr.interlace === 0, 'interlaced PNG unsupported', f);
        if (ihdr.colorType === 3) check(palette !== null && palette.length >= 3, 'palette PNG missing PLTE', f);
      }
      if (f.length === 0) {
        const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.colorType];
        const bpp = Math.max(1, Math.ceil((channels * ihdr.bitDepth) / 8));
        const stride = Math.ceil((ihdr.width * channels * ihdr.bitDepth) / 8);
        const raw = zlib.inflateSync(Buffer.concat(idat));
        const expected = (stride + 1) * ihdr.height;
        check(raw.length >= expected, `inflated data ${raw.length} < expected ${expected}`, f);
        if (f.length === 0) {
          const prev = Buffer.alloc(stride);
          const cur = Buffer.alloc(stride);
          let sum = 0;
          let count = 0;
          let pos = 0;
          let filterOk = true;
          const addRgb = (r, g, b) => { sum += r + g + b; count += 3; };
          for (let y = 0; y < ihdr.height && filterOk; y++) {
            const filter = raw[pos++];
            for (let x = 0; x < stride; x++) {
              const rawByte = raw[pos++];
              const left = x >= bpp ? cur[x - bpp] : 0;
              const up = prev[x];
              const upLeft = x >= bpp ? prev[x - bpp] : 0;
              let value;
              if (filter === 0) value = rawByte;
              else if (filter === 1) value = rawByte + left;
              else if (filter === 2) value = rawByte + up;
              else if (filter === 3) value = rawByte + ((left + up) >> 1);
              else if (filter === 4) {
                const p = left + up - upLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upLeft);
                const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
                value = rawByte + pr;
              } else {
                f.push(`unsupported PNG filter ${filter}`);
                filterOk = false;
                break;
              }
              cur[x] = value & 0xff;
            }
            if (!filterOk) break;
            if (ihdr.colorType === 3 && ihdr.bitDepth < 8) {
              const perByte = 8 / ihdr.bitDepth;
              const mask = (1 << ihdr.bitDepth) - 1;
              for (let px = 0; px < ihdr.width; px++) {
                const byte = cur[Math.floor(px / perByte)];
                const shift = 8 - ihdr.bitDepth - (px % perByte) * ihdr.bitDepth;
                const idx = (byte >> shift) & mask;
                if (idx * 3 + 2 < palette.length) addRgb(palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]);
              }
            } else if (ihdr.colorType === 3) {
              for (let px = 0; px < ihdr.width; px++) {
                const idx = cur[px];
                if (idx * 3 + 2 < palette.length) addRgb(palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]);
              }
            } else if (ihdr.colorType === 0) {
              for (let px = 0; px < ihdr.width; px++) addRgb(cur[px], cur[px], cur[px]);
            } else if (ihdr.colorType === 4) {
              for (let px = 0; px < ihdr.width; px++) addRgb(cur[px * 2], cur[px * 2], cur[px * 2]);
            } else {
              for (let px = 0; px < ihdr.width; px++) addRgb(cur[px * channels], cur[px * channels + 1], cur[px * channels + 2]);
            }
            prev.set(cur);
          }
          if (filterOk) {
            const mean = count > 0 ? sum / (count * 255) : 0;
            check(mean > 0.001, `screenshot is all black (mean=${mean.toFixed(6)})`, f);
            finish(f, `ok ${ihdr.width}x${ihdr.height} depth=${ihdr.bitDepth} color=${ihdr.colorType} mean=${mean.toFixed(4)}`);
          }
        }
      }
    }
    finish(f, 'ok png');
  } else if (cmd === 'ui') {
    const text = readFileSync(args[0], 'utf8');
    const mode = args[1] ?? 'base';
    const f = [];
    check(text.includes('<hierarchy'), 'missing <hierarchy> root', f);
    const nodeCount = (text.match(/<node\b/g) ?? []).length;
    check(nodeCount > 0, 'no <node> elements', f);
    const hasPackage = text.includes('dev.rosebutton.apk');
    check(hasPackage, 'package dev.rosebutton.apk not present in dump', f);
    const labels = [...text.matchAll(/text="([^"]*)"/g)]
      .map((m) => m[1].trim().toLowerCase())
      .filter((l) => l.length > 0 && l.length <= 24 && !l.includes('\n'));
    const hasRosebutton = labels.some((l) => (l === 'rosebutton' || l === 'rose' || l.startsWith('rosebutton')) && !l.includes('xxt'));
    const hasXxt = labels.some((l) => l.includes('xxt'));
    const hasBridge = labels.some((l) => l === 'bridge' || l.startsWith('bridge'));
    const hasStudio = labels.some((l) => l.includes('studio'));
    const tabs = [];
    if (hasRosebutton) tabs.push('rosebutton');
    if (hasXxt) tabs.push('rosebuttonxxt');
    if (hasBridge) tabs.push('bridge');
    if (hasStudio) tabs.push('studio');
    check(hasRosebutton, 'tab label rosebutton not found in dump', f);
    check(hasXxt, 'tab label rosebuttonxxt/xxt not found in dump', f);
    check(hasBridge, 'tab label bridge not found in dump', f);
    let detected = 'base';
    if (mode === 'studio') {
      if (!hasStudio) f.push('tab label studio not found in dump (round-2 APK requires 4 tabs)');
      const lowerAll = text.toLowerCase();
      check(lowerAll.includes('opendesign generate'), 'studio page marker "OpenDesign Generate" not found in dump', f);
      check(lowerAll.includes('image inspector'), 'studio page marker "Image Inspector" not found in dump', f);
      check(lowerAll.includes('self-improvement'), 'studio page marker "Self-improvement" not found in dump', f);
      detected = 'round2-studio';
    } else if (mode === 'round2') {
      if (!hasStudio) f.push('tab label studio not found in dump (round-2 APK requires 4 tabs)');
      detected = 'round2';
    } else if (hasStudio) {
      f.push('studio tab present but all round-2 HTTP probes returned 404/501 (inconsistent base/round-2 surfaces)');
      detected = 'inconsistent';
    }
    finish(f, `ok nodes=${nodeCount} package_present=${hasPackage} mode=${detected} tabs=${tabs.join(',')} bytes=${text.length}`);
  } else if (cmd === 'tabcenter') {
    const text = readFileSync(args[0], 'utf8');
    const want = String(args[1] ?? '').toLowerCase();
    const nodes = text.split(/<node\b/).slice(1);
    const candidates = [];
    for (const node of nodes) {
      const textMatch = /text="([^"]*)"/.exec(node);
      if (!textMatch) continue;
      const label = textMatch[1].trim().toLowerCase();
      if (!label || label.length > 24 || label.includes('\n')) continue;
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
      if (!b) continue;
      const x1 = Number(b[1]), y1 = Number(b[2]), x2 = Number(b[3]), y2 = Number(b[4]);
      if (x2 <= x1 || y2 <= y1) continue;
      candidates.push({ label, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2) });
    }
    let matchers;
    if (want === 'xxt') matchers = [(l) => l.includes('xxt')];
    else if (want === 'rosebutton') matchers = [(l) => l === 'rosebutton', (l) => l === 'rose', (l) => l.startsWith('rosebutton') && !l.includes('xxt')];
    else if (want === 'bridge') matchers = [(l) => l === 'bridge', (l) => l.startsWith('bridge')];
    else if (want === 'studio') matchers = [(l) => l === 'studio', (l) => l.includes('studio')];
    else matchers = [(l) => l === want];
    let found = null;
    for (const matcher of matchers) {
      found = candidates.find((c) => matcher(c.label)) ?? null;
      if (found) break;
    }
    if (!found) fail(`tab ${args[1]} not found with valid bounds`);
    pass(`${found.cx} ${found.cy}`);
  } else if (cmd === 'pkgmeta') {
    const text = readFileSync(args[0], 'utf8');
    const expectRelease = args[1] === 'release';
    const f = [];
    const versionName = /versionName=([^\s]+)/.exec(text)?.[1] ?? null;
    const versionCode = /versionCode=(\d+)/.exec(text)?.[1] ?? null;
    const minSdk = /minSdk=(\d+)/.exec(text)?.[1] ?? null;
    const targetSdk = /targetSdk=(\d+)/.exec(text)?.[1] ?? null;
    const flagMatches = [...text.matchAll(/(?:pkgFlags|flags)=\[([^\]]*)\]/g)].map((m) => m[1]);
    const flags = flagMatches.join(' ').trim();
    const debuggable = /\bDEBUGGABLE\b/.test(flags) || /\bdebuggable=(true|1)\b/i.test(text);
    check(text.includes('dev.rosebutton.apk'), 'package dev.rosebutton.apk not in dumpsys output', f);
    check(typeof versionName === 'string' && versionName.length > 0, 'versionName missing', f);
    check(typeof versionCode === 'string' && /^\d+$/.test(versionCode), 'versionCode missing', f);
    if (expectRelease) {
      check(versionName === '0.2.1', `versionName=${versionName} (expected 0.2.1)`, f);
      check(versionCode === '3', `versionCode=${versionCode} (expected 3)`, f);
      check(!debuggable, 'release APK is debuggable (flag DEBUGGABLE present)', f);
      if (minSdk !== null) check(minSdk === '29', `minSdk=${minSdk} (expected 29)`, f);
      if (targetSdk !== null) check(targetSdk === '36', `targetSdk=${targetSdk} (expected 36)`, f);
    }
    finish(f, `ok versionName=${versionName} versionCode=${versionCode} debuggable=${debuggable} minSdk=${minSdk} targetSdk=${targetSdk} flags=${JSON.stringify(flags.slice(0, 120))}`);
  } else if (cmd === 'spatial') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    const s = j?.spatial ?? j?.details ?? null;
    check(s && typeof s === 'object', 'spatial snapshot missing', f);
    if (s && typeof s === 'object') {
      check(isNum(s.window_ms) && s.window_ms >= 20 && s.window_ms <= 2000, `window_ms=${s.window_ms}`, f);
      check(typeof s.transport === 'string' && s.transport.length > 0, 'transport missing', f);
      check(isNum(s.rate_hz) && s.rate_hz > 0, `rate_hz=${s.rate_hz}`, f);
      check(isNum(s.reports) && s.reports >= 1, `reports=${s.reports}`, f);
      const pose = s.pose;
      check(pose && typeof pose === 'object' && isNum(pose.pitch_deg) && isNum(pose.roll_deg), 'pose pitch/roll invalid', f);
      check(typeof pose?.tilt === 'string' && pose.tilt.length > 0, 'pose.tilt missing', f);
      if (typeof pose?.tilt === 'string') check(pose.tilt.startsWith('flat face up'), `pose.tilt=${pose.tilt}`, f);
      check(typeof s.nav === 'string', `nav=${s.nav}`, f);
      for (const side of ['left', 'right']) {
        const st = s.sticks?.[side];
        check(st && typeof st === 'object' && typeof st.dir === 'string' && isNum(st.magnitude) && isNum(st.x) && isNum(st.y), `sticks.${side} invalid`, f);
      }
      check(typeof s.dpad === 'string', `dpad=${s.dpad}`, f);
      check(Array.isArray(s.touches), 'touches not array', f);
      for (const t of s.touches ?? []) {
        check(t && isNum(t.slot) && isNum(t.id) && isNum(t.raw_x) && isNum(t.raw_y) && isNum(t.norm_x) && isNum(t.norm_y) && isNum(t.cell_x) && isNum(t.cell_y) && typeof t.zone === 'string', 'touch entry invalid', f);
      }
    }
    const text = j?.text;
    check(typeof text === 'string' && text.length > 0 && text.length <= 600, 'text missing/too long', f);
    if (typeof text === 'string') {
      check(/^space \d+ Hz, \d+ reports \| pose pitch -?\d+\.\d{2} roll -?\d+\.\d{2} deg \| tilt .+ \| nav .+ \| sticks L .+ R .+ \| dpad .+ \| touch .+$/.test(text), `text format invalid: ${text.slice(0, 160)}`, f);
      if (s && isNum(s.pose?.pitch_deg) && isNum(s.pose?.roll_deg)) {
        const fmt = (v) => {
          const out = v.toFixed(2);
          return out === '-0.00' ? '0.00' : out;
        };
        check(text.includes(`pose pitch ${fmt(s.pose.pitch_deg)} roll ${fmt(s.pose.roll_deg)} deg`), 'text pose does not match snapshot', f);
      }
    }
    finish(f, `ok reports=${s?.reports} rate=${s?.rate_hz} pose=${s?.pose?.pitch_deg}/${s?.pose?.roll_deg} tilt=${s?.pose?.tilt} nav=${s?.nav}`);
  } else if (cmd === 'settings') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.schema === 'rosebutton.settings.v1', `schema=${j?.schema}`, f);
    const od = j?.openDesign;
    check(od && typeof od === 'object', 'openDesign missing', f);
    if (od && typeof od === 'object') {
      check(typeof od.baseUrl === 'string' && (/^https:\/\//.test(od.baseUrl) || /^http:\/\/(127\.0\.0\.1|localhost|10\.0\.2\.2)(:|\/|$)/.test(od.baseUrl)), `openDesign.baseUrl=${od.baseUrl}`, f);
      check(od.model === 'gpt-image-2.6-flare', `openDesign.model=${od.model}`, f);
      check(typeof od.hasApiKey === 'boolean', 'openDesign.hasApiKey not boolean', f);
      for (const key of ['apiKey', 'key', 'token', 'secret']) check(!(key in od), `openDesign leaks ${key} field`, f);
    }
    const hr = j?.hostRelay;
    check(hr && typeof hr === 'object', 'hostRelay missing', f);
    if (hr && typeof hr === 'object') {
      check(typeof hr.url === 'string', `hostRelay.url=${hr.url}`, f);
      check(typeof hr.hasToken === 'boolean', 'hostRelay.hasToken not boolean', f);
      for (const key of ['token', 'apiKey', 'secret']) check(!(key in hr), `hostRelay leaks ${key} field`, f);
    }
    const lm = j?.localModel;
    check(lm && typeof lm === 'object' && typeof lm.url === 'string', 'localModel.url missing', f);
    check(isNum(j?.probeTimeoutMs) && j.probeTimeoutMs >= 500 && j.probeTimeoutMs <= 5000, `probeTimeoutMs=${j?.probeTimeoutMs}`, f);
    check(!/"(?:apiKey|token|secret|password)"\s*:\s*"[^"]+"/.test(JSON.stringify(j)), 'raw secret value echoed in settings JSON', f);
    finish(f, `ok schema=${j?.schema} model=${od?.model} hasApiKey=${od?.hasApiKey} hasToken=${hr?.hasToken} localModelUrl=${JSON.stringify(lm?.url)} probeTimeoutMs=${j?.probeTimeoutMs}`);
  } else if (cmd === 'services') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(typeof j?.checked_at === 'string' && j.checked_at.length > 0, 'checked_at missing', f);
    const svc = j?.services;
    check(svc && typeof svc === 'object' && !Array.isArray(svc), 'services missing/not object', f);
    const names = [];
    if (svc && typeof svc === 'object') {
      for (const [name, value] of Object.entries(svc)) {
        names.push(name);
        check(value && typeof value === 'object', `services.${name} not object`, f);
        if (!value || typeof value !== 'object') continue;
        check(typeof value.configured === 'boolean', `services.${name}.configured not boolean`, f);
        check(typeof value.ok === 'boolean', `services.${name}.ok not boolean`, f);
        if ('status' in value) check(isNum(value.status) || typeof value.status === 'string', `services.${name}.status invalid`, f);
        if ('latency_ms' in value) check(isNum(value.latency_ms) && value.latency_ms >= 0, `services.${name}.latency_ms invalid`, f);
        if ('error' in value && value.error !== null) check(typeof value.error === 'string', `services.${name}.error not string`, f);
      }
      check(names.length >= 1, 'services empty', f);
    }
    const raw = JSON.stringify(j);
    check(!/"(?:apiKey|token|secret|password)"\s*:\s*"[^"]+"/.test(raw), 'secret value in services JSON', f);
    check(!/Bearer\s+\S+/i.test(raw), 'Bearer token leaked in services JSON', f);
    finish(f, `ok services=${names.join(',')} checked_at=${j?.checked_at}`);
  } else if (cmd === 'catalog') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.source === 'bundled', `source=${j?.source} (expected bundled offline catalog)`, f);
    check(typeof j?.catalog_version === 'string' && j.catalog_version.length > 0, 'catalog_version missing', f);
    check(typeof j?.generated_at === 'string' && j.generated_at.length > 0, 'generated_at missing', f);
    check(j?.defaultModel === 'gpt-image-2.6-flare', `defaultModel=${j?.defaultModel}`, f);
    const models = Array.isArray(j?.models) ? j.models : null;
    check(models !== null && models.length > 0, 'models missing/empty', f);
    let flare = null;
    for (const m of models ?? []) {
      const id = m?.model ?? m?.id ?? m?.name;
      if (id === 'gpt-image-2.6-flare') { flare = m; break; }
    }
    check(flare !== null, 'gpt-image-2.6-flare not in bundled catalog models', f);
    finish(f, `ok source=${j?.source} version=${j?.catalog_version} models=${models?.length ?? 0} flare=${flare ? 'present' : 'missing'}`);
  } else if (cmd === 'improve') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j && 'history' in j, 'history field missing', f);
    finish(f, `ok keys=${Object.keys(j ?? {}).join(',')}`);
  } else if (cmd === 'statespatial') {
    const state = readJson(args[0]);
    const sp = readJson(args[1]);
    const f = [];
    check(state && typeof state === 'object', 'state not object', f);
    check('spatial' in (state ?? {}), '/state missing spatial field (contract rosebutton.bridge.v1)', f);
    const st = state?.spatial;
    const snap = sp?.spatial ?? null;
    check(st && typeof st === 'object' && !Array.isArray(st), '/state.spatial not object/null', f);
    check(sp?.ok === true && snap && typeof snap === 'object', '/spatial snapshot missing', f);
    if (st && typeof st === 'object' && snap && typeof snap === 'object') {
      const diffs = [];
      const walk = (expected, actual, p) => {
        if (diffs.length >= 6) return;
        if (expected === null || typeof expected !== 'object') {
          if (typeof expected === 'number' && typeof actual === 'number') {
            if (!Number.isFinite(actual) || Math.abs(expected - actual) > 1e-9) diffs.push(`${p}: ${expected} vs ${actual}`);
          } else if (expected !== actual) diffs.push(`${p}: ${JSON.stringify(expected)} vs ${JSON.stringify(actual)}`);
          return;
        }
        if (actual === null || typeof actual !== 'object') { diffs.push(`${p}: expected object/array`); return; }
        if (Array.isArray(expected)) {
          if (!Array.isArray(actual) || actual.length !== expected.length) { diffs.push(`${p}: array length mismatch`); return; }
          for (let i = 0; i < expected.length; i++) walk(expected[i], actual[i], `${p}[${i}]`);
          return;
        }
        for (const key of Object.keys(expected)) {
          if (key === 'extensions' && !(key in actual)) continue;
          if (!(key in actual)) { diffs.push(`${p}.${key}: missing in /state.spatial`); continue; }
          walk(expected[key], actual[key], `${p}.${key}`);
        }
        for (const key of Object.keys(actual)) {
          if (!(key in expected) && key !== 'extensions') diffs.push(`${p}.${key}: unexpected`);
        }
      };
      walk(snap, st, 'spatial');
      for (const d of diffs) f.push(d);
    }
    finish(f, `ok /state.spatial matches /spatial snapshot (tol 1e-9)`);
  } else if (cmd === 'routeguard') {
    const code = String(args[0] ?? '');
    const bodyFile = args[1];
    const f = [];
    check(code === '404' || code === '403' || code === '400', `loopback /opendesign/generated returned HTTP ${code} (expected 403/404)`, f);
    if (bodyFile && bodyFile !== '-') {
      try {
        const buf = readFileSync(bodyFile);
        const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        check(!(buf.length >= 8 && buf.subarray(0, 8).equals(pngSig)), 'loopback returned PNG bytes for generated route', f);
        check(!buf.toString('utf8').includes('root:x:0:0'), 'path traversal leaked /etc/passwd', f);
      } catch {
        // empty body is fine for 404
      }
    }
    finish(f, `ok generated route guarded (HTTP ${code})`);
  } else if (cmd === 'secretScan') {
    const patterns = [
      { name: 'openai-key', re: /sk-[A-Za-z0-9_-]{16,}/ },
      { name: 'bearer', re: /Bearer\s+[A-Za-z0-9._\-]{8,}/ },
      { name: 'secret-field', re: /"(?:apiKey|token|secret|password)"\s*:\s*"[^"]+"/ },
      { name: 'signed-url', re: /https?:\/\/[^\s"?]+\?[^\s"]*(?:signature=|token=|sig=|X-Amz-Signature=)/i },
    ];
    const f = [];
    let scanned = 0;
    for (const file of args) {
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      scanned++;
      for (const p of patterns) {
        if (p.re.test(text)) f.push(`${path.basename(file)}: ${p.name}`);
      }
    }
    check(scanned > 0, 'no files scanned', f);
    finish(f, `ok scanned=${scanned} files no secrets/signed-url values`);
  } else if (cmd === 'meta') {
    const out = args[0];
    const meta = {};
    for (const arg of args.slice(1)) {
      const idx = arg.indexOf('=');
      if (idx <= 0) continue;
      const key = arg.slice(0, idx);
      const raw = arg.slice(idx + 1);
      const value = /^\d+$/.test(raw) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw;
      setPath(meta, key.split('.'), value);
    }
    writeFileSync(out, JSON.stringify(meta, null, 2));
    pass('ok');
  } else if (cmd === 'evidence') {
    const checksFile = args[0];
    const metaFile = args[1];
    const out = args[2];
    const lines = readFileSync(checksFile, 'utf8').split('\n').filter((line) => line.length > 0);
    const checks = lines.map((line) => {
      const parts = line.split('\t');
      return { id: parts[1] ?? '', status: parts[0] ?? '', detail: parts.slice(2).join('\t') };
    });
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    const counts = {
      pass: checks.filter((c) => c.status === 'PASS').length,
      fail: checks.filter((c) => c.status === 'FAIL').length,
      skip: checks.filter((c) => c.status === 'SKIP').length,
    };
    const payload = {
      schema: 'rosebutton.verify.emulator.v2',
      generated_at: new Date().toISOString(),
      ok: counts.fail === 0,
      counts,
      ...meta,
      checks,
    };
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`);
    pass(`RESULT: ${payload.ok ? 'PASS' : 'FAIL'} (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip)`);
  } else {
    fail(`unknown helper command: ${cmd}`);
  }
} catch (error) {
  fail(error.message);
}
NODE

META_KV+=(
  "repo_root=$REPO_ROOT"
  "apk=$APK_PATH"
  "label=$LABEL"
  "instance=$INSTANCE"
  "state_dir=$STATE_DIR"
  "ports.emulator=$PORT"
  "ports.emulator_adb=$((PORT + 1))"
  "ports.adb_server=$ADB_PORT"
  "ports.host_bridge=$HOST_BRIDGE_PORT"
  "ports.relay=$RELAY_PORT"
  "artifacts.screenshot=$SHOT_FILE"
  "artifacts.ui_dump=$UI_FILE"
  "artifacts.logcat=$LOGCAT_FILE"
  "artifacts.log=$LOG_FILE"
  "artifacts.evidence_json=$JSON_FILE"
  "artifacts.studio_screenshot=$STUDIO_SHOT_FILE"
  "artifacts.studio_scroll_screenshot=$STUDIO_SCROLL_FILE"
  "artifacts.studio_ui_dump=$STUDIO_UI_FILE"
  "artifacts.live_dualsense=$LIVE_EVIDENCE_FILE"
)

rom_timeout() {
  local seconds="$1"
  shift
  timeout "$seconds" env \
    ANDYPIP_STATE="$STATE_DIR" \
    ANDYPIP_INSTANCE="$INSTANCE" \
    ANDYPIP_PORT="$PORT" \
    ANDYPIP_ADB_PORT="$ADB_PORT" \
    "$ROM_BIN" "$@"
}

port_check() { # port -> prints free|busy|error (always returns 0; fail-closed on probe failure)
  local port="$1" out rc
  command -v ss >/dev/null 2>&1 || { printf 'error'; return 0; }
  out="$(ss -ltnH 2>/dev/null)"; rc=$?
  [ "$rc" -eq 0 ] || { printf 'error'; return 0; }
  if printf '%s\n' "$out" | awk -v suffix=":${port}" 'substr($4, length($4)-length(suffix)+1)==suffix { found=1 } END { exit !found }'; then
    printf 'busy'
  else
    printf 'free'
  fi
}

record() {
  local status="$1" id="$2" detail="$3"
  detail="$(printf '%s' "$detail" | tr '\t\r\n' '   ')"
  printf '%s\t%s\t%s\n' "$status" "$id" "$detail" >> "$CHECKS_FILE"
  printf '%-4s %s: %s\n' "$status" "$id" "$detail"
  case "$status" in
    PASS) PASS_COUNT=$((PASS_COUNT + 1)) ;;
    FAIL) FAIL_COUNT=$((FAIL_COUNT + 1)) ;;
    SKIP) SKIP_COUNT=$((SKIP_COUNT + 1)) ;;
  esac
}

http_get() {
  local url_path="$1" out="$2" code
  code="$(curl --silent --show-error --connect-timeout 2 --max-time 5 --output "$out" --write-out '%{http_code}' \
    "http://127.0.0.1:${HOST_BRIDGE_PORT}${url_path}" 2>"$WORK_DIR/curl.err")" || true
  HTTP_CODE="${code:-000}"
}

http_post() {
  local url_path="$1" body="$2" out="$3" ctype="${4:-text/plain}" code
  code="$(curl --silent --show-error --connect-timeout 2 --max-time 5 -X POST -H "Content-Type: ${ctype}" \
    --data-binary "@${body}" --output "$out" --write-out '%{http_code}' \
    "http://127.0.0.1:${HOST_BRIDGE_PORT}${url_path}" 2>"$WORK_DIR/curl.err")" || true
  HTTP_CODE="${code:-000}"
}

http_get_long() {
  local url_path="$1" out="$2" code
  code="$(curl --silent --show-error --connect-timeout 2 --max-time 25 --output "$out" --write-out '%{http_code}' \
    "http://127.0.0.1:${HOST_BRIDGE_PORT}${url_path}" 2>"$WORK_DIR/curl.err")" || true
  HTTP_CODE="${code:-000}"
}

validator() {
  "$NODE_BIN" "$HELPER" "$@" 2>&1
}

check_validator() {
  local id="$1"
  shift
  local out rc
  out="$(validator "$@")"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    record PASS "$id" "$out"
  else
    record FAIL "$id" "${out:-validator failed}"
  fi
  return 0
}

write_evidence_files() {
  if ! "$NODE_BIN" "$HELPER" meta "$WORK_DIR/meta.json" "${META_KV[@]}" >/dev/null 2>&1; then
    echo "failed to write meta json" >&2
    return 1
  fi
  if ! "$NODE_BIN" "$HELPER" evidence "$CHECKS_FILE" "$WORK_DIR/meta.json" "$JSON_FILE"; then
    echo "failed to write evidence JSON $JSON_FILE" >&2
    return 1
  fi
  return 0
}

write_evidence_or_fallback() {
  if write_evidence_files; then return 0; fi
  echo "failed to write evidence JSON $JSON_FILE; writing minimal failure JSON" >&2
  write_minimal_failure_json evidenceWrite "failed to write evidence JSON"
  return 1
}

reap_private_adb() {
  # Only touches our isolated private adb server on $ADB_PORT (never shared 5037).
  local adb_bin="" cand pid
  for cand in /home/vgpnk/Projects/andypip/rom/out/adb/adb /home/vgpnk/Projects/andypip/rom/adb/adb "$(command -v adb 2>/dev/null || true)"; do
    [ -n "$cand" ] && [ -x "$cand" ] && { adb_bin="$cand"; break; }
  done
  if [ -n "$adb_bin" ]; then
    mkdir -p "$STATE_DIR/adb" 2>/dev/null || true
    timeout 15 env HOME="$STATE_DIR/adb" TMPDIR="$STATE_DIR/adb" ANDROID_ADB_SERVER_PORT="$ADB_PORT" ADB_EMU=0 "$adb_bin" kill-server >/dev/null 2>&1 || true
  fi
  pid="$(ss -ltnpH 2>/dev/null | awk -v suffix=":${ADB_PORT}" 'substr($4, length($4)-length(suffix)+1)==suffix { if (match($0, /pid=[0-9]+/)) { print substr($0, RSTART+4, RLENGTH-4); exit } }')"
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    sleep 0.5
    kill -9 "$pid" 2>/dev/null || true
  fi
  return 0
}

do_stop_and_cleanup() {
  [ "$STOPPED_CHECKED" -eq 1 ] && return 0
  STOPPED_CHECKED=1
  if [ "$FORWARD_ADDED" -eq 1 ]; then
    if rom_timeout 20 adb forward --remove "tcp:${HOST_BRIDGE_PORT}" >/dev/null 2>&1; then
      FORWARD_STATE="true"
    else
      FORWARD_STATE="false"
    fi
    FORWARD_ADDED=0
  fi
  local stop_out="" stop_rc=0
  if [ "$STARTED" -eq 1 ] && [ "$STOPPED" -eq 0 ]; then
    stop_out="$(rom_timeout 150 stop 2>&1)"
    stop_rc=$?
    STOPPED=1
    printf '%s\n' "$stop_out" > "$WORK_DIR/stop.log"
  fi
  [ "$STARTED" -eq 1 ] || return 0
  if [ "$stop_rc" -eq 0 ]; then
    record PASS stopInstance "andypip-rom stop exit 0"
  else
    record FAIL stopInstance "andypip-rom stop exit ${stop_rc}: $(printf '%s' "$stop_out" | tail -n 2 | tr '\n' ' ')"
  fi
  local adb_state forward_state
  adb_state="$(port_check "$ADB_PORT")"
  forward_state="$(port_check "$HOST_BRIDGE_PORT")"
  if [ "$adb_state" = "busy" ] || [ "$forward_state" = "busy" ]; then
    reap_private_adb
  fi
  local deadline=$((SECONDS + 20)) busy="" p state
  while :; do
    busy=""
    for p in "$PORT" $((PORT + 1)) "$ADB_PORT" "$HOST_BRIDGE_PORT"; do
      state="$(port_check "$p")"
      case "$state" in
        busy) busy="$busy $p" ;;
        error) busy="$busy ${p}(probe-error)" ;;
      esac
    done
    [ -z "$busy" ] && break
    [ "$SECONDS" -ge "$deadline" ] && break
    sleep 0.5
  done
  if [ -z "$busy" ]; then
    record PASS cleanupPorts "ports ${PORT},$((PORT + 1)),${ADB_PORT},${HOST_BRIDGE_PORT} released"
  else
    record FAIL cleanupPorts "ports still listening/unverified:${busy}"
  fi
  local status_out instance_stopped_meta=false
  status_out="$(rom_timeout 20 status 2>&1 || true)"
  if printf '%s\n' "$status_out" | grep -qE '^state[[:space:]]+stopped'; then
    record PASS instanceStopped "andypip-rom status reports state stopped"
    [ "$stop_rc" -eq 0 ] && instance_stopped_meta=true
  else
    record FAIL instanceStopped "status not stopped: $(printf '%s' "$status_out" | head -n 3 | tr '\n' ' ')"
  fi
  local leftovers="" ep proc
  if [ -f "$STATE_DIR/$INSTANCE/emulator.pid" ]; then
    ep="$(cat "$STATE_DIR/$INSTANCE/emulator.pid" 2>/dev/null || true)"
    if [ -n "$ep" ] && kill -0 "$ep" 2>/dev/null; then leftovers="pid:$ep"; fi
  fi
  for proc in /proc/[0-9]*; do
    [ "$(readlink "$proc/cwd" 2>/dev/null || true)" = "$STATE_DIR/$INSTANCE" ] || continue
    case "$(readlink "$proc/exe" 2>/dev/null || true)" in
      *emulator*|*qemu*) leftovers="$leftovers ${proc#/proc/}" ;;
    esac
  done
  if [ -z "$leftovers" ]; then
    record PASS cleanupProcesses "no emulator/qemu process left for $INSTANCE"
  else
    record FAIL cleanupProcesses "leftover processes:${leftovers}"
    instance_stopped_meta=false
  fi
  META_KV+=("cleanup.forward_removed=$FORWARD_STATE" "cleanup.instance_stopped=$instance_stopped_meta")
  return 0
}

fatal() {
  local id="$1" detail="$2"
  record FAIL "$id" "$detail"
  do_stop_and_cleanup
  write_evidence_or_fallback || true
  FINALIZED=1
  exit 1
}

cleanup_trap() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ "$FINALIZED" -eq 0 ]; then
    record FAIL scriptAborted "script exited before completion (exit ${rc})"
    do_stop_and_cleanup
    write_evidence_or_fallback || true
    FINALIZED=1
  fi
  [ -n "$WORK_DIR" ] && rm -rf "$WORK_DIR" 2>/dev/null
  exit "$rc"
}
trap cleanup_trap EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---------------------------------------------------------------- preflight
if [ ! -x "$ROM_BIN" ]; then
  fatal preflight "andypip-rom not executable at $ROM_BIN"
fi
if [ ! -s "$APK_PATH" ]; then
  fatal preflight "APK missing or empty: $APK_PATH"
fi
APK_BYTES="$(stat -c %s "$APK_PATH" 2>/dev/null || echo 0)"
APK_SHA256="$(sha256sum "$APK_PATH" 2>/dev/null | awk '{print $1}' || true)"
APK_KIND="other"
case "$(basename "$APK_PATH")" in
  *release*) APK_KIND="release" ;;
  *debug*) APK_KIND="debug" ;;
esac
record PASS preflightApk "APK present: $APK_PATH (${APK_BYTES} bytes sha256=${APK_SHA256})"
META_KV+=("apk_sha256=$APK_SHA256" "apk_bytes=$APK_BYTES" "apk_kind=$APK_KIND")

FORBIDDEN_PORTS=" 5037 5580 5582 5583 5590 5591 15042 5554 5555 "
for p in "$PORT" $((PORT + 1)) "$ADB_PORT" "$HOST_BRIDGE_PORT" "$RELAY_PORT"; do
  case "$FORBIDDEN_PORTS" in
    *" $p "*) fatal preflightIsolation "forbidden port $p (live demo 5590/5037 or parent 5582/15042 must never be used)" ;;
  esac
done
if [ "$PORT" = "$ADB_PORT" ] || [ "$PORT" = "$HOST_BRIDGE_PORT" ] || [ "$PORT" = "$RELAY_PORT" ] \
  || [ "$ADB_PORT" = "$HOST_BRIDGE_PORT" ] || [ "$ADB_PORT" = "$RELAY_PORT" ] \
  || [ "$HOST_BRIDGE_PORT" = "$RELAY_PORT" ] || [ $((PORT + 1)) = "$ADB_PORT" ] \
  || [ $((PORT + 1)) = "$HOST_BRIDGE_PORT" ] || [ $((PORT + 1)) = "$RELAY_PORT" ]; then
  fatal preflightIsolation "ports not distinct: emulator=${PORT}/$((PORT + 1)) adb=${ADB_PORT} bridge=${HOST_BRIDGE_PORT} relay=${RELAY_PORT}"
fi
record PASS preflightIsolation "isolated ports emulator=${PORT},$((PORT + 1)) adb=${ADB_PORT} bridge=${HOST_BRIDGE_PORT} relay=${RELAY_PORT} avoid 5037/5582/5590/15042"

busy_ports=""
probe_errors=""
PREFLIGHT_PORT_LIST="$PORT $((PORT + 1)) $ADB_PORT $HOST_BRIDGE_PORT"
for p in $PREFLIGHT_PORT_LIST; do
  state="$(port_check "$p")"
  case "$state" in
    busy) busy_ports="$busy_ports $p" ;;
    error) probe_errors="$probe_errors $p" ;;
  esac
done
if [ -n "$probe_errors" ]; then
  fatal preflightPorts "port probe failed (ss unavailable or failed) for:${probe_errors}"
fi
if [ -n "$busy_ports" ]; then
  fatal preflightPorts "host ports already listening:${busy_ports} (isolated run requires free ports)"
fi
record PASS preflightPorts "ports ${PORT},$((PORT + 1)),${ADB_PORT},${HOST_BRIDGE_PORT} free"

STATUS_PRE="$(rom_timeout 20 status 2>&1 || true)"
if printf '%s\n' "$STATUS_PRE" | grep -qE '^state[[:space:]]+(running|booting)'; then
  fatal preflightInstance "instance $INSTANCE already running in $STATE_DIR"
fi
record PASS preflightInstance "instance $INSTANCE stopped in isolated state $STATE_DIR"

# ---------------------------------------------------------------- boot + install + launch
STARTED=1
T0=$SECONDS
RUN_OUT="$(rom_timeout 420 run 2>&1)"
RUN_RC=$?
printf '%s\n' "$RUN_OUT" > "$WORK_DIR/run.log"
printf '%s\n' "$RUN_OUT"
if [ "$RUN_RC" -ne 0 ]; then
  fatal bootRun "andypip-rom run exit ${RUN_RC} after $((SECONDS - T0))s"
fi
record PASS bootRun "andypip-rom run exit 0 in $((SECONDS - T0))s"

BOOT=""
for attempt in $(seq 1 10); do
  BOOT="$(rom_timeout 20 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n ' || true)"
  [ "$BOOT" = "1" ] && break
  sleep 1
done
if [ "$BOOT" != "1" ]; then
  fatal bootCompleted "sys.boot_completed='${BOOT}' (expected 1)"
fi
record PASS bootCompleted "sys.boot_completed=1"

rom_timeout 20 shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
rom_timeout 20 shell wm dismiss-keyguard >/dev/null 2>&1 || true
sleep 1
AWAKE=0
for attempt in 1 2; do
  POWER_OUT="$(rom_timeout 20 shell dumpsys power 2>/dev/null | tr -d '\r' || true)"
  if printf '%s\n' "$POWER_OUT" | grep -qE 'mWakefulness=Awake|mAwake=true'; then
    AWAKE=1
    break
  fi
  rom_timeout 20 shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
  sleep 1
done
if [ "$AWAKE" -eq 1 ]; then
  record PASS wakeScreen "KEYCODE_WAKEUP sent; dumpsys power reports Awake"
else
  record FAIL wakeScreen "screen not awake after KEYCODE_WAKEUP"
fi

# Clear logcat so crash checks only see this run.
if rom_timeout 20 adb logcat -b all -c >/dev/null 2>"$WORK_DIR/logcat-clear.err"; then
  record PASS logcatClear "cleared logcat buffers (all)"
else
  record FAIL logcatClear "adb logcat -b all -c failed: $(tail -n 1 "$WORK_DIR/logcat-clear.err" 2>/dev/null)"
fi

META_APK_REQ="debug"
if [ "$REQUIRE_RELEASE" = "1" ] || [ "$APK_KIND" = "release" ]; then META_APK_REQ="release"; fi
# Remove any prior install BEFORE installing: reused isolated state dirs may hold a
# differently-signed build, and install -r would fail or leave the old package behind.
PRE_PKG="$(rom_timeout 20 shell dumpsys package "$PACKAGE" 2>/dev/null | tr -d '\r' || true)"
if printf '%s' "$PRE_PKG" | grep -q "Package \[$PACKAGE\]"; then
  UNINSTALL_OUT="$(rom_timeout 40 shell pm uninstall "$PACKAGE" 2>&1 || true)"
  if printf '%s' "$UNINSTALL_OUT" | grep -q 'Success'; then
    record PASS apkUninstallPrior "removed prior $PACKAGE before install"
  else
    fatal apkUninstallPrior "failed to remove prior $PACKAGE: $(printf '%s' "$UNINSTALL_OUT" | tr '\n' ' ' | cut -c1-160)"
  fi
else
  record PASS apkUninstallPrior "no prior $PACKAGE installed"
fi
INSTALL_OUT="$(rom_timeout 120 install "$APK_PATH" 2>&1)"
INSTALL_RC=$?
printf '%s\n' "$INSTALL_OUT"
if [ "$INSTALL_RC" -ne 0 ] || ! printf '%s\n' "$INSTALL_OUT" | grep -q 'Success'; then
  fatal apkInstall "andypip-rom install exit ${INSTALL_RC}: $(printf '%s' "$INSTALL_OUT" | tail -n 2 | tr '\n' ' ')"
fi
POST_PKG="$(rom_timeout 20 shell dumpsys package "$PACKAGE" 2>/dev/null | tr -d '\r' || true)"
if ! printf '%s' "$POST_PKG" | grep -q "Package \[$PACKAGE\]"; then
  fatal apkInstall "install reported Success but Package [$PACKAGE] is not present in dumpsys"
fi
record PASS apkInstall "installed $APK_PATH and verified package present"

START_OUT="$(rom_timeout 60 shell am start -W -n "$ACTIVITY" 2>&1)"
START_RC=$?
printf '%s\n' "$START_OUT"
if [ "$START_RC" -ne 0 ] || printf '%s\n' "$START_OUT" | grep -qE 'Error:|Exception'; then
  record FAIL activityStart "am start exit ${START_RC}: $(printf '%s' "$START_OUT" | tail -n 3 | tr '\n' ' ')"
else
  record PASS activityStart "am start -W -n $ACTIVITY exit 0"
fi

RESUMED=0
DUMPSYS_OUT=""
for attempt in $(seq 1 30); do
  DUMPSYS_OUT="$(rom_timeout 20 shell dumpsys activity activities 2>/dev/null | tr -d '\r' || true)"
  if printf '%s\n' "$DUMPSYS_OUT" | grep -E '(mResumedActivity|topResumedActivity|ResumedActivity)' | grep -qE 'dev\.rosebutton\.apk/(\.MainActivity|dev\.rosebutton\.apk\.MainActivity)'; then
    RESUMED=1
    break
  fi
  sleep 1
done
if [ "$RESUMED" -eq 1 ]; then
  record PASS activityResumed "$ACTIVITY is resumed"
else
  record FAIL activityResumed "$ACTIVITY not resumed within 30s"
  printf '%s\n' "$DUMPSYS_OUT" | tail -n 20
fi

# Installed package metadata (version/debuggable) from dumpsys; require release 0.2.1
# when the APK is a release build or REQUIRE_RELEASE=1.
DUMPSYS_PKG="$(rom_timeout 20 shell dumpsys package "$PACKAGE" 2>/dev/null | tr -d '\r' || true)"
printf '%s' "$DUMPSYS_PKG" > "$WORK_DIR/dumpsys-package.txt"
check_validator apkMetadata pkgmeta "$WORK_DIR/dumpsys-package.txt" "$META_APK_REQ"

# ---------------------------------------------------------------- HTTP bridge over private adb forward
FORWARD_OUT="$(rom_timeout 20 adb forward "tcp:${HOST_BRIDGE_PORT}" "tcp:5190" 2>&1)"
FORWARD_RC=$?
if [ "$FORWARD_RC" -eq 0 ]; then
  FORWARD_ADDED=1
  record PASS adbForward "adb forward tcp:${HOST_BRIDGE_PORT} tcp:5190 (guest APK bridge port 5190)"
else
  record FAIL adbForward "adb forward exit ${FORWARD_RC}: $(printf '%s' "$FORWARD_OUT" | tr '\n' ' ')"
fi

HEALTH_OK=0
LAST_CODE=000
if [ "$FORWARD_ADDED" -eq 1 ]; then
  for attempt in $(seq 1 30); do
    http_get /health "$WORK_DIR/health.json"
    LAST_CODE="$HTTP_CODE"
    if [ "$HTTP_CODE" = "200" ]; then HEALTH_OK=1; break; fi
    sleep 1
  done
fi
    if [ "$HEALTH_OK" -eq 1 ]; then
      check_validator httpHealth health "$WORK_DIR/health.json"
      # Multi-endpoint surface detection: base APK only has the 6 legacy routes (404 for all
      # round-2 routes); any non-404 among the five probes marks round-2 (mixed/partial then
      # fails in the round-2 validator block below instead of being silently skipped).
      ROUND2_PROBES="spatial settings services openDesign/catalog self-improve"
      ROUND2_SIGNALS=""
      for _probe in $ROUND2_PROBES; do
        _pname="$(printf '%s' "$_probe" | tr '/' '_')"
        if [ "$_probe" = "services" ]; then
          http_get_long "/${_probe}" "$WORK_DIR/probe-${_pname}.json"
        else
          http_get "/${_probe}" "$WORK_DIR/probe-${_pname}.json"
        fi
        case "$HTTP_CODE" in
          404|501) ;;
          *) ROUND2_SIGNALS="$ROUND2_SIGNALS ${_probe}=${HTTP_CODE}" ;;
        esac
      done
      if [ -z "$ROUND2_SIGNALS" ]; then
        ROUND2_MODE="base"
      else
        ROUND2_MODE="round2"
      fi
      META_KV+=("round2_mode=$ROUND2_MODE")
      echo "detected APK surface: $ROUND2_MODE (probe signals:${ROUND2_SIGNALS:- none-404-all})"
    else
      record FAIL httpHealth "GET /health not HTTP 200 after 30s (last HTTP ${LAST_CODE}; $(cat "$WORK_DIR/curl.err" 2>/dev/null | tail -n 1))"
      META_KV+=("round2_mode=$ROUND2_MODE")
    fi

if [ "$HEALTH_OK" -eq 1 ]; then
  http_get /components "$WORK_DIR/components.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpComponents components "$WORK_DIR/components.json"
  else
    record FAIL httpComponents "GET /components HTTP ${HTTP_CODE}"
  fi
  http_get /state "$WORK_DIR/state-initial.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpStateInitial state "$WORK_DIR/state-initial.json" basic
  else
    record FAIL httpStateInitial "GET /state HTTP ${HTTP_CODE}"
  fi
  http_get /profile "$WORK_DIR/profile.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpProfile profile "$WORK_DIR/profile.json"
  else
    record FAIL httpProfile "GET /profile HTTP ${HTTP_CODE}"
  fi
else
  record SKIP httpComponents "bridge HTTP unreachable (/health failed)"
  record SKIP httpStateInitial "bridge HTTP unreachable (/health failed)"
  record SKIP httpProfile "bridge HTTP unreachable (/health failed)"
fi

FIXTURE="$REPO_ROOT/fixtures/rest.hex"
FRAME_OK=0
if [ ! -s "$FIXTURE" ]; then
  record FAIL postFrame "fixture missing: $FIXTURE"
elif [ "$HEALTH_OK" -ne 1 ]; then
  record SKIP postFrame "bridge HTTP unreachable (/health failed)"
else
  FRAME_HEX="$(sed -n '1p' "$FIXTURE" | tr -d '\r\n ')"
  if ! printf '%s' "$FRAME_HEX" | grep -Eq '^01[0-9a-fA-F]{126}$'; then
    record FAIL postFrame "fixtures/rest.hex line 1 is not a 64-byte USB 0x01 report"
  else
    printf '%s' "$FRAME_HEX" > "$WORK_DIR/frame-body.txt"
    http_post /frame "$WORK_DIR/frame-body.txt" "$WORK_DIR/frame.json" text/plain
    if [ "$HTTP_CODE" = "200" ]; then
      FRAME_OUT="$(validator frame "$WORK_DIR/frame.json")"
      FRAME_RC=$?
      if [ "$FRAME_RC" -eq 0 ]; then
        record PASS postFrame "$FRAME_OUT"
        FRAME_OK=1
      else
        record FAIL postFrame "${FRAME_OUT:-frame validator failed}"
      fi
    else
      record FAIL postFrame "POST /frame HTTP ${HTTP_CODE}: $(head -c 300 "$WORK_DIR/frame.json" 2>/dev/null)"
    fi
  fi
fi

if [ "$HEALTH_OK" -eq 1 ] && [ "$FRAME_OK" -eq 1 ]; then
  mapfile -t REST_LINES < <(sed -n '2,50p' "$FIXTURE" | tr -d '\r' | sed '/^[[:space:]]*$/d')
  WIN_FAIL=0
  WIN_COUNT=0
  for line in "${REST_LINES[@]}"; do
    printf '%s' "$line" > "$WORK_DIR/frame-body.txt"
    http_post /frame "$WORK_DIR/frame-body.txt" "$WORK_DIR/frame-last.json" text/plain
    WIN_COUNT=$((WIN_COUNT + 1))
    if [ "$HTTP_CODE" != "200" ] || ! grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$WORK_DIR/frame-last.json" 2>/dev/null; then
      WIN_FAIL=$((WIN_FAIL + 1))
    fi
  done
  if [ "$WIN_FAIL" -eq 0 ] && [ "$WIN_COUNT" -ge 49 ]; then
    record PASS postFixtureWindow "POST /frame accepted $WIN_COUNT additional rest.hex reports"
  else
    record FAIL postFixtureWindow "$WIN_FAIL/$WIN_COUNT additional frames failed (last HTTP ${HTTP_CODE})"
  fi
else
  if [ ! -s "$FIXTURE" ]; then
    record SKIP postFixtureWindow "fixtures/rest.hex missing"
  else
    record SKIP postFixtureWindow "first /frame post failed or bridge unreachable"
  fi
fi

if [ "$HEALTH_OK" -eq 1 ]; then
  printf '%s' 'rumble 200 120 100' > "$WORK_DIR/command-body.txt"
  http_post /command "$WORK_DIR/command-body.txt" "$WORK_DIR/command.json" text/plain
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator postCommand command "$WORK_DIR/command.json"
  else
    record FAIL postCommand "POST /command HTTP ${HTTP_CODE}: $(head -c 300 "$WORK_DIR/command.json" 2>/dev/null)"
  fi

  # Validate /state immediately after /command, before /calibration and /press side effects.
  http_get /state "$WORK_DIR/state-after.json"
  if [ "$HTTP_CODE" = "200" ]; then
    if [ -s "$WORK_DIR/command.json" ]; then
      check_validator statePhysicsForce state "$WORK_DIR/state-after.json" after "$WORK_DIR/command.json"
    else
      check_validator statePhysicsForce state "$WORK_DIR/state-after.json" after
    fi
  else
    record FAIL statePhysicsForce "GET /state HTTP ${HTTP_CODE}"
  fi

  CAL_FIXTURE="$REPO_ROOT/fixtures/calibration.hex"
  if [ -s "$CAL_FIXTURE" ]; then
    CAL_HEX="$(sed -n '1p' "$CAL_FIXTURE" | tr -d '\r\n ')"
    printf '%s' "$CAL_HEX" > "$WORK_DIR/calibration-body.txt"
    http_post /calibration "$WORK_DIR/calibration-body.txt" "$WORK_DIR/calibration.json" text/plain
    if [ "$HTTP_CODE" = "200" ]; then
      check_validator postCalibration calibration "$WORK_DIR/calibration.json"
    else
      record FAIL postCalibration "POST /calibration HTTP ${HTTP_CODE}"
    fi
  else
    record SKIP postCalibration "fixtures/calibration.hex missing"
  fi

  # cross has a _long mapping: press arms the long-press timer, release fires the short action.
  printf '%s' '{"control":"cross","event":"press","duration_ms":0}' > "$WORK_DIR/press-body.json"
  http_post /press "$WORK_DIR/press-body.json" "$WORK_DIR/press.json" application/json
  PRESS_OK=0
  if [ "$HTTP_CODE" = "200" ]; then
    PRESS_OUT="$(validator press "$WORK_DIR/press.json" press)"
    PRESS_RC=$?
    if [ "$PRESS_RC" -eq 0 ]; then
      record PASS pressDown "$PRESS_OUT"
      PRESS_OK=1
    else
      record FAIL pressDown "${PRESS_OUT:-press validator failed}"
    fi
  else
    record FAIL pressDown "POST /press (press) HTTP ${HTTP_CODE}: $(head -c 300 "$WORK_DIR/press.json" 2>/dev/null)"
  fi
  if [ "$PRESS_OK" -eq 1 ]; then
    printf '%s' '{"control":"cross","event":"release","duration_ms":50}' > "$WORK_DIR/release-body.json"
    http_post /press "$WORK_DIR/release-body.json" "$WORK_DIR/release.json" application/json
    if [ "$HTTP_CODE" = "200" ]; then
      check_validator postPress press "$WORK_DIR/release.json" release
    else
      record FAIL postPress "POST /press (release) HTTP ${HTTP_CODE}: $(head -c 300 "$WORK_DIR/release.json" 2>/dev/null)"
    fi
  else
    record SKIP postPress "press request failed; release not sent"
  fi
else
  record SKIP postCommand "bridge HTTP unreachable (/health failed)"
  record SKIP statePhysicsForce "bridge HTTP unreachable (/health failed)"
  record SKIP postCalibration "bridge HTTP unreachable (/health failed)"
  record SKIP pressDown "bridge HTTP unreachable (/health failed)"
  record SKIP postPress "bridge HTTP unreachable (/health failed)"
fi

# ---------------------------------------------------------------- round-2 HTTP surfaces (base-safe SKIPs)
if [ "$HEALTH_OK" -ne 1 ]; then
  record SKIP httpSpatial "bridge HTTP unreachable (/health failed)"
  record SKIP stateSpatialMatch "bridge HTTP unreachable (/health failed)"
  record SKIP httpSettings "bridge HTTP unreachable (/health failed)"
  record SKIP httpServices "bridge HTTP unreachable (/health failed)"
  record SKIP httpOpenDesignCatalog "bridge HTTP unreachable (/health failed)"
  record SKIP httpSelfImprove "bridge HTTP unreachable (/health failed)"
  record SKIP imageRouteGuard "bridge HTTP unreachable (/health failed)"
elif [ "$ROUND2_MODE" != "round2" ]; then
  record SKIP httpSpatial "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP stateSpatialMatch "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP httpSettings "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP httpServices "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP httpOpenDesignCatalog "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP httpSelfImprove "base APK: round-2 endpoints absent (all probes 404)"
  record SKIP imageRouteGuard "base APK: round-2 endpoints absent (all probes 404)"
else
  http_get /spatial "$WORK_DIR/spatial.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpSpatial spatial "$WORK_DIR/spatial.json"
  else
    record FAIL httpSpatial "GET /spatial HTTP ${HTTP_CODE}: $(head -c 240 "$WORK_DIR/spatial.json" 2>/dev/null)"
  fi
  http_get /state "$WORK_DIR/state-spatial.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator stateSpatialMatch statespatial "$WORK_DIR/state-spatial.json" "$WORK_DIR/spatial.json"
  else
    record FAIL stateSpatialMatch "GET /state HTTP ${HTTP_CODE} (needed to verify state.spatial)"
  fi
  http_get /settings "$WORK_DIR/settings.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpSettings settings "$WORK_DIR/settings.json"
  else
    record FAIL httpSettings "GET /settings HTTP ${HTTP_CODE}: $(head -c 240 "$WORK_DIR/settings.json" 2>/dev/null)"
  fi
  http_get_long /services "$WORK_DIR/services.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpServices services "$WORK_DIR/services.json"
  else
    record FAIL httpServices "GET /services HTTP ${HTTP_CODE}: $(head -c 240 "$WORK_DIR/services.json" 2>/dev/null)"
  fi
  http_get /openDesign/catalog "$WORK_DIR/catalog.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpOpenDesignCatalog catalog "$WORK_DIR/catalog.json"
  else
    record FAIL httpOpenDesignCatalog "GET /openDesign/catalog HTTP ${HTTP_CODE}: $(head -c 240 "$WORK_DIR/catalog.json" 2>/dev/null)"
  fi
  http_get /self-improve "$WORK_DIR/self-improve.json"
  if [ "$HTTP_CODE" = "200" ]; then
    check_validator httpSelfImprove improve "$WORK_DIR/self-improve.json"
  else
    record FAIL httpSelfImprove "GET /self-improve HTTP ${HTTP_CODE}: $(head -c 240 "$WORK_DIR/self-improve.json" 2>/dev/null)"
  fi
  http_get "/opendesign/generated/test-id" "$WORK_DIR/route-guard.json"
  check_validator imageRouteGuard routeguard "$HTTP_CODE" "$WORK_DIR/route-guard.json"
  http_get "/opendesign/generated/..%2f..%2fetc%2fpasswd" "$WORK_DIR/route-guard-traversal.json"
  check_validator imageRouteTraversal routeguard "$HTTP_CODE" "$WORK_DIR/route-guard-traversal.json"
fi

# ---------------------------------------------------------------- visual + UI + logcat
sleep 2
SCREEN_RC=0
timeout 30 env \
  ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
  "$ROM_BIN" adb exec-out screencap -p > "$SHOT_FILE" 2> "$WORK_DIR/screencap.err" || SCREEN_RC=$?
if [ "$SCREEN_RC" -eq 0 ] && [ -s "$SHOT_FILE" ]; then
  if PNG_OUT="$(validator png "$SHOT_FILE")"; then
    SHOT_BYTES="$(stat -c %s "$SHOT_FILE" 2>/dev/null || echo 0)"
    record PASS screenshot "${SHOT_BYTES} bytes ${PNG_OUT}"
  else
    record FAIL screenshot "${PNG_OUT:-invalid PNG}"
  fi
else
  record FAIL screenshot "screencap exit ${SCREEN_RC}: $(tail -n 1 "$WORK_DIR/screencap.err" 2>/dev/null)"
fi

UI_OK=0
UI_DETAIL=""
for ((attempt = 1; attempt <= 5; attempt++)); do
  timeout 30 env \
    ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
    "$ROM_BIN" shell 'rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; test -s /data/local/tmp/ui.xml && cat /data/local/tmp/ui.xml' 2>"$WORK_DIR/ui.err" \
    | tr -d '\r' > "$UI_FILE" || true
  if UI_DETAIL="$(validator ui "$UI_FILE" "$ROUND2_MODE")"; then
    record PASS uiDump "$UI_DETAIL"
    UI_OK=1
    break
  fi
  sleep 1
done
if [ "$UI_OK" -eq 0 ]; then
  record FAIL uiDump "${UI_DETAIL:-uiautomator dump failed} (stderr: $(tail -n 1 "$WORK_DIR/ui.err" 2>/dev/null))"
fi

# Round-2 tabs + studio page interaction (tap each tab, screenshot, studio screenshot/UI dump).
ROSE_TAB_SHA=""
BRIDGE_TAB_SHA=""
STUDIO_TAB_SHA=""
if [ "$ROUND2_MODE" != "round2" ]; then
  record SKIP uiTabs "base APK: 3-tab layout (round-2 studio tab absent)"
  record SKIP studioPage "base APK: studio tab absent"
  record SKIP studioScroll "base APK: studio tab absent"
elif [ "$UI_OK" -ne 1 ]; then
  record FAIL uiTabs "ui dump unavailable; cannot locate tabs"
  record FAIL studioPage "ui dump unavailable; cannot tap studio tab"
  record FAIL studioScroll "ui dump unavailable; cannot swipe studio page"
else
  TAB_FAIL=0
  for tab in rosebutton xxt bridge studio; do
    center="$(validator tabcenter "$UI_FILE" "$tab")"
    if ! printf '%s' "$center" | grep -Eq '^[0-9]+ [0-9]+$'; then
      record FAIL "uiTab_${tab}" "tab=${tab} center lookup failed: $(printf '%s' "$center" | head -c 160)"
      TAB_FAIL=1
      [ "$tab" = "studio" ] && record FAIL studioPage "studio tab bounds not found in UI dump"
      continue
    fi
    cx="${center%% *}"
    cy="${center##* }"
    rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
    sleep 1
    tabshot="$EVIDENCE_DIR/emulator-tab-${tab}${SUFFIX}.png"
    timeout 30 env \
      ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
      "$ROM_BIN" adb exec-out screencap -p > "$tabshot" 2>>"$WORK_DIR/tabshot.err" || true
    if [ -s "$tabshot" ] && PNG_TAB="$(validator png "$tabshot")"; then
      tab_sha="$(sha256sum "$tabshot" 2>/dev/null | awk '{print $1}')"
      record PASS "uiTab_${tab}" "tapped ($cx,$cy) PNG ${PNG_TAB} sha256=${tab_sha}"
      case "$tab" in
        rosebutton) ROSE_TAB_SHA="$tab_sha" ;;
        bridge) BRIDGE_TAB_SHA="$tab_sha" ;;
        studio) STUDIO_TAB_SHA="$tab_sha" ;;
      esac
    else
      record FAIL "uiTab_${tab}" "tap ($cx,$cy) screenshot invalid"
      TAB_FAIL=1
      [ "$tab" = "studio" ] && record FAIL studioPage "studio screenshot invalid"
      continue
    fi
    if [ "$tab" = "studio" ]; then
      cp -f "$tabshot" "$STUDIO_SHOT_FILE" 2>/dev/null || true
      sleep 1
      # Page interaction first: swipe inside the studio WebView and require the screenshot to
      # change (proves the scrollable studio page responds, not just a static/blank frame).
      WM_SIZE="$(rom_timeout 20 shell wm size 2>/dev/null | tr -d '\r' | awk -F': ' '/Physical size/ {print $2; exit}' || true)"
      SW=540; SH=960
      case "$WM_SIZE" in
        [0-9]*x[0-9]*) SW="${WM_SIZE%x*}"; SH="${WM_SIZE#*x}" ;;
      esac
      SX=$((SW / 2)); SY1=$((SH * 8 / 10)); SY2=$((SH * 35 / 100))
      rom_timeout 20 shell input swipe "$SX" "$SY1" "$SX" "$SY2" 400 >/dev/null 2>&1 || true
      sleep 1
      timeout 30 env \
        ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
        "$ROM_BIN" adb exec-out screencap -p > "$STUDIO_SCROLL_FILE" 2>>"$WORK_DIR/tabshot.err" || true
      if [ -s "$STUDIO_SCROLL_FILE" ] && PNG_SCROLL="$(validator png "$STUDIO_SCROLL_FILE")"; then
        scroll_sha="$(sha256sum "$STUDIO_SCROLL_FILE" 2>/dev/null | awk '{print $1}')"
        if [ "$scroll_sha" != "$STUDIO_TAB_SHA" ]; then
          record PASS studioScroll "swipe (${SX},${SY1}->${SY2}) changed studio screenshot sha256=${scroll_sha}; ${PNG_SCROLL}"
        else
          record FAIL studioScroll "studio screenshot unchanged after scroll swipe (sha256=${scroll_sha}); page did not scroll"
        fi
      else
        record FAIL studioScroll "studio scroll screenshot invalid"
      fi
      # uiautomator can return a stale tab-only tree or crash once on Android 16 WebView
      # accessibility events; retry until the dump contains real studio page markers.
      STUDIO_UI_OUT=""
      for uattempt in 1 2 3 4; do
        timeout 25 env \
          ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
          "$ROM_BIN" shell 'rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; test -s /data/local/tmp/ui.xml && cat /data/local/tmp/ui.xml' 2>"$WORK_DIR/studio-ui.err" \
          | tr -d '\r' > "$STUDIO_UI_FILE" || true
        if STUDIO_UI_OUT="$(validator ui "$STUDIO_UI_FILE" studio)"; then
          break
        fi
        STUDIO_UI_OUT="attempt ${uattempt}: ${STUDIO_UI_OUT:-studio ui dump failed}"
        sleep 1
      done
      if printf '%s' "$STUDIO_UI_OUT" | grep -q '^ok '; then
        if [ "$STUDIO_TAB_SHA" = "$BRIDGE_TAB_SHA" ] || [ "$STUDIO_TAB_SHA" = "$ROSE_TAB_SHA" ]; then
          record FAIL studioPage "studio screenshot identical to another tab (sha256=${STUDIO_TAB_SHA}); page did not render distinctly"
        else
          record PASS studioPage "studio tab tapped + screenshot ${STUDIO_SHOT_FILE} sha256=${STUDIO_TAB_SHA}; ${STUDIO_UI_OUT}"
        fi
      else
        record FAIL studioPage "${STUDIO_UI_OUT} (stderr: $(tail -n 1 "$WORK_DIR/studio-ui.err" 2>/dev/null))"
      fi
    fi
  done
  if [ "$TAB_FAIL" -eq 0 ]; then
    record PASS uiTabs "4 tabs tappable with screenshots: rosebutton,xxt,bridge,studio"
  fi
fi

PID="$(rom_timeout 20 shell pidof "$PACKAGE" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)"
if printf '%s' "$PID" | grep -Eq '^[0-9]+$'; then
  record PASS appProcess "pidof $PACKAGE = $PID"
else
  record FAIL appProcess "pidof $PACKAGE returned '${PID}'"
fi

CRASH_READ_OK=0
APP_READ_OK=0
APP_SRC="none"
if rom_timeout 30 adb logcat -b crash -d > "$WORK_DIR/crash.log" 2>"$WORK_DIR/crash.err"; then
  CRASH_READ_OK=1
fi
if printf '%s' "$PID" | grep -Eq '^[0-9]+$'; then
  if rom_timeout 30 adb logcat -d --pid="$PID" > "$WORK_DIR/app.logcat" 2>"$WORK_DIR/app.err"; then
    APP_READ_OK=1
    APP_SRC="pid=${PID}"
  fi
fi
if [ "$APP_READ_OK" -eq 0 ]; then
  if rom_timeout 30 adb logcat -d > "$WORK_DIR/app.logcat" 2>"$WORK_DIR/app.err"; then
    APP_READ_OK=1
    APP_SRC="full"
  fi
fi
{
  echo "=== logcat -b crash -d ==="
  cat "$WORK_DIR/crash.log" 2>/dev/null || true
  echo
  echo "=== logcat -d (${APP_SRC}) ==="
  cat "$WORK_DIR/app.logcat" 2>/dev/null || true
} > "$LOGCAT_FILE"
if [ "$CRASH_READ_OK" -ne 1 ] || [ "$APP_READ_OK" -ne 1 ]; then
  record FAIL logcatRead "crash_ok=${CRASH_READ_OK} app_ok=${APP_READ_OK}: $(tail -n 1 "$WORK_DIR/crash.err" "$WORK_DIR/app.err" 2>/dev/null | tr '\n' ' ')"
  record FAIL logcatCrashes "logcat unreadable; crash status unknown"
else
  if [ "$APP_SRC" = "full" ]; then
    CRASH_HITS="$(grep -nE 'Process: dev\.rosebutton\.apk|ANR in dev\.rosebutton\.apk|dev\.rosebutton\.apk.*FATAL' "$WORK_DIR/app.logcat" 2>/dev/null | head -n 5 || true)"
  else
    CRASH_HITS="$(grep -nE 'FATAL EXCEPTION|AndroidRuntime: (FATAL|Process: dev\.rosebutton\.apk)|ANR in dev\.rosebutton\.apk' "$WORK_DIR/app.logcat" 2>/dev/null | head -n 5 || true)"
  fi
  CRASH_BUF_PKG="$(grep -n 'dev\.rosebutton\.apk' "$WORK_DIR/crash.log" 2>/dev/null | head -n 3 || true)"
  if [ -z "$CRASH_HITS" ] && [ -z "$CRASH_BUF_PKG" ]; then
    record PASS logcatCrashes "no FATAL EXCEPTION/ANR/crash entries for $PACKAGE (crash buffer + ${APP_SRC} logcat)"
  else
    record FAIL logcatCrashes "$(printf '%s %s' "$CRASH_HITS" "$CRASH_BUF_PKG" | tr '\n' ' ' | cut -c1-400)"
  fi
fi

# ---------------------------------------------------------------- secret scan (round-2 responses/logcat/UI)
if [ "$ROUND2_MODE" = "round2" ]; then
  SECRET_FILES=()
  while IFS= read -r f; do [ -n "$f" ] && SECRET_FILES+=("$f"); done < <(find "$WORK_DIR" -maxdepth 1 -type f \( -name '*.json' -o -name '*.logcat' -o -name '*.xml' -o -name '*.txt' \) 2>/dev/null | sort)
  for f in "$LOGCAT_FILE" "$UI_FILE" "$STUDIO_UI_FILE"; do
    [ -f "$f" ] && SECRET_FILES+=("$f")
  done
  if [ "${#SECRET_FILES[@]}" -gt 0 ] && SECRET_OUT="$(validator secretScan "${SECRET_FILES[@]}")"; then
    record PASS noSecretLeak "$SECRET_OUT"
  else
    record FAIL noSecretLeak "${SECRET_OUT:-secret scan failed}"
  fi
else
  record SKIP noSecretLeak "base APK: round-2 settings surface absent"
fi

# ---------------------------------------------------------------- optional live DualSense relay (read-only)
LIVE_SCRIPT="$SCRIPT_DIR/verify-live-dualsense.mjs"
if [ "$NO_LIVE" -eq 1 ]; then
  record SKIP liveDualsense "disabled (--no-live)"
elif [ "${RBAPK_LIVE_DUAL:-0}" != "1" ]; then
  record SKIP liveDualsense "disabled (set RBAPK_LIVE_DUAL=1 to enable read-only live capture relay)"
elif [ ! -f "$LIVE_SCRIPT" ]; then
  record SKIP liveDualsense "tools/verify/verify-live-dualsense.mjs not present"
elif [ "$HEALTH_OK" -ne 1 ] || [ "$FORWARD_ADDED" -ne 1 ]; then
  record FAIL liveDualsense "bridge HTTP unreachable; cannot relay live frames"
else
  # Re-assert the host forward if the private adb server restarted during the UI checks.
  if [ "$(port_check "$HOST_BRIDGE_PORT")" != "busy" ]; then
    for _live_fwd_try in 1 2 3 4 5; do
      rom_timeout 20 adb wait-for-device >/dev/null 2>&1 || true
      rom_timeout 20 adb forward "tcp:${HOST_BRIDGE_PORT}" "tcp:5190" >/dev/null 2>&1 || true
      [ "$(port_check "$HOST_BRIDGE_PORT")" = "busy" ] && break
      sleep 1
    done
  fi
  LIVE_OUT="$("$NODE_BIN" "$LIVE_SCRIPT" --root "$REPO_ROOT" --bridge-port "$HOST_BRIDGE_PORT" --evidence "$LIVE_EVIDENCE_FILE" 2>&1)"
  LIVE_RC=$?
  LIVE_DETAIL="$(printf '%s' "$LIVE_OUT" | tail -n 2 | tr '\n' ' ' | cut -c1-400)"
  if [ "$LIVE_RC" -eq 0 ]; then
    if [ -f "$LIVE_EVIDENCE_FILE" ] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"SKIP"' "$LIVE_EVIDENCE_FILE"; then
      record SKIP liveDualsense "$LIVE_DETAIL"
    else
      record PASS liveDualsense "$LIVE_DETAIL"
    fi
  else
    record FAIL liveDualsense "exit $LIVE_RC: $LIVE_DETAIL"
  fi
fi

# ---------------------------------------------------------------- stop + cleanup verification
do_stop_and_cleanup

if ! write_evidence_or_fallback; then
  FAIL_COUNT=$((FAIL_COUNT + 1))
fi
FINALIZED=1
if [ "$FAIL_COUNT" -eq 0 ]; then
  exit 0
else
  exit 1
fi
