#!/usr/bin/env bash
# Isolated emulator verification for rosebuttonapk on the andypip vanilla ROM.
# Never touches the shared adb server on 5037 or any other andypip instance:
# all commands run with a private ANDYPIP_STATE / ANDYPIP_INSTANCE / ANDYPIP_PORT /
# ANDYPIP_ADB_PORT. Evidence goes to /fast/scratch/rbx-r4/evidence/ and
# scratch files to /fast/scratch/rbx-r4/tmp/verify/.

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
ROM_BIN="${ANDYPIP_ROM_BIN:-/home/vgpnk/Projects/andypip/rom/bin/andypip-rom}"

EVIDENCE_DIR="${EVIDENCE_DIR:-/fast/scratch/rbx-r4/evidence}"
SCRATCH_DIR="${SCRATCH_DIR:-/fast/scratch/rbx-r4/tmp/verify}"
LOG_FILE=""
JSON_FILE=""
SHOT_FILE=""
UI_FILE=""
LOGCAT_FILE=""
STUDIO_SHOT_FILE=""
STUDIO_SCROLL_FILE=""
STUDIO_UI_FILE=""
LIVE_EVIDENCE_FILE=""
BRIDGE_UI_FILE=""
STUDIO_ACTIONS_UI_FILE=""
XXT_UI_FILE=""
DIRECTION_UI_FILE=""
DIRECTION_PLAN_UI_FILE=""
DIRECTION_SPATIAL_UI_FILE=""
DIRECTION_MATRIX_FILE=""
DIRECTION_VERIFY_FILE=""
FIXTURE_LOG_FILE=""
FIXTURE_LOG_EVIDENCE=""
LABEL=""

STATE_DIR="${ANDYPIP_STATE:-/fast/scratch/rbx-r4/tmp/verify-andypip-state}"
INSTANCE="${ANDYPIP_INSTANCE:-rosebuttonapk-verify}"
PORT="${ANDYPIP_PORT:-5730}"
ADB_PORT="${ANDYPIP_ADB_PORT:-15730}"
HOST_BRIDGE_PORT="${VERIFY_BRIDGE_PORT:-5190}"
RELAY_PORT="${VERIFY_RELAY_PORT:-5189}"
HOST_CDP_PORT="${VERIFY_CDP_PORT:-5291}"
FIXTURES_DIR="$SCRIPT_DIR/fixtures"
FIXTURE_SCRIPT="$SCRIPT_DIR/verify-emulator-fixtures.mjs"
CDP_SCRIPT="$SCRIPT_DIR/cdp-eval.mjs"
EMEDIA_SCRIPT="$SCRIPT_DIR/emulator-media-fixtures.mjs"
HOST_FIXTURE_PID=""
CDP_FORWARD_ADDED=0
REVERSE_ADDED=0
REVERSE_PORT=""
FIXTURE_PORTS=""
PACKAGE="dev.rosebutton.apk"
ACTIVITY="dev.rosebutton.apk/.MainActivity"
APK_PATH="${APK_PATH:-}"
FORCE_DEBUG_APK=0
NO_LIVE=0
SELF_TEST=0
REQUIRE_RELEASE="${REQUIRE_RELEASE:-0}"
RUN_DATA_IMAGE="${ANDYPIP_DATA_IMAGE:-}"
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
  --evidence-dir <dir>      evidence output dir (default /fast/scratch/rbx-r4/evidence)
  --label <name>            suffix for evidence filenames (emulator-verify-<name>.json, ...)
  --no-live                 skip live/replay DualSense checks
  --self-test               run only the offline helper/fixture self-test (no emulator/rom/adb)
  --debug                   prefer the debug APK default path over release
  --help, -h                show this help

Environment overrides: ANDYPIP_STATE, ANDYPIP_INSTANCE, ANDYPIP_PORT,
ANDYPIP_ADB_PORT, APK_PATH, EVIDENCE_DIR, VERIFY_BRIDGE_PORT, VERIFY_RELAY_PORT,
ANDYPIP_DATA_IMAGE=<path> (pass `-data <path>` to `andypip-rom run` for a pre-created
sparse userdata image on disk-constrained hosts),
REQUIRE_RELEASE=1 (require non-debuggable 0.3.1 release APK),
RBAPK_LIVE_DUAL=1 (read-only hidraw live capture relay via
tools/verify/verify-live-dualsense.mjs), RBAPK_LIVE_DUAL=replay or unset (default:
fixture replay fixtures/rest.hex into the APK bridge, recorded as spatialReplay),
RBAPK_LIVE_DUAL=0 (disable replay; liveDualsense and spatialReplay SKIP),
ANDYPIP_OUT=<dir> (reuse a prebuilt andypip rom-out directory; when unset, preflight
falls back to /fast/scratch/rbx-r3/probe/R21AndypipBootProbe/rom-out if the default
rom/out lacks emulator/image/adb).

Outputs (default under /fast/scratch/rbx-r4/evidence): $EVIDENCE_DIR/emulator-verify.{log,json},
  emulator-bridge.png, emulator-ui.xml, emulator-logcat.txt (+ round-2
  emulator-studio.png / emulator-ui-studio.xml / emulator-tab-*.png).
  Live/replay DualSense evidence is written to $LIVE_EVIDENCE_FILE.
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
    --self-test)
      SELF_TEST=1; shift ;;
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
if [ "$SELF_TEST" -eq 1 ]; then
  LOG_FILE="$SCRATCH_DIR/emulator-self-test.log"
else
  LOG_FILE="$EVIDENCE_DIR/emulator-verify${SUFFIX}.log"
fi
JSON_FILE="$EVIDENCE_DIR/emulator-verify${SUFFIX}.json"
SHOT_FILE="$EVIDENCE_DIR/emulator-bridge${SUFFIX}.png"
UI_FILE="$EVIDENCE_DIR/emulator-ui${SUFFIX}.xml"
LOGCAT_FILE="$EVIDENCE_DIR/emulator-logcat${SUFFIX}.txt"
STUDIO_SHOT_FILE="$EVIDENCE_DIR/emulator-studio${SUFFIX}.png"
STUDIO_SCROLL_FILE="$EVIDENCE_DIR/emulator-studio-scroll${SUFFIX}.png"
STUDIO_UI_FILE="$EVIDENCE_DIR/emulator-ui-studio${SUFFIX}.xml"
LIVE_EVIDENCE_FILE="$EVIDENCE_DIR/emulator-live-dualsense${SUFFIX}.json"
BRIDGE_UI_FILE="$EVIDENCE_DIR/emulator-ui-bridge${SUFFIX}.xml"
STUDIO_ACTIONS_UI_FILE="$EVIDENCE_DIR/emulator-ui-studio-actions${SUFFIX}.xml"
XXT_UI_FILE="$EVIDENCE_DIR/emulator-ui-xxt${SUFFIX}.xml"
DIRECTION_UI_FILE="$EVIDENCE_DIR/emulator-ui-direction${SUFFIX}.xml"
DIRECTION_PLAN_UI_FILE="$EVIDENCE_DIR/emulator-ui-direction-plan${SUFFIX}.xml"
DIRECTION_SPATIAL_UI_FILE="$EVIDENCE_DIR/emulator-ui-direction-spatial${SUFFIX}.xml"
DIRECTION_MATRIX_FILE="$EVIDENCE_DIR/emulator-direction-matrix${SUFFIX}.json"
DIRECTION_VERIFY_FILE="$EVIDENCE_DIR/emulator-direction-verify${SUFFIX}.json"
FIXTURE_LOG_EVIDENCE="$EVIDENCE_DIR/emulator-host-fixture${SUFFIX}.jsonl"

for _p in "$PORT" "$ADB_PORT" "$HOST_BRIDGE_PORT" "$RELAY_PORT" "$HOST_CDP_PORT"; do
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

if [ "$SELF_TEST" -eq 1 ]; then
  # Offline helper/fixture self-test: never touches emulator/rom/adb state or existing evidence.
  mkdir -p "$SCRATCH_DIR" 2>/dev/null || true
  : > "$LOG_FILE" 2>/dev/null || true
  exec > >(tee "$LOG_FILE") 2>&1
  echo "rosebuttonapk verify-emulator self-test (root: $REPO_ROOT)"
else
  mkdir -p "$EVIDENCE_DIR" "$SCRATCH_DIR" "$STATE_DIR" 2>/dev/null || true
  rm -f "$JSON_FILE" "$SHOT_FILE" "$UI_FILE" "$LOGCAT_FILE" "$STUDIO_SHOT_FILE" "$STUDIO_SCROLL_FILE" "$STUDIO_UI_FILE" "$LIVE_EVIDENCE_FILE" "$BRIDGE_UI_FILE" "$STUDIO_ACTIONS_UI_FILE" "$XXT_UI_FILE" "$DIRECTION_UI_FILE" "$DIRECTION_PLAN_UI_FILE" "$DIRECTION_SPATIAL_UI_FILE" "$DIRECTION_MATRIX_FILE" "$DIRECTION_VERIFY_FILE" "$FIXTURE_LOG_EVIDENCE" 2>/dev/null || true
  rm -f "$EVIDENCE_DIR"/emulator-tab-*"${SUFFIX}".png 2>/dev/null || true
  : > "$LOG_FILE" 2>/dev/null || true
  exec > >(tee "$LOG_FILE") 2>&1

  echo "rosebuttonapk emulator verification (root: $REPO_ROOT)"
  echo "rom: $ROM_BIN | instance: $INSTANCE | ports: $PORT/$((PORT + 1)), adb $ADB_PORT, bridge $HOST_BRIDGE_PORT relay $RELAY_PORT${LABEL:+ | label $LABEL}"
  echo "apk: $APK_PATH"
fi

write_minimal_failure_json() { # id detail
  if [ "$SELF_TEST" -eq 1 ]; then return 0; fi
  printf '{"schema":"rosebutton.verify.emulator.v2","ok":false,"counts":{"pass":0,"fail":1,"skip":0},"checks":[{"id":"%s","status":"FAIL","detail":"%s"}]}\n' "$1" "$2" > "$JSON_FILE" 2>/dev/null || true
}
if [ "$SELF_TEST" -ne 1 ]; then
  write_minimal_failure_json runStarted "verification did not complete"
fi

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
function decodeXml(value) {
  return String(value ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
function parseUiNodes(text) {
  const nodes = [];
  for (const m of text.matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const attr = (name) => {
      const mm = new RegExp(`${name}="([^"]*)"`).exec(tag);
      return mm ? decodeXml(mm[1]) : '';
    };
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag);
    if (!b) continue;
    nodes.push({
      text: attr('text'),
      desc: attr('content-desc'),
      id: attr('resource-id'),
      cls: attr('class'),
      hint: attr('hint'),
      enabled: attr('enabled'),
      checked: attr('checked'),
      password: attr('password'),
      x1: Number(b[1]), y1: Number(b[2]), x2: Number(b[3]), y2: Number(b[4]),
    });
  }
  return nodes;
}
function uiContainer(nodes) {
  const web = nodes.find((n) => n.cls.includes('WebView') && n.x2 > n.x1 && n.y2 > n.y1);
  if (web) {
    let top = web.y1;
    for (const n of nodes) {
      if (!(n.y2 > n.y1 && n.x2 > n.x1)) continue;
      const anchor = n.id === 'studio-refresh' || n.id === 'refresh-all';
      const brand = n.text.startsWith('rosebuttonxxt') && n.y2 <= web.y1 + 200;
      if ((anchor || brand) && n.y1 <= web.y1 + 260) top = Math.max(top, n.y2 + 10);
    }
    const cap = web.y1 + Math.round((web.y2 - web.y1) * 0.45);
    return { x1: web.x1, y1: Math.min(top, cap), x2: web.x2, y2: web.y2, webY1: web.y1, webY2: web.y2 };
  }
  const content = nodes.find((n) => n.id === 'android:id/content' && n.x2 > n.x1 && n.y2 > n.y1);
  if (content) return { x1: content.x1, y1: content.y1, x2: content.x2, y2: content.y2 };
  const first = nodes.find((n) => n.x2 > n.x1 && n.y2 > n.y1);
  if (first) return { x1: first.x1, y1: first.y1, x2: first.x2, y2: first.y2 };
  return { x1: 0, y1: 0, x2: 100000, y2: 100000 };
}
function uiMatches(n, selector) {
  const idx = selector.indexOf(':');
  if (idx <= 0) return false;
  const kind = selector.slice(0, idx);
  const value = selector.slice(idx + 1);
  if (kind === 'id') return n.id === value;
  if (kind === 'text') return n.text.includes(value) || n.desc.includes(value);
  if (kind === 'texteq') return n.text.trim() === value || n.desc.trim() === value;
  if (kind === 'desc') return n.desc.includes(value);
  return false;
}
function uiVisible(n, rect, mode) {
  if (n.x2 <= n.x1 || n.y2 <= n.y1) return false;
  const ix1 = Math.max(n.x1, rect.x1);
  const iy1 = Math.max(n.y1, rect.y1);
  const ix2 = Math.min(n.x2, rect.x2);
  const iy2 = Math.min(n.y2, rect.y2);
  const iw = ix2 - ix1;
  const ih = iy2 - iy1;
  if (mode === 'soft') return iw > 4 && ih > 0 && ih >= Math.min(16, n.y2 - n.y1);
  return n.x1 >= rect.x1 - 1 && n.x2 <= rect.x2 + 1 && n.y1 >= rect.y1 - 1 && n.y2 <= rect.y2 + 1 &&
    (n.y2 - n.y1) >= 8 && (n.x2 - n.x1) >= 8;
}
function uiFind(text, selector, mode) {
  const nodes = parseUiNodes(text);
  const rect = uiContainer(nodes);
  return nodes.find((n) => uiMatches(n, selector) && uiVisible(n, rect, mode)) ?? null;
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
      check(versionName === '0.3.1', `versionName=${versionName} (expected 0.3.1)`, f);
      check(versionCode === '6', `versionCode=${versionCode} (expected 6)`, f);
      check(!debuggable, 'release APK is debuggable (flag DEBUGGABLE present)', f);
      if (minSdk !== null) check(minSdk === '29', `minSdk=${minSdk} (expected 29)`, f);
      if (targetSdk !== null) check(targetSdk === '36', `targetSdk=${targetSdk} (expected 36)`, f);
    }
    finish(f, `ok versionName=${versionName} versionCode=${versionCode} debuggable=${debuggable} minSdk=${minSdk} targetSdk=${targetSdk} flags=${JSON.stringify(flags.slice(0, 120))}`);
  } else if (cmd === 'mediaParity') {
    const device = readJson(args[0]);
    const host = readJson(args[1]);
    const f = [];
    check(device && typeof device === 'object', 'device verdict not object', f);
    check(host && typeof host === 'object', 'host verdict not object', f);
    check(device?.portable === true && device?.host_authoritative === true, `device portable/host_authoritative=${device?.portable}/${device?.host_authoritative}`, f);
    check(host?.kind === 'media-verify', `host kind=${host?.kind}`, f);
    check(device?.platform === host?.platform, `platform mismatch device=${device?.platform} host=${host?.platform}`, f);
    const deviceChecks = Array.isArray(device?.checks) ? device.checks : [];
    const hostChecks = Array.isArray(host?.checks) ? host.checks : [];
    check(deviceChecks.length > 0, 'device checks empty', f);
    check(hostChecks.length > 0, 'host checks empty', f);
    const hostMap = new Map();
    for (const c of hostChecks) hostMap.set(c.name, c.skipped ? 'skipped' : (c.ok ? 'pass' : 'fail'));
    const devMap = new Map();
    for (const c of deviceChecks) devMap.set(c.name, c.status);
    const pairs = [
      ['video_stream', 'video_stream'], ['audio_stream', 'audio_stream'], ['container', 'container'],
      ['video_codec', 'video_codec'], ['pix_fmt', 'pix_fmt'], ['audio_codec', 'audio_codec'],
      ['channels', 'channels'], ['max_bytes', 'max_bytes'], ['max_duration', 'max_duration_seconds'],
    ];
    const overlap = [];
    const mismatches = [];
    for (const [h, d] of pairs) {
      if (!hostMap.has(h) || !devMap.has(d)) continue;
      // A portable check the Android framework cannot observe is skipped on device and
      // remains host-authoritative; compare only observable overlapping checks.
      if (devMap.get(d) === 'skipped') continue;
      overlap.push(`${h}:${hostMap.get(h)}`);
      if (hostMap.get(h) !== devMap.get(d)) mismatches.push(`${h} host=${hostMap.get(h)} device=${devMap.get(d)}`);
    }
    check(overlap.length >= 4, `only ${overlap.length} overlapping checks`, f);
    for (const m of mismatches) f.push(m);
    finish(f, `ok overlap=${overlap.length} ${overlap.join(' ')}`);
  } else if (cmd === 'directionMatrixDry') {
    const j = readJson(args[0]);
    const f = [];
    const expected = ['3d_generations', 'audio_generations', 'audio_music', 'audio_sound_effects', 'audio_speech', 'image', 'video', 'world_generations'];
    const expectedRoutes = {
      image: 'POST /api/v1/media/images/generations',
      video: 'POST /api/v1/media/videos/tasks',
      audio_speech: 'POST /api/v1/media/audio/speech',
      audio_music: 'POST /api/v1/media/audio/music',
      audio_sound_effects: 'POST /api/v1/media/audio/sound-effects',
      audio_generations: 'POST /api/v1/media/audio/generations',
      '3d_generations': 'POST /api/v1/media/3d/tasks',
      world_generations: 'POST /api/v1/media/worlds/tasks',
    };
    check(j?.ok === true, `matrix result ok=${j?.ok}`, f);
    const kinds = Array.isArray(j?.kinds) ? [...j.kinds].sort() : [];
    check(JSON.stringify(kinds) === JSON.stringify(expected), `kinds=${JSON.stringify(kinds)}`, f);
    const dry = Array.isArray(j?.dry) ? j.dry : [];
    check(dry.length === 8, `dry entries=${dry.length} (expected 8)`, f);
    for (const entry of dry) {
      check(entry && entry.ok === true && entry.dryRun === true, `${entry?.kind}: ok=${entry?.ok} dryRun=${entry?.dryRun} code=${entry?.code}`, f);
      if (entry && expectedRoutes[entry.kind]) {
        check(entry.route === expectedRoutes[entry.kind], `${entry.kind} route=${entry.route} (expected ${expectedRoutes[entry.kind]})`, f);
      }
    }
    if ('posts_before' in (j || {}) || 'posts_after' in (j || {})) {
      check(Number(j?.posts_before) === Number(j?.posts_after), `loopback POSTs changed ${j?.posts_before}->${j?.posts_after}`, f);
    }
    finish(f, `ok kinds=${kinds.length} dry=${dry.length} posts=${j?.posts_before ?? '?'}->${j?.posts_after ?? '?'} routes=${dry.map((d) => d.kind).join(',')}`);
  } else if (cmd === 'directionMatrixBudget') {
    const j = readJson(args[0]);
    const f = [];
    check(j?.ok === true, `matrix result ok=${j?.ok}`, f);
    check(j?.noBudget?.ok === false && j.noBudget.code === 'budget_required', `noBudget=${JSON.stringify(j?.noBudget)}`, f);
    check(j?.exceeded?.ok === false && j.exceeded.code === 'budget_exceeded', `exceeded=${JSON.stringify(j?.exceeded)}`, f);
    const before = Array.isArray(j?.beforeBudget?.ledger) ? j.beforeBudget.ledger.length : -1;
    const after = Array.isArray(j?.afterBudget?.ledger) ? j.afterBudget.ledger.length : -1;
    check(before >= 0 && before === after, `ledger length changed before=${before} after=${after}`, f);
    check(j?.afterBudget?.ok === true, `budget ok=${j?.afterBudget?.ok}`, f);
    finish(f, `ok budget_required+budget_exceeded refused pre-submit; ledger entries unchanged=${after}`);
  } else if (cmd === 'directionVerifyResult') {
    const j = readJson(args[0]);
    const clipOut = args[1];
    const audioOut = args[2];
    const f = [];
    const clipV = j?.clipV;
    const audioV = j?.audioV;
    const clipE = j?.clipE;
    const audioE = j?.audioE;
    check(clipV?.ok === true, `clipV ok=${clipV?.ok} code=${clipV?.code}`, f);
    check(clipV?.platform === 'youtube' && clipV?.role === 'clip', `clipV platform/role=${clipV?.platform}/${clipV?.role}`, f);
    check(clipV?.portable === true && clipV?.host_authoritative === true, 'clipV portable flags missing', f);
    check(Array.isArray(clipV?.checks) && clipV.checks.length > 0, 'clipV checks missing', f);
    check(audioV?.ok === true, `audioV ok=${audioV?.ok} code=${audioV?.code}`, f);
    check(audioV?.platform === 'spotify' && audioV?.role === 'audio', `audioV platform/role=${audioV?.platform}/${audioV?.role}`, f);
    check(audioV?.portable === true && audioV?.host_authoritative === true, 'audioV portable flags missing', f);
    check(Array.isArray(audioV?.checks) && audioV.checks.length > 0, 'audioV checks missing', f);
    check(clipE?.ok === true && typeof clipE?.uri === 'string' && clipE.uri.startsWith('content://media/'), `clipE=${JSON.stringify(clipE)}`, f);
    check(audioE?.ok === true && typeof audioE?.uri === 'string' && audioE.uri.startsWith('content://media/'), `audioE=${JSON.stringify(audioE)}`, f);
    check(typeof clipE?.sidecar_uri === 'string' && clipE.sidecar_uri.startsWith('content://media/'), `clipE.sidecar_uri=${clipE?.sidecar_uri}`, f);
    check(typeof audioE?.sidecar_uri === 'string' && audioE.sidecar_uri.startsWith('content://media/'), `audioE.sidecar_uri=${audioE?.sidecar_uri}`, f);
    if (f.length === 0) {
      try {
        writeFileSync(clipOut, `${JSON.stringify(clipV, null, 2)}\n`);
        writeFileSync(audioOut, `${JSON.stringify(audioV, null, 2)}\n`);
      } catch (error) {
        f.push(`cannot write verdict files: ${error.message}`);
      }
    }
    finish(f, `ok clipV ok=${clipV?.ok} checks=${clipV?.checks?.length} audioV ok=${audioV?.ok} checks=${audioV?.checks?.length} exports saved`);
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
  } else if (cmd === 'uiprobe') {
    const text = readFileSync(args[0], 'utf8');
    const selector = args[1] ?? '';
    const mode = args[2] ?? 'strict';
    const nodes = parseUiNodes(text);
    const rect = uiContainer(nodes);
    const matches = nodes.filter((n) => uiMatches(n, selector));
    if (!matches.length) fail(`no node for ${selector}`);
    const visible = matches.find((n) => uiVisible(n, rect, mode));
    if (visible) {
      const cx = Math.round((visible.x1 + visible.x2) / 2);
      const cy = Math.round((visible.y1 + visible.y2) / 2);
      pass(`visible ${cx} ${cy} ${visible.x1} ${visible.y1} ${visible.x2} ${visible.y2}`);
    }
    const positive = matches.filter((n) => n.x2 > n.x1 && n.y2 > n.y1);
    const pool = positive.length ? positive : matches;
    const n = pool.slice().sort((a, b) => ((b.x2 - b.x1) * (b.y2 - b.y1)) - ((a.x2 - a.x1) * (a.y2 - a.y1)))[0];
    const webTop = rect.webY1 ?? rect.y1;
    const webBottom = rect.webY2 ?? rect.y2;
    let state = 'near';
    if (n.y2 <= webTop + 4) state = 'above';
    else if (n.y1 >= webBottom - 4) state = 'below';
    else if (n.y1 < rect.y1 && n.y2 > webTop + 8) state = 'covered';
    else if (n.y1 < rect.y1) state = 'above';
    else if (n.y2 > rect.y2) state = 'below';
    pass(`${state} 0 0 ${n.x1} ${n.y1} ${n.x2} ${n.y2}`);
  } else if (cmd === 'uirawcenter') {
    const text = readFileSync(args[0], 'utf8');
    const selector = args[1] ?? '';
    const nodes = parseUiNodes(text);
    const matches = nodes.filter((n) => uiMatches(n, selector) && n.x2 > n.x1 && n.y2 > n.y1);
    if (!matches.length) fail(`no raw node for ${selector}`);
    const n = matches[0];
    pass(`${Math.round((n.x1 + n.x2) / 2)} ${Math.round((n.y1 + n.y2) / 2)}`);
  } else if (cmd === 'uirect') {
    const text = readFileSync(args[0], 'utf8');
    const selector = args[1] ?? '';
    const mode = args[2] ?? 'strict';
    const node = uiFind(text, selector, mode);
    if (!node) fail(`no visible node for ${selector} (${mode})`);
    const cx = Math.round((node.x1 + node.x2) / 2);
    const cy = Math.round((node.y1 + node.y2) / 2);
    pass(`${cx} ${cy} ${node.x1} ${node.y1} ${node.x2} ${node.y2}`);
  } else if (cmd === 'uiattr') {
    const text = readFileSync(args[0], 'utf8');
    const id = args[1] ?? '';
    const attr = args[2] ?? '';
    const expected = args[3] ?? '';
    const nodes = parseUiNodes(text);
    const node = nodes.find((n) => n.id === id);
    if (!node) fail(`node id=${id} not found`);
    if (!(attr in node)) fail(`node id=${id} has no attr ${attr}`);
    if (String(node[attr]) !== expected) fail(`id=${id} ${attr}=${JSON.stringify(node[attr])} (expected ${JSON.stringify(expected)})`);
    pass(`ok id=${id} ${attr}=${expected}`);
  } else if (cmd === 'uistarts') {
    const text = readFileSync(args[0], 'utf8');
    const id = args[1] ?? '';
    const prefix = args[2] ?? '';
    const nodes = parseUiNodes(text);
    const node = nodes.find((n) => n.id === id);
    if (!node) fail(`node id=${id} not found`);
    const value = node.text.trim();
    if (!value.startsWith(prefix)) fail(`id=${id} text=${JSON.stringify(value)} does not start with ${JSON.stringify(prefix)}`);
    pass(`ok id=${id} text=${JSON.stringify(value.slice(0, 60))}`);
  } else if (cmd === 'uihas' || cmd === 'uinot') {
    const text = decodeXml(readFileSync(args[0], 'utf8')).toLowerCase();
    const f = [];
    const needles = args.slice(1);
    check(needles.length > 0, 'no needles', f);
    for (const needle of needles) {
      const lowered = needle.toLowerCase();
      if (cmd === 'uihas') check(text.includes(lowered), `missing text: ${needle}`, f);
      else check(!text.includes(lowered), `unexpected text present: ${needle}`, f);
    }
    finish(f, cmd === 'uihas' ? `ok present=${needles.length}` : `ok absent=${needles.length}`);
  } else if (cmd === 'xxtColor') {
    // Only the "Most used" quick rows (hex6, rgb, hsl, oklch) are visible in the collapsed
    // notation families (render.js keeps every family <details> closed by default), so the
    // validator asserts the exposed quick-row strings plus the rendered section marker; the
    // legacy rgb(255, 92, 138) row lives inside the closed css-srgb family and is not in the
    // WebView accessibility tree unless that family is expanded.
    const raw = readFileSync(args[0], 'utf8');
    const text = decodeXml(raw);
    const expectHex = args[1] ?? '';
    const expectModern = args[2] ?? '';
    const expectHsl = args[3] ?? '';
    const absentHex = args[4] ?? '';
    const lower = text.toLowerCase();
    const f = [];
    for (const needle of [expectHex, expectModern, expectHsl, 'oklch(']) {
      check(text.includes(needle), `missing ${needle}`, f);
    }
    // Accessibility text applies CSS text-transform; markers are matched case-insensitively.
    for (const needle of ['all 43 color notations', 'most used']) {
      check(lower.includes(needle), `missing ${needle}`, f);
    }
    check(!text.includes(absentHex), `old value ${absentHex} still present`, f);
    const nodes = parseUiNodes(raw);
    const input = nodes.find((n) => n.id === 'color-input');
    check(input && input.text.trim() === expectHex, `color-input=${JSON.stringify(input?.text)} (expected ${expectHex})`, f);
    finish(f, `ok color ${expectHex} ${expectModern} ${expectHsl} quick rows`);
  } else if (cmd === 'xxtPixel') {
    const raw = readFileSync(args[0], 'utf8');
    const text = decodeXml(raw);
    const x = args[1] ?? '';
    const y = args[2] ?? '';
    const rgba = args[3] ?? '';
    const expectHex = args[4] ?? '';
    const expectModern = args[5] ?? '';
    const absentHex = args[6] ?? '';
    const f = [];
    const readout = `Sampled device pixel (${x}, ${y}) of 200×200 · rgba(${rgba}, 255)`;
    for (const needle of [readout, expectHex, expectModern, 'All 43 color notations']) {
      check(text.includes(needle), `missing ${needle}`, f);
    }
    if (absentHex) check(!text.includes(absentHex), `old value ${absentHex} still present`, f);
    const nodes = parseUiNodes(raw);
    const xInput = nodes.find((n) => n.id === 'pixel-x');
    const yInput = nodes.find((n) => n.id === 'pixel-y');
    check(xInput && xInput.text.trim().startsWith(x), `pixel-x=${JSON.stringify(xInput?.text)} (expected ${x})`, f);
    check(yInput && yInput.text.trim().startsWith(y), `pixel-y=${JSON.stringify(yInput?.text)} (expected ${y})`, f);
    finish(f, `ok pixel (${x},${y}) rgba(${rgba},255) ${expectHex}`);
  } else if (cmd === 'bridgeSpatial') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const lower = text.toLowerCase();
    const windowMs = args[1] ?? '350';
    const f = [];
    check(lower.includes(`window_ms: ${windowMs}`), `missing window_ms: ${windowMs}`, f);
    check(lower.includes('tilt: flat face up'), 'missing tilt: flat face up', f);
    check(/reports:\s*\d+/.test(lower), 'missing numeric reports:', f);
    check(/rate_hz:\s*[0-9.]+/.test(lower), 'missing numeric rate_hz:', f);
    check(lower.includes('transport:'), 'missing transport badge', f);
    check(!lower.includes('no usable imu frames yet'), 'spatial reported no usable IMU frames', f);
    check(!lower.includes('spatial unavailable'), 'spatial reported unavailable', f);
    finish(f, `ok spatial window_ms=${windowMs} flat face up rate/reports present`);
  } else if (cmd === 'bridgeCommand') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const lower = text.toLowerCase();
    const f = [];
    for (const needle of ['interpretation.kind', 'interpretation.summary', 'wire_hex', 'wire_bt_hex', 'command.duration_ms']) {
      check(lower.includes(needle), `missing ${needle}`, f);
    }
    check(lower.includes('rumble'), 'missing rumble interpretation', f);
    finish(f, 'ok command panel rendered interpretation + wire hex');
  } else if (cmd === 'bridgePress') {
    // Fence to the press-output subtree (same extraction as pressOut) so static TOML/mapping
    // text elsewhere on the page can never satisfy the resolved-release assertions.
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const idx = text.indexOf('resource-id="press-output"');
    if (idx < 0) fail('press-output node not found');
    const tail = text.slice(idx);
    const stop = tail.slice(1).search(/resource-id="section-|resource-id="command-|resource-id="sync-/);
    const block = stop >= 0 ? tail.slice(0, stop + 1) : tail.slice(0, Math.min(tail.length, 12000));
    const lower = block.toLowerCase();
    const f = [];
    check(block.includes('text="android:key:enter"'), 'press-output action.raw android:key:enter missing', f);
    check(block.includes('text="input keyevent 66"'), 'press-output android_command input keyevent 66 missing', f);
    check(lower.includes('action.raw'), 'press-output action.raw label missing', f);
    check(lower.includes('android_command'), 'press-output android_command label missing', f);
    check(!lower.includes('unknown control'), 'press reported unknown control', f);
    finish(f, 'ok press release resolved android:key:enter input keyevent 66');
  } else if (cmd === 'pressState') {
    const raw = readFileSync(args[0], 'utf8');
    const text = decodeXml(raw);
    const idx = text.indexOf('resource-id="press-output"');
    if (idx < 0) fail('press-output node not found');
    const tail = text.slice(idx);
    const stop = tail.slice(1).search(/resource-id="section-|resource-id="command-|resource-id="sync-/);
    const block = stop >= 0 ? tail.slice(0, stop + 1) : tail.slice(0, Math.min(tail.length, 12000));
    const nodes = [];
    for (const m of block.matchAll(/<node\b[^>]*>/g)) {
      const tm = /text="([^"]*)"/.exec(m[0]);
      if (tm) nodes.push(decodeXml(tm[1]));
    }
    const present = nodes.includes('CONTROL') || nodes.some((t) => t.toLowerCase().includes('raw press() json'));
    const labelNext = (label) => {
      const i = nodes.findIndex((t) => t.toUpperCase() === label);
      return i >= 0 && i + 1 < nodes.length ? nodes[i + 1] : null;
    };
    pass(`ok ${present ? 'present' : 'empty'} event=${labelNext('EVENT') ?? 'none'} action=${labelNext('ACTION.RAW') ?? 'none'} android=${labelNext('ANDROID_COMMAND') ?? 'none'}`);
  } else if (cmd === 'pressOut') {
    // Inspect only the press-output subtree: confirms the arm (event=press) or release
    // (event=release) click rendered a real native press() response.
    const raw = readFileSync(args[0], 'utf8');
    const expectedEvent = args[1] ?? '';
    const text = decodeXml(raw);
    const idx = text.indexOf('resource-id="press-output"');
    if (idx < 0) fail('press-output node not found');
    const tail = text.slice(idx);
    const stop = tail.slice(1).search(/resource-id="section-|resource-id="command-|resource-id="sync-/);
    const block = stop >= 0 ? tail.slice(0, stop + 1) : tail.slice(0, Math.min(tail.length, 8000));
    const f = [];
    check(block.includes(`text="${expectedEvent}"`), `press-output event ${expectedEvent} not rendered`, f);
    check(block.toLowerCase().includes('raw press() json'), 'press-output response details missing', f);
    if (expectedEvent === 'release') {
      check(block.includes('text="android:key:enter"'), 'press-output action.raw android:key:enter missing', f);
      check(block.includes('text="input keyevent 66"'), 'press-output android_command input keyevent 66 missing', f);
    }
    finish(f, `ok press-output event=${expectedEvent}`);
  } else if (cmd === 'motors') {
    const j = readJson(args[0]);
    const left = Number(args[1]);
    const right = Number(args[2]);
    const f = [];
    check(j && typeof j === 'object', 'state not object', f);
    check(j?.force?.motors?.left === left && j?.force?.motors?.right === right, `motors=${JSON.stringify(j?.force?.motors)} (expected ${left}/${right})`, f);
    check(j?.force?.last_command?.ok === true, 'force.last_command.ok != true', f);
    finish(f, `ok state force.motors left=${left} right=${right}`);
  } else if (cmd === 'corrState') {
    const j = readJson(args[0]);
    const f = [];
    check(j && typeof j === 'object', 'state not object', f);
    const corr = j?.correlation;
    check(corr && typeof corr === 'object' && !Array.isArray(corr), 'state.correlation missing/null', f);
    if (corr && typeof corr === 'object') {
      check(corr.schema === 'rosebutton.correlation.v1', `correlation.schema=${corr.schema}`, f);
      check(corr.source === 'simulate', `correlation.source=${corr.source}`, f);
      check(corr.rumble && typeof corr.rumble === 'object', 'correlation.rumble missing', f);
      check(corr.motion && typeof corr.motion === 'object', 'correlation.motion missing', f);
    }
    finish(f, `ok /state.correlation schema=rosebutton.correlation.v1 source=${corr?.source}`);
  } else if (cmd === 'hoststate') {
    const j = readJson(args[0]);
    const expected = args[1] ?? '';
    const f = [];
    check(j && typeof j === 'object', 'state not object', f);
    const hs = j?.host_state;
    check(hs && typeof hs === 'object' && !Array.isArray(hs), 'state.host_state missing/null', f);
    if (hs && typeof hs === 'object') {
      check(hs.schema === 'rosebutton.host.fixture.v1', `host_state.schema=${hs.schema}`, f);
      check(hs.marker === expected, `host_state.marker=${hs.marker} (expected ${expected})`, f);
      check(typeof hs.role === 'string' && hs.role.length > 0, 'host_state.role missing', f);
    }
    finish(f, `ok host_state.marker=${hs?.marker} role=${hs?.role}`);
  } else if (cmd === 'fixtureSettings') {
    const j = readJson(args[0]);
    const relayUrl = args[1] ?? '';
    const relayHasToken = args[2] ?? '';
    const odBase = args[3] ?? '';
    const odHasApiKey = args[4] ?? '';
    const f = [];
    check(j && typeof j === 'object', 'settings not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    check(j?.schema === 'rosebutton.settings.v1', `schema=${j?.schema}`, f);
    check(j?.hostRelay?.url === relayUrl, `hostRelay.url=${j?.hostRelay?.url} (expected ${relayUrl})`, f);
    check(String(j?.hostRelay?.hasToken) === relayHasToken, `hostRelay.hasToken=${j?.hostRelay?.hasToken} (expected ${relayHasToken})`, f);
    check(j?.openDesign?.baseUrl === odBase, `openDesign.baseUrl=${j?.openDesign?.baseUrl} (expected ${odBase})`, f);
    check(String(j?.openDesign?.hasApiKey) === odHasApiKey, `openDesign.hasApiKey=${j?.openDesign?.hasApiKey} (expected ${odHasApiKey})`, f);
    const raw = JSON.stringify(j);
    check(!/"(?:apiKey|token|secret|password)"\s*:\s*"[^"]+"/.test(raw), 'raw secret value in settings JSON', f);
    finish(f, `ok hostRelay.url=${relayUrl} hasToken=${relayHasToken} openDesign.baseUrl=${odBase} hasApiKey=${odHasApiKey}`);
  } else if (cmd === 'improveHist') {
    const j = readJson(args[0]);
    const min = Number(args[1] ?? '1');
    const f = [];
    check(j && typeof j === 'object', 'improve response not object', f);
    check(j?.ok === true, `ok=${j?.ok}`, f);
    const history = Array.isArray(j?.history) ? j.history : null;
    check(history !== null, 'history not array', f);
    if (history) {
      check(history.length >= min, `history length=${history.length} < ${min}`, f);
      let kept = 0;
      for (let i = 0; i < history.length; i += 1) {
        const e = history[i];
        check(e && typeof e === 'object', `history[${i}] not object`, f);
        if (!e || typeof e !== 'object') continue;
        check(typeof e.target === 'string' && ['color', 'pixel', 'cover', 'palette'].includes(e.target), `history[${i}].target=${e.target}`, f);
        check(typeof e.candidate === 'string' && e.candidate.length > 0, `history[${i}].candidate missing`, f);
        check(typeof e.guard_pass === 'boolean', `history[${i}].guard_pass not boolean`, f);
        check(typeof e.kept === 'boolean', `history[${i}].kept not boolean`, f);
        check((typeof e.timestamp === 'number' && Number.isFinite(e.timestamp) && e.timestamp >= 0)
          || (typeof e.timestamp === 'string' && e.timestamp.length > 0),
          `history[${i}].timestamp must be a finite non-negative number (got ${typeof e.timestamp})`, f);
        if (e.kept === true) kept += 1;
      }
      check(kept >= 1, 'no kept history entry', f);
    }
    finish(f, `ok history entries=${history?.length} keptEntries kept>=1`);
  } else if (cmd === 'reqlog') {
    const logFile = args[0];
    const specs = args.slice(1).map((raw) => {
      const spec = { method: '', path: '', pathContains: '', auth: '', status: null, min: 1, role: '' };
      for (const part of raw.split(';')) {
        if (!part) continue;
        const idx = part.indexOf('=');
        const key = part.slice(0, idx);
        const value = part.slice(idx + 1);
        if (key === 'min') spec.min = Number(value);
        else if (key === 'status') spec.status = Number(value);
        else if (key in spec) spec[key] = value;
        else throw new Error(`unknown reqlog spec key: ${key}`);
      }
      return spec;
    });
    const lines = readFileSync(logFile, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    const entries = lines.map((line) => JSON.parse(line));
    const f = [];
    check(entries.length > 0, 'fixture request log empty', f);
    for (const e of entries) {
      check(e && typeof e === 'object', 'request log entry not object', f);
      if (!e || typeof e !== 'object') continue;
      check(['none', 'match', 'mismatch'].includes(e.auth), `bad auth classification ${e.auth}`, f);
      for (const key of Object.keys(e)) {
        if (!['role', 'method', 'path', 'auth', 'status'].includes(key)) f.push(`unexpected log key ${key}`);
      }
    }
    const details = [];
    for (const spec of specs) {
      const matched = entries.filter((e) =>
        (spec.method ? e.method === spec.method : true) &&
        (spec.path ? e.path === spec.path : true) &&
        (spec.pathContains ? e.path.includes(spec.pathContains) : true) &&
        (spec.auth ? e.auth === spec.auth : true) &&
        (spec.status !== null ? e.status === spec.status : true) &&
        (spec.role ? e.role === spec.role : true));
      check(matched.length >= spec.min, `expected >=${spec.min} match for ${JSON.stringify(spec)}, got ${matched.length}`, f);
      details.push(`${spec.method || '*'}:${spec.path || spec.pathContains || spec.role}:${spec.auth || 'any'}/${spec.status ?? 'any'}=${matched.length}`);
    }
    finish(f, `ok entries=${entries.length} ${details.join(' ')}`);
  } else if (cmd === 'xxtHandoff') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const f = [];
    const m = /Source:\s+([A-Za-z0-9._-]+)\s+·\s+200×200 px/.exec(text);
    check(m !== null, 'missing generated handoff source label', f);
    if (m) {
      check(m[1] !== 'sample.png', 'handoff source is sample.png', f);
      check(m[1].length >= 6, `handoff id too short: ${m[1]}`, f);
    }
    check(text.includes('Sampled device pixel (100, 100) of 200×200 · rgba(40, 40, 40, 255)'), 'missing handoff pixel readout', f);
    check(text.includes('#282828'), 'missing handoff #282828 quick answer', f);
    check(!text.includes('Source: sample.png'), 'sample.png source still shown', f);
    finish(f, `ok xxt handoff source=${m?.[1]} rgba(40,40,40,255) #282828`);
  } else if (cmd === 'imageMetaUi') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const lower = text.toLowerCase();
    const sha = args[1] ?? '';
    const f = [];
    check(sha.length === 64, 'expected full fixture sha256', f);
    check(text.includes(sha), 'image meta sha256 missing in UI', f);
    check(lower.includes('opendesignimagemeta() json'), 'openDesignImageMeta JSON details missing', f);
    check(text.includes('200×200'), 'image meta dimensions 200×200 missing', f);
    check(lower.includes('sidecar') && lower.includes('present'), 'image meta sidecar present missing', f);
    check(!lower.includes('image metadata failed'), 'image metadata error shown', f);
    finish(f, `ok openDesignImageMeta sha256=${sha.slice(0, 12)}… 200×200 sidecar=present`);
  } else if (cmd === 'inspectorSource') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const id = args[1] ?? '';
    const f = [];
    check(text.includes(`Source: ${id} · 200×200 px · PNG`) || text.includes(`Source: ${id} · 200×200 px · IMAGE`), `missing Source: ${id} · 200×200 px`, f);
    check(text.includes('#e6285a'), 'inspector palette missing #e6285a', f);
    finish(f, `ok inspector loaded ${id} 200×200 px palette present`);
  } else if (cmd === 'selfImproveUi') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const lower = text.toLowerCase();
    const f = [];
    const m = /Self-improvement finished: kept=(\d+), rejected=(\d+), guardFailures=(\d+)/.exec(text);
    check(m !== null, 'Self-improvement finished summary not found', f);
    if (m) {
      const kept = Number(m[1]);
      const guardFailures = Number(m[3]);
      check(kept >= 1, `kept=${kept} (expected >=1)`, f);
      check(guardFailures === 0, `guardFailures=${guardFailures} (expected 0)`, f);
    }
    check(lower.includes('history storage: native'), 'history storage: native missing', f);
    check(lower.includes('baseline_ms'), 'rounds/history table headers missing', f);
    check(!lower.includes('self-improvement failed closed'), 'self-improvement failed closed', f);
    finish(f, `ok self-improve ${m?.[0]} history=native table=present`);
  } else if (cmd === 'genUi') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const lower = text.toLowerCase();
    const taskId = args[1] ?? 'task_mock_r4';
    const f = [];
    check(text.includes(`Task ${taskId} succeeded with 1 asset(s).`), `missing task succeeded message`, f);
    check(text.includes('Parse in xxt'), 'Parse in xxt button missing', f);
    check(text.includes('Share'), 'Share button missing', f);
    check(text.includes('image.png'), 'generated asset image.png missing', f);
    check(lower.includes('sidecar') && lower.includes('present'), 'generated asset sidecar present missing', f);
    finish(f, `ok mock task ${taskId} succeeded asset sidecar present`);
  } else if (cmd === 'exportUi') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const f = [];
    check(/saved:\s*content:\/\/media\//.test(text), 'saved MediaStore uri missing', f);
    check(/sidecar:\s*content:\/\/media\//.test(text), 'saved sidecar MediaStore uri missing', f);
    check(/export response/i.test(text), 'Export response details missing', f);
    finish(f, 'ok export saved MediaStore image + sidecar uris');
  } else if (cmd === 'externalUi') {
    const text = decodeXml(readFileSync(args[0], 'utf8'));
    const id = args[1] ?? '';
    const f = [];
    const okText = `opened external link via native handler: ${id}`;
    check(text.includes(okText) || text.includes('E_NO_BROWSER') || text.includes('no browser available'), `external button ${id} produced no allowlist result`, f);
    finish(f, text.includes(okText) ? `ok external ${id} opened` : `ok external ${id} allowlist resolved (no browser)`);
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
  "artifacts.bridge_ui_dump=$BRIDGE_UI_FILE"
  "artifacts.studio_actions_ui_dump=$STUDIO_ACTIONS_UI_FILE"
  "artifacts.xxt_ui_dump=$XXT_UI_FILE"
  "artifacts.direction_ui_dump=$DIRECTION_UI_FILE"
  "artifacts.direction_plan_ui_dump=$DIRECTION_PLAN_UI_FILE"
  "artifacts.direction_spatial_ui_dump=$DIRECTION_SPATIAL_UI_FILE"
  "artifacts.direction_matrix=$DIRECTION_MATRIX_FILE"
  "artifacts.direction_verify=$DIRECTION_VERIFY_FILE"
  "artifacts.host_fixture_log=$FIXTURE_LOG_EVIDENCE"
  "ports.cdp=$HOST_CDP_PORT"
)

rom_timeout() {
  local seconds="$1"
  shift
  timeout "$seconds" env \
    ANDYPIP_STATE="$STATE_DIR" \
    ANDYPIP_INSTANCE="$INSTANCE" \
    ANDYPIP_PORT="$PORT" \
    ANDYPIP_ADB_PORT="$ADB_PORT" \
    ${ANDYPIP_OUT:+ANDYPIP_OUT="$ANDYPIP_OUT"} \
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

ensure_adb_forward() {
  [ "$FORWARD_ADDED" -eq 1 ] || return 1
  if [ "$(port_check "$HOST_BRIDGE_PORT")" = "busy" ]; then return 0; fi
  rom_timeout 20 adb forward "tcp:${HOST_BRIDGE_PORT}" "tcp:5190" >/dev/null 2>&1 || true
  [ "$(port_check "$HOST_BRIDGE_PORT")" = "busy" ]
}

http_get_retry() { # url_path outfile (3 attempts, 4s connect / 12s max)
  local url_path="$1" out="$2" attempt code
  ensure_adb_forward || true
  for attempt in 1 2 3; do
    code="$(curl --silent --show-error --connect-timeout 4 --max-time 12 --output "$out" --write-out '%{http_code}' \
      "http://127.0.0.1:${HOST_BRIDGE_PORT}${url_path}" 2>"$WORK_DIR/curl.err")" || true
    HTTP_CODE="${code:-000}"
    [ "$HTTP_CODE" = "200" ] && return 0
    sleep 1
  done
  return 0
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

# Offline helper/fixture self-test (<2s, no emulator/rom/adb). Pins the pressState `ok ` gate
# prefix, pressOut/pressState subtree shapes, bridgePress fencing and the mutation proof.
harness_self_test() { # prints a concise summary on success, or the failing assertions
  local arm="$FIXTURES_DIR/press-arm.xml"
  local release="$FIXTURES_DIR/press-release.xml"
  local unresolved="$FIXTURES_DIR/press-unresolved.xml"
  local no_output="$FIXTURES_DIR/press-no-output.xml"
  local static_only="$FIXTURES_DIR/press-static-text-only.xml"
  local mut="$WORK_DIR/validate-mutant.mjs"
  local fails=() out rc mutant_out mrc f
  for f in "$arm" "$release" "$unresolved" "$no_output" "$static_only"; do
    [ -s "$f" ] || fails+=("fixture missing: ${f#"$SCRIPT_DIR"/}")
  done
  if [ "${#fails[@]}" -gt 0 ]; then
    local IFS='; '
    printf '%s' "${fails[*]}"
    return 1
  fi
  # (a) pristine arm dump: pressState gate prefix + event=press.
  out="$(validator pressState "$arm" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] || ! printf '%s' "$out" | grep -q '^ok present ' || ! printf '%s' "$out" | grep -q 'event=press'; then
    fails+=("pressState(press-arm.xml) expected '^ok present ' + event=press, got rc=$rc '$out'")
  fi
  # (b) pressOut: arm ok, real release ok, unresolved release fails.
  out="$(validator pressOut "$arm" press 2>&1)"; rc=$?
  [ "$rc" -eq 0 ] || fails+=("pressOut(press-arm.xml, press) expected ok, got rc=$rc '$out'")
  out="$(validator pressOut "$release" release 2>&1)"; rc=$?
  [ "$rc" -eq 0 ] || fails+=("pressOut(press-release.xml, release) expected ok, got rc=$rc '$out'")
  out="$(validator pressOut "$unresolved" release 2>&1)"; rc=$?
  [ "$rc" -ne 0 ] || fails+=("pressOut(press-unresolved.xml, release) expected fail, got '$out'")
  # (c) missing press-output node: explicit failure (never ENOENT or false pass).
  out="$(validator pressState "$no_output" 2>&1)"; rc=$?
  if [ "$rc" -eq 0 ] || ! printf '%s' "$out" | grep -q 'press-output node not found'; then
    fails+=("pressState(press-no-output.xml) expected fail 'press-output node not found', got rc=$rc '$out'")
  fi
  # (d) bridgePress: true release passes; static strings outside press-output must NOT pass.
  out="$(validator bridgePress "$release" 2>&1)"; rc=$?
  [ "$rc" -eq 0 ] || fails+=("bridgePress(press-release.xml) expected ok, got rc=$rc '$out'")
  out="$(validator bridgePress "$static_only" 2>&1)"; rc=$?
  [ "$rc" -ne 0 ] || fails+=("bridgePress(press-static-text-only.xml) expected fail (strings only outside press-output), got '$out'")
  # (e) mutation proof: strip the `ok ` prefix from pressState and prove the gate stops matching.
  sed 's/pass(`ok ${present/pass(`${present/' "$HELPER" > "$mut" 2>/dev/null || true
  if ! [ -s "$mut" ] || cmp -s "$HELPER" "$mut"; then
    fails+=("helper mutation not applied (pristine and mutant identical)")
  else
    out="$(validator pressState "$arm" 2>&1)"; rc=$?
    mutant_out="$("$NODE_BIN" "$mut" pressState "$arm" 2>&1)"; mrc=$?
    if ! printf '%s' "$out" | grep -q '^ok present '; then
      fails+=("pristine helper gate '^ok present ' did not match (rc=$rc '$out')")
    fi
    if printf '%s' "$mutant_out" | grep -q '^ok present '; then
      fails+=("mutant helper gate '^ok present ' unexpectedly matched (rc=$mrc '$mutant_out')")
    fi
    if ! printf '%s' "$mutant_out" | grep -q 'present event=press'; then
      fails+=("mutant helper did not emit prefix-stripped output (rc=$mrc '$mutant_out')")
    fi
  fi
  if [ "${#fails[@]}" -gt 0 ]; then
    local IFS='; '
    printf '%s' "${fails[*]}"
    return 1
  fi
  printf 'ok fixtures pressState/pressOut/bridgePress + mutation gate (pristine matches ^ok present , mutant does not)'
  return 0
}

if [ "$SELF_TEST" -eq 1 ]; then
  if HST_OUT="$(harness_self_test 2>&1)"; then
    echo "PASS harnessSelfTest: $HST_OUT"
    exit 0
  else
    echo "FAIL harnessSelfTest: ${HST_OUT:-harness self-test failed}"
    exit 1
  fi
fi
if HST_OUT="$(harness_self_test 2>&1)"; then
  record PASS harnessSelfTest "$HST_OUT"
else
  record FAIL harnessSelfTest "${HST_OUT:-harness self-test failed}"
fi

# --- WebView UI automation helpers (uiautomator dump + input tap/swipe/text) ---
UI_CX=270
UI_Y_DOWN_START=768
UI_Y_DOWN_END=316
UI_Y_UP_START=316
UI_Y_UP_END=768

ui_dump_to() { # outfile
  local out="$1" attempt
  for attempt in 1 2 3 4; do
    rm -f "$out" 2>/dev/null || true
    rom_timeout 25 shell 'rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; test -s /data/local/tmp/ui.xml && cat /data/local/tmp/ui.xml' 2>>"$WORK_DIR/ui.err" \
      | tr -d '\r' > "$out" || true
    if [ -s "$out" ] && grep -q '<hierarchy' "$out" 2>/dev/null; then
      return 0
    fi
    sleep 0.7
  done
  return 1
}

ui_rect() { # xml selector [strict|soft]
  local out
  out="$(validator uirect "$1" "$2" "${3:-strict}")" || return 1
  printf '%s' "$out" | grep -Eq '^[0-9]+ [0-9]+ [0-9]+ [0-9]+ [0-9]+ [0-9]+$' || return 1
  printf '%s\n' "$out"
}

ui_page_down() {
  rom_timeout 20 shell input swipe "$UI_CX" "$UI_Y_DOWN_START" "$UI_CX" "$UI_Y_DOWN_END" 260 >/dev/null 2>&1 || true
  sleep 0.35
}

ui_page_up() {
  rom_timeout 20 shell input swipe "$UI_CX" "$UI_Y_UP_START" "$UI_CX" "$UI_Y_UP_END" 260 >/dev/null 2>&1 || true
  sleep 0.35
}

ui_page_up_fine() {
  rom_timeout 20 shell input swipe "$UI_CX" 360 "$UI_CX" 560 400 >/dev/null 2>&1 || true
  sleep 0.35
}

ui_scroll_to() { # selector outfile direction max
  local sel="$1" out="$2" dir="${3:-down}" max="${4:-18}" attempt probe state
  for ((attempt = 0; attempt <= max; attempt++)); do
    state=""
    if ui_dump_to "$out"; then
      probe="$(validator uiprobe "$out" "$sel" strict)" || probe=""
      if printf '%s' "$probe" | grep -q '^visible '; then
        printf '%s\n' "$probe" | awk '{print $2, $3, $4, $5, $6, $7}'
        return 0
      fi
      state="$(printf '%s' "$probe" | awk '{print $1}')"
    fi
    [ "$attempt" -eq "$max" ] && break
    if [ "$state" = "above" ]; then
      ui_page_up
    elif [ "$state" = "below" ]; then
      ui_page_down
    elif [ "$state" = "covered" ]; then
      ui_page_up_fine
    elif [ "$dir" = "up" ]; then
      ui_page_up
    else
      ui_page_down
    fi
  done
  return 1
}

ui_scroll_soft() { # selector outfile direction max
  local sel="$1" out="$2" dir="${3:-down}" max="${4:-6}" attempt probe state
  for ((attempt = 0; attempt <= max; attempt++)); do
    state=""
    if ui_dump_to "$out"; then
      probe="$(validator uiprobe "$out" "$sel" soft)" || probe=""
      if printf '%s' "$probe" | grep -q '^visible '; then
        printf '%s\n' "$probe" | awk '{print $2, $3, $4, $5, $6, $7}'
        return 0
      fi
      state="$(printf '%s' "$probe" | awk '{print $1}')"
    fi
    [ "$attempt" -eq "$max" ] && break
    if [ "$state" = "above" ]; then
      ui_page_up
    elif [ "$state" = "below" ]; then
      ui_page_down
    elif [ "$state" = "covered" ]; then
      ui_page_up_fine
    elif [ "$dir" = "up" ]; then
      ui_page_up
    else
      ui_page_down
    fi
  done
  return 1
}

ui_tap_selector() { # selector outfile direction max
  local sel="$1" out="$2" dir="${3:-down}" max="${4:-18}" rect cx cy
  ui_dismiss_ime
  rect="$(ui_scroll_to "$sel" "$out" "$dir" "$max")" || return 1
  cx="$(printf '%s' "$rect" | awk '{print $1}')"
  cy="$(printf '%s' "$rect" | awk '{print $2}')"
  rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
  sleep 0.4
  printf '%s\n' "$rect"
  return 0
}

ui_tap_selector_center() { # selector outfile direction max — keep target clear of sticky top bar
  local sel="$1" out="$2" dir="${3:-down}" max="${4:-18}" rect cx cy attempt mid_top
  # Only nodes sitting right under the sticky top bar (~90 px) need a nudge; using the swipe
  # start coordinate here would oscillate the page between top and bottom.
  mid_top=125
  for attempt in 1 2 3 4 5 6; do
    ui_dismiss_ime
    if rect="$(ui_scroll_to "$sel" "$out" "$dir" "$max")"; then
      cx="$(printf '%s' "$rect" | awk '{print $1}')"
      cy="$(printf '%s' "$rect" | awk '{print $2}')"
      if [ "$cy" -lt "$mid_top" ]; then
        ui_page_up_fine
        sleep 0.25
        continue
      fi
      rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
      sleep 0.4
      printf '%s\n' "$rect"
      return 0
    fi
    # A top-clipped node (zero-height bounds under the sticky bar) needs the page to move down.
    ui_page_up_fine
    sleep 0.25
  done
  return 1
}

ui_tap_raw_selector() { # selector outfile — tap a node by raw positive bounds (sticky-header links)
  local sel="$1" out="$2" center cx cy
  ui_dump_to "$out" || return 1
  center="$(validator uirawcenter "$out" "$sel")" || return 1
  printf '%s' "$center" | grep -Eq '^[0-9]+ [0-9]+$' || return 1
  cx="${center%% *}"
  cy="${center##* }"
  rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
  sleep 0.5
  printf '%s\n' "$center"
  return 0
}

ensure_reverse() { # re-assert the adb reverse for the mock AMR provider; returns 1 if unavailable
  [ -n "${REVERSE_PORT:-}" ] || return 1
  local rl=""
  # Always (re)install the mapping: a stale entry can survive a transport hiccup and make
  # `--list` look healthy while guest connections are refused.
  if ! rom_timeout 20 adb reverse "tcp:${REVERSE_PORT}" "tcp:${REVERSE_PORT}" >/dev/null 2>&1; then
    rom_timeout 20 adb reverse --remove "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || true
    rom_timeout 20 adb reverse "tcp:${REVERSE_PORT}" "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || return 1
  fi
  REVERSE_ADDED=1
  rl="$(rom_timeout 20 adb reverse --list 2>/dev/null | tr -d '\r' || true)"
  if printf '%s\n' "$rl" | grep -F "tcp:${REVERSE_PORT}" >/dev/null 2>&1; then
    return 0
  fi
  rom_timeout 20 adb reverse --remove "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || true
  rom_timeout 20 adb reverse "tcp:${REVERSE_PORT}" "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || return 1
  REVERSE_ADDED=1
  rl="$(rom_timeout 20 adb reverse --list 2>/dev/null | tr -d '\r' || true)"
  printf '%s\n' "$rl" | grep -F "tcp:${REVERSE_PORT}" >/dev/null 2>&1
}

ui_set_text() { # selector value outfile direction max verify
  local sel="$1" value="$2" out="$3" dir="${4:-down}" max="${5:-18}" verify="${6:-1}"
  local rect cx cy dels i escaped id
  rect="$(ui_scroll_to "$sel" "$out" "$dir" "$max")" || return 1
  cx="$(printf '%s' "$rect" | awk '{print $1}')"
  cy="$(printf '%s' "$rect" | awk '{print $2}')"
  rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
  sleep 0.35
  rom_timeout 20 shell input keyevent KEYCODE_MOVE_END >/dev/null 2>&1 || true
  dels=""
  for ((i = 0; i < 56; i++)); do dels="$dels 67"; done
  rom_timeout 20 shell input keyevent $dels >/dev/null 2>&1 || true
  escaped="$(printf '%s' "$value" | sed 's/ /%s/g')"
  rom_timeout 20 shell input text "$escaped" >/dev/null 2>&1 || true
  sleep 0.5
  if [ "$verify" = "1" ]; then
    ui_dump_to "$out" || return 1
    case "$sel" in
      id:*)
        id="${sel#id:}"
        validator uistarts "$out" "$id" "$value" >/dev/null 2>&1 || return 1
        ;;
    esac
  fi
  return 0
}

ui_poll_has() { # needle outfile tries pause
  local needle="$1" out="$2" tries="${3:-12}" pause="${4:-1}" t
  for ((t = 1; t <= tries; t++)); do
    if ui_dump_to "$out" && validator uihas "$out" "$needle" >/dev/null 2>&1; then return 0; fi
    sleep "$pause"
  done
  return 1
}

ui_dismiss_ime() {
  # Blur the focused input by tapping the non-interactive page header instead of sending BACK.
  # BACK can reach MainActivity's OnBackInvokedCallback and navigate WebView history to the
  # previous tab page when WebView has already dropped the IME (mInputShown can lag).
  if rom_timeout 20 shell 'dumpsys input_method' 2>/dev/null | tr -d '\r' | grep -qE '^[[:space:]]*mInputShown=true'; then
    rom_timeout 20 shell input tap "${UI_CX:-270}" 115 >/dev/null 2>&1 || true
    sleep 0.5
    if rom_timeout 20 shell 'dumpsys input_method' 2>/dev/null | tr -d '\r' | grep -qE '^[[:space:]]*mInputShown=true'; then
      rom_timeout 20 shell input keyevent KEYCODE_ESCAPE >/dev/null 2>&1 || true
      sleep 0.3
    fi
  fi
}

ui_set_text_retry() { # selector value outfile direction max verify tries
  local sel="$1" value="$2" out="$3" dir="${4:-down}" max="${5:-18}" verify="${6:-1}" tries="${7:-3}" attempt
  for ((attempt = 1; attempt <= tries; attempt++)); do
    ui_dismiss_ime
    if ui_set_text "$sel" "$value" "$out" "$dir" "$max" "$verify"; then
      ui_dismiss_ime
      return 0
    fi
    sleep 0.8
  done
  return 1
}

ui_wait_studio_ready() { # outfile tries
  local out="$1" tries="${2:-30}" t
  for ((t = 1; t <= tries; t++)); do
    if ui_dump_to "$out" && validator uihas "$out" "catalog: bundled" "engine: rosebutton.selfimprove.v1" "gpt-image-2.6-flare" >/dev/null 2>&1; then
      sleep 0.5
      return 0
    fi
    sleep 0.6
  done
  return 1
}

ui_wait_bridge_ready() { # outfile tries
  local out="$1" tries="${2:-20}" t
  for ((t = 1; t <= tries; t++)); do
    if ui_dump_to "$out" && validator uihas "$out" "native bridge connected" "bridgeport" >/dev/null 2>&1; then
      sleep 0.4
      return 0
    fi
    sleep 0.5
  done
  return 1
}

ui_wait_text() { # needle outfile direction max tries
  local needle="$1" out="$2" dir="${3:-down}" max="${4:-2}" tries="${5:-8}" t
  for ((t = 1; t <= tries; t++)); do
    if ui_dump_to "$out" && ui_rect "$out" "text:$needle" soft >/dev/null 2>&1; then return 0; fi
    if ui_poll_has "$needle" "$out" 2 0.8; then
      if ui_scroll_soft "text:$needle" "$out" "$dir" "$max" >/dev/null 2>&1; then return 0; fi
    fi
    sleep 0.5
  done
  return 1
}

ui_select_option() { # id option outfile
  local id="$1" option="$2" out="$3" rect cx cy t
  ui_tap_selector "id:$id" "$out" down 12 >/dev/null || return 1
  for ((t = 1; t <= 8; t++)); do
    sleep 0.5
    ui_dump_to "$out" || continue
    if rect="$(ui_rect "$out" "texteq:$option" soft)"; then
      cx="$(printf '%s' "$rect" | awk '{print $1}')"
      cy="$(printf '%s' "$rect" | awk '{print $2}')"
      rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
      sleep 0.6
      return 0
    fi
  done
  return 1
}

tap_tab() { # tab marker_text
  local tab="$1" marker="$2" out="$WORK_DIR/ui-live.xml" center cx cy t
  ui_dump_to "$out" || return 1
  center="$(validator tabcenter "$out" "$tab")" || return 1
  printf '%s' "$center" | grep -Eq '^[0-9]+ [0-9]+$' || return 1
  cx="${center%% *}"
  cy="${center##* }"
  rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1 || true
  sleep 1.2
  for ((t = 1; t <= 10; t++)); do
    if ui_dump_to "$out" && validator uihas "$out" "$marker" >/dev/null 2>&1; then return 0; fi
    sleep 0.6
  done
  return 1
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
  for cand in "${ANDYPIP_OUT:-/home/vgpnk/Projects/andypip/rom/out}/adb/adb" /home/vgpnk/Projects/andypip/rom/out/adb/adb /home/vgpnk/Projects/andypip/rom/adb/adb "$(command -v adb 2>/dev/null || true)"; do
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

stop_fixture_servers() {
  if [ "$REVERSE_ADDED" -eq 1 ] && [ -n "$REVERSE_PORT" ]; then
    rom_timeout 20 adb reverse --remove "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || true
    REVERSE_ADDED=0
  fi
  if [ -n "$HOST_FIXTURE_PID" ]; then
    if kill -0 "$HOST_FIXTURE_PID" 2>/dev/null; then
      kill "$HOST_FIXTURE_PID" 2>/dev/null || true
      local _i
      for _i in 1 2 3 4 5 6; do
        kill -0 "$HOST_FIXTURE_PID" 2>/dev/null || break
        sleep 0.2
      done
      kill -9 "$HOST_FIXTURE_PID" 2>/dev/null || true
    fi
    HOST_FIXTURE_PID=""
  fi
  return 0
}

do_stop_and_cleanup() {
  [ "$STOPPED_CHECKED" -eq 1 ] && return 0
  STOPPED_CHECKED=1
  if [ "$CDP_FORWARD_ADDED" -eq 1 ]; then
    rom_timeout 20 adb forward --remove "tcp:${HOST_CDP_PORT}" >/dev/null 2>&1 || true
    CDP_FORWARD_ADDED=0
  fi
  if [ "$FORWARD_ADDED" -eq 1 ]; then
    if rom_timeout 20 adb forward --remove "tcp:${HOST_BRIDGE_PORT}" >/dev/null 2>&1; then
      FORWARD_STATE="true"
    else
      FORWARD_STATE="false"
    fi
    FORWARD_ADDED=0
  fi
  if [ "$REVERSE_ADDED" -eq 1 ] && [ -n "$REVERSE_PORT" ]; then
    rom_timeout 20 adb reverse --remove "tcp:${REVERSE_PORT}" >/dev/null 2>&1 || true
    REVERSE_ADDED=0
  fi
  stop_fixture_servers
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
  local port_list="$PORT $((PORT + 1)) $ADB_PORT $HOST_BRIDGE_PORT $HOST_CDP_PORT"
  [ -n "$FIXTURE_PORTS" ] && port_list="$port_list $FIXTURE_PORTS"
  while :; do
    busy=""
    for p in $port_list; do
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
    record PASS cleanupPorts "ports ${port_list// /,} released"
  else
    record FAIL cleanupPorts "ports still listening/unverified:${busy}"
  fi
  if [ -n "$FIXTURE_PORTS" ]; then
    local fbusy="" fp fstate
    for fp in $FIXTURE_PORTS; do
      fstate="$(port_check "$fp")"
      case "$fstate" in
        busy) fbusy="$fbusy $fp" ;;
        error) fbusy="$fbusy ${fp}(probe-error)" ;;
      esac
    done
    if [ -z "$fbusy" ]; then
      record PASS cleanupFixtureServers "host fixture servers stopped; ports${FIXTURE_PORTS} released"
    else
      record FAIL cleanupFixtureServers "host fixture ports still busy:${fbusy}"
    fi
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
    stop_fixture_servers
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
# Resolve the andypip rom-out: honor explicit ANDYPIP_OUT, else fall back to the R21 prebuilt
# rom-out when the default rom/out lacks emulator/image/adb.
ROM_OUT_DEFAULT="/home/vgpnk/Projects/andypip/rom/out"
ROM_OUT_PREBUILT="/fast/scratch/rbx-r3/probe/R21AndypipBootProbe/rom-out"
ANDYPIP_OUT_DEFAULTED=0
if [ -z "${ANDYPIP_OUT:-}" ]; then
  if { [ ! -d "$ROM_OUT_DEFAULT/emulator" ] || [ ! -d "$ROM_OUT_DEFAULT/image" ] || [ ! -x "$ROM_OUT_DEFAULT/adb/adb" ]; } \
    && [ -d "$ROM_OUT_PREBUILT" ]; then
    ANDYPIP_OUT="$ROM_OUT_PREBUILT"
    ANDYPIP_OUT_DEFAULTED=1
  fi
fi
ANDYPIP_ROM_OUT_USED="${ANDYPIP_OUT:-$ROM_OUT_DEFAULT}"
echo "rom-out: $ANDYPIP_ROM_OUT_USED (ANDYPIP_OUT=${ANDYPIP_OUT:-unset}; defaulted=$ANDYPIP_OUT_DEFAULTED)"
META_KV+=("andypip_out=$ANDYPIP_ROM_OUT_USED" "andypip_out_defaulted=$ANDYPIP_OUT_DEFAULTED")
if [ "$ANDYPIP_OUT_DEFAULTED" -eq 1 ]; then
  record PASS preflightRomOut "ANDYPIP_OUT unset; default rom out lacks emulator/image/adb; using prebuilt $ANDYPIP_ROM_OUT_USED"
else
  record PASS preflightRomOut "using rom-out $ANDYPIP_ROM_OUT_USED"
fi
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
for p in "$PORT" $((PORT + 1)) "$ADB_PORT" "$HOST_BRIDGE_PORT" "$RELAY_PORT" "$HOST_CDP_PORT"; do
  case "$FORBIDDEN_PORTS" in
    *" $p "*) fatal preflightIsolation "forbidden port $p (live demo 5590/5037 or parent 5582/15042 must never be used)" ;;
  esac
done
if [ "$PORT" = "$ADB_PORT" ] || [ "$PORT" = "$HOST_BRIDGE_PORT" ] || [ "$PORT" = "$RELAY_PORT" ] || [ "$PORT" = "$HOST_CDP_PORT" ] \
  || [ "$ADB_PORT" = "$HOST_BRIDGE_PORT" ] || [ "$ADB_PORT" = "$RELAY_PORT" ] || [ "$ADB_PORT" = "$HOST_CDP_PORT" ] \
  || [ "$HOST_BRIDGE_PORT" = "$RELAY_PORT" ] || [ "$HOST_BRIDGE_PORT" = "$HOST_CDP_PORT" ] || [ "$RELAY_PORT" = "$HOST_CDP_PORT" ] \
  || [ $((PORT + 1)) = "$ADB_PORT" ] || [ $((PORT + 1)) = "$HOST_BRIDGE_PORT" ] \
  || [ $((PORT + 1)) = "$RELAY_PORT" ] || [ $((PORT + 1)) = "$HOST_CDP_PORT" ]; then
  fatal preflightIsolation "ports not distinct: emulator=${PORT}/$((PORT + 1)) adb=${ADB_PORT} bridge=${HOST_BRIDGE_PORT} relay=${RELAY_PORT} cdp=${HOST_CDP_PORT}"
fi
record PASS preflightIsolation "isolated ports emulator=${PORT},$((PORT + 1)) adb=${ADB_PORT} bridge=${HOST_BRIDGE_PORT} relay=${RELAY_PORT} cdp=${HOST_CDP_PORT} avoid 5037/5582/5590/15042"

busy_ports=""
probe_errors=""
PREFLIGHT_PORT_LIST="$PORT $((PORT + 1)) $ADB_PORT $HOST_BRIDGE_PORT $HOST_CDP_PORT"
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
record PASS preflightPorts "ports ${PORT},$((PORT + 1)),${ADB_PORT},${HOST_BRIDGE_PORT},${HOST_CDP_PORT} free"

STATUS_PRE="$(rom_timeout 20 status 2>&1 || true)"
if printf '%s\n' "$STATUS_PRE" | grep -qE '^state[[:space:]]+(running|booting)'; then
  fatal preflightInstance "instance $INSTANCE already running in $STATE_DIR"
fi
record PASS preflightInstance "instance $INSTANCE stopped in isolated state $STATE_DIR"

if [ -n "$RUN_DATA_IMAGE" ]; then
  if [ ! -f "$RUN_DATA_IMAGE" ] || [ ! -s "$RUN_DATA_IMAGE" ]; then
    fatal preflightDataImage "ANDYPIP_DATA_IMAGE missing or empty: $RUN_DATA_IMAGE"
  fi
  record PASS preflightDataImage "userdata image: $RUN_DATA_IMAGE ($(stat -c %s "$RUN_DATA_IMAGE" 2>/dev/null || echo 0) bytes)"
  META_KV+=("run_data_image=$RUN_DATA_IMAGE")
fi

# ---------------------------------------------------------------- boot + install + launch
STARTED=1
T0=$SECONDS
if [ -n "$RUN_DATA_IMAGE" ]; then
  RUN_OUT="$(rom_timeout 420 run -data "$RUN_DATA_IMAGE" 2>&1)"
else
  RUN_OUT="$(rom_timeout 420 run 2>&1)"
fi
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

# Installed package metadata (version/debuggable) from dumpsys; require release 0.3.1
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
    http_post /frame "$WORK_DIR/frame-body.txt" "$WORK_DIR/frame.json" application/json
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
    http_post /frame "$WORK_DIR/frame-body.txt" "$WORK_DIR/frame-last.json" application/json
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
  http_post /command "$WORK_DIR/command-body.txt" "$WORK_DIR/command.json" application/json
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
    http_post /calibration "$WORK_DIR/calibration-body.txt" "$WORK_DIR/calibration.json" application/json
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
  # L4 staleness guard (Spatial.kt STALE_AFTER_MS=1000): refresh fixture frames right before
  # /spatial and /state.spatial so both samples fall inside the staleness window.
  if [ -f "$FIXTURE" ]; then
    while IFS= read -r state_sp_line; do
      state_sp_line="$(printf '%s' "$state_sp_line" | tr -d '\r\n[:space:]')"
      [ -z "$state_sp_line" ] && continue
      printf '%s' "$state_sp_line" > "$WORK_DIR/state-sp-fresh.txt"
      http_post /frame "$WORK_DIR/state-sp-fresh.txt" "$WORK_DIR/state-sp-fresh.json" application/json
    done < <(tail -n 8 "$FIXTURE")
  fi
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
for ((attempt = 1; attempt <= 10; attempt++)); do
  timeout 30 env \
    ANDYPIP_STATE="$STATE_DIR" ANDYPIP_INSTANCE="$INSTANCE" ANDYPIP_PORT="$PORT" ANDYPIP_ADB_PORT="$ADB_PORT" \
    "$ROM_BIN" shell 'rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; test -s /data/local/tmp/ui.xml && cat /data/local/tmp/ui.xml' 2>"$WORK_DIR/ui.err" \
    | tr -d '\r' > "$UI_FILE" || true
  if UI_DETAIL="$(validator ui "$UI_FILE" "$ROUND2_MODE")"; then
    record PASS uiDump "$UI_DETAIL"
    UI_OK=1
    break
  fi
  sleep 1.5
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


# ---------------------------------------------------------------- round-4 live surface checks
# Host fixtures (syncHost 10.0.2.2 unauth/token/origin-mismatch + mock OpenDesign provider) and
# live WebView UI interactions on the release APK: studio settings/probe/external/generate/export/
# inspector/self-improve, xxt color+pixel, bridge spatial/command/press/correlation/host-sync.
NEW_CHECK_IDS="fixtureServers fixtureSeedImage studioSettingsSave studioProbeServices studioExternalAllowlist studioGenerateMock studioExportSave xxtHandoff xxtColorFormats xxtPixelSample studioImageMeta studioInspectorLoad studioSelfImprove bridgeUiSpatial bridgeUiCommand bridgeUiPress bridgeUiCorrelation bridgeUiHostSyncUnauth bridgeUiHostSyncToken bridgeUiHostSyncMismatch"
if [ "$ROUND2_MODE" != "round2" ]; then
  for _id in $NEW_CHECK_IDS; do record SKIP "$_id" "base APK: round-4 UI/bridge surfaces absent"; done
elif [ "$UI_OK" -ne 1 ] || [ "$HEALTH_OK" -ne 1 ]; then
  for _id in $NEW_CHECK_IDS; do record SKIP "$_id" "UI/bridge unavailable for round-4 live checks"; done
else
  WM_SIZE_LIVE="$(rom_timeout 20 shell wm size 2>/dev/null | tr -d '\r' | awk -F': ' '/Physical size/ {print $2; exit}' || true)"
  SW=540; SH=960
  case "$WM_SIZE_LIVE" in
    [0-9]*x[0-9]*) SW="${WM_SIZE_LIVE%x*}"; SH="${WM_SIZE_LIVE#*x}" ;;
  esac
  UI_CX=$((SW / 2))
  UI_Y_DOWN_START=$((SH * 80 / 100))
  UI_Y_DOWN_END=$((SH * 33 / 100))
  UI_Y_UP_START=$((SH * 33 / 100))
  UI_Y_UP_END=$((SH * 80 / 100))
  DUMP="$WORK_DIR/ui-live.xml"
  # Keep the soft IME hidden on this isolated emulator so WebView resize/keyboard nodes
  # never swallow scroll swipes or taps between field edits.
  rom_timeout 20 shell 'settings put secure show_ime_with_hard_keyboard 0' >/dev/null 2>&1 || true

  FIXTURE_OK=0
  REVERSE_OK=0
  if [ ! -f "$FIXTURE_SCRIPT" ]; then
    record FAIL fixtureServers "helper missing: $FIXTURE_SCRIPT"
  else
    HOST_FIXTURE_TOKEN="r4sync$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')"
    HOST_FIXTURE_APIKEY="r4key$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')"
    HOST_FIXTURE_MARKER="r4$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')"
    FIXTURE_STATE="$WORK_DIR/fixture-state.json"
    FIXTURE_LOG_FILE="$WORK_DIR/fixture-requests.jsonl"
    rm -f "$FIXTURE_STATE" "$FIXTURE_LOG_FILE" 2>/dev/null || true
    RBAPK_FIXTURE_TOKEN="$HOST_FIXTURE_TOKEN" RBAPK_FIXTURE_APIKEY="$HOST_FIXTURE_APIKEY" \
      "$NODE_BIN" "$FIXTURE_SCRIPT" serve --state-file "$FIXTURE_STATE" --log "$FIXTURE_LOG_FILE" \
      --asset "$REPO_ROOT/app/src/main/assets/rosebuttonxxt/sample.png" --marker "$HOST_FIXTURE_MARKER" \
      > "$WORK_DIR/fixture-server.log" 2>&1 &
    HOST_FIXTURE_PID=$!
    for _i in $(seq 1 60); do
      [ -s "$FIXTURE_STATE" ] && break
      kill -0 "$HOST_FIXTURE_PID" 2>/dev/null || break
      sleep 0.1
    done
    if [ -s "$FIXTURE_STATE" ] && kill -0 "$HOST_FIXTURE_PID" 2>/dev/null; then
      UNAUTH_PORT="$(grep -o '"unauth":[0-9]*' "$FIXTURE_STATE" | head -n 1 | cut -d: -f2)"
      TOKEN_PORT="$(grep -o '"token":[0-9]*' "$FIXTURE_STATE" | head -n 1 | cut -d: -f2)"
      MISMATCH_PORT="$(grep -o '"mismatch":[0-9]*' "$FIXTURE_STATE" | head -n 1 | cut -d: -f2)"
      OPENAI_PORT="$(grep -o '"openai":[0-9]*' "$FIXTURE_STATE" | head -n 1 | cut -d: -f2)"
      PORTS_OK=1
      for _p in "$UNAUTH_PORT" "$TOKEN_PORT" "$MISMATCH_PORT" "$OPENAI_PORT"; do
        printf '%s' "$_p" | grep -Eq '^[0-9]+$' || PORTS_OK=0
      done
      if [ "$PORTS_OK" -eq 1 ]; then
        UNAUTH_MARKER="unauth-$HOST_FIXTURE_MARKER"
        TOKEN_MARKER="token-$HOST_FIXTURE_MARKER"
        MISMATCH_MARKER="mismatch-$HOST_FIXTURE_MARKER"
        UNAUTH_URL="http://10.0.2.2:${UNAUTH_PORT}"
        TOKEN_URL="http://10.0.2.2:${TOKEN_PORT}"
        MISMATCH_URL="http://10.0.2.2:${MISMATCH_PORT}"
        # adb reverse listens on the guest IPv4 loopback; 127.0.0.1 avoids ambiguous
        # localhost -> ::1 resolution on Android (intermittent 0-request probes).
        OPENAI_URL="http://127.0.0.1:${OPENAI_PORT}"
        FIXTURE_PORTS="$UNAUTH_PORT $TOKEN_PORT $MISMATCH_PORT $OPENAI_PORT"
        REVERSE_PORT="$OPENAI_PORT"
        if rom_timeout 20 adb reverse "tcp:${REVERSE_PORT}" "tcp:${REVERSE_PORT}" >/dev/null 2>&1; then
          REVERSE_ADDED=1
          REVERSE_OK=1
        fi
        FIXTURE_OK=1
        record PASS fixtureServers "ephemeral loopback fixtures: unauth=${UNAUTH_PORT} token=${TOKEN_PORT} mismatch=${MISMATCH_PORT} openai=${OPENAI_PORT}; adb reverse tcp:${OPENAI_PORT}=${REVERSE_OK}"
        META_KV+=("fixtures.unauth_port=$UNAUTH_PORT" "fixtures.token_port=$TOKEN_PORT" "fixtures.mismatch_port=$MISMATCH_PORT" "fixtures.openai_port=$OPENAI_PORT" "fixtures.adb_reverse=$REVERSE_OK")
      else
        record FAIL fixtureServers "fixture descriptor missing ports: $(cat "$FIXTURE_STATE" 2>/dev/null | tr '\n' ' ' | cut -c1-160)"
      fi
    else
      record FAIL fixtureServers "fixture server did not start: $(tail -n 2 "$WORK_DIR/fixture-server.log" 2>/dev/null | tr '\n' ' ' | cut -c1-160)"
    fi
  fi

  # Seed a synthetic app-private generated image (image.png + valid provenance sidecar) so the
  # release studio inspector can list, load and show openDesignImageMeta without a paid call.
  FIXTURE_SHA=""
  SEED_OK=0
  if [ "$FIXTURE_OK" -eq 1 ]; then
    SEED_OUT="$("$NODE_BIN" "$FIXTURE_SCRIPT" fixture --image "$REPO_ROOT/app/src/main/assets/rosebuttonxxt/sample.png" --outdir "$WORK_DIR/seed" --id r4fixture --prompt "r4 seeded generated fixture" 2>&1 || true)"
    FIXTURE_SHA="$(printf '%s' "$SEED_OUT" | sed -n 's/.*sha256=\([0-9a-f]\{64\}\).*/\1/p')"
    APP_UID="$(rom_timeout 20 shell 'stat -c %u /data/data/dev.rosebutton.apk' 2>/dev/null | tr -d '\r\n ' || true)"
    APP_GID="$(rom_timeout 20 shell 'stat -c %g /data/data/dev.rosebutton.apk' 2>/dev/null | tr -d '\r\n ' || true)"
    if [ "${#FIXTURE_SHA}" -eq 64 ] && printf '%s' "$APP_UID" | grep -Eq '^[0-9]+$' && printf '%s' "$APP_GID" | grep -Eq '^[0-9]+$'; then
      rom_timeout 20 shell 'rm -rf /data/local/tmp/r4seed' >/dev/null 2>&1 || true
      if rom_timeout 30 adb push "$WORK_DIR/seed/r4fixture" /data/local/tmp/r4seed >/dev/null 2>&1 \
        && rom_timeout 30 shell "su -c 'mkdir -p /data/data/dev.rosebutton.apk/files/generated/r4fixture && cp /data/local/tmp/r4seed/image.png /data/local/tmp/r4seed/image.png.generation.json /data/data/dev.rosebutton.apk/files/generated/r4fixture/ && chown -R ${APP_UID}:${APP_GID} /data/data/dev.rosebutton.apk/files/generated && chmod 755 /data/data/dev.rosebutton.apk/files/generated && chmod 700 /data/data/dev.rosebutton.apk/files/generated/r4fixture && chmod 600 /data/data/dev.rosebutton.apk/files/generated/r4fixture/image.png /data/data/dev.rosebutton.apk/files/generated/r4fixture/image.png.generation.json && rm -rf /data/local/tmp/r4seed'" >/dev/null 2>&1; then
        DEV_SHA="$(rom_timeout 20 shell "su -c 'sha256sum /data/data/dev.rosebutton.apk/files/generated/r4fixture/image.png'" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)"
        if [ "$DEV_SHA" = "$FIXTURE_SHA" ]; then
          SEED_OK=1
          record PASS fixtureSeedImage "seeded generated/r4fixture image.png sha256=${FIXTURE_SHA:0:12}… uid=${APP_UID}"
        fi
      fi
    fi
    if [ "$SEED_OK" -ne 1 ]; then
      record FAIL fixtureSeedImage "seed failed (sha=${FIXTURE_SHA:-none} uid=${APP_UID:-none} out=$(printf '%s' "$SEED_OUT" | tail -n 1 | cut -c1-120))"
    fi
  else
    record SKIP fixtureSeedImage "fixture servers unavailable"
  fi

  # ---- Phase 1: studio settings save (hostRelay URL+token, OpenDesign base+key) + probe + external
  STUDIO_SETTINGS_OK=0
  if tap_tab studio "OpenDesign Generate"; then
    if [ "$FIXTURE_OK" -ne 1 ]; then
      record FAIL studioSettingsSave "fixture endpoints unavailable"
    elif ! ui_wait_studio_ready "$DUMP" 30; then
      record FAIL studioSettingsSave "studio init did not settle (catalog/model/engine not ready)"
    else
      SET_OK=1
      SET_STEP="od-base"
      ui_set_text_retry id:set-od-base "$OPENAI_URL" "$DUMP" down 42 1 3 || SET_OK=0
      [ "$SET_OK" -eq 1 ] && { SET_STEP="od-key"; ui_set_text_retry id:set-od-key "$HOST_FIXTURE_APIKEY" "$DUMP" down 10 0 3 || SET_OK=0; }
      [ "$SET_OK" -eq 1 ] && { SET_STEP="relay-url"; ui_set_text_retry id:set-relay-url "$TOKEN_URL" "$DUMP" down 10 1 3 || SET_OK=0; }
      [ "$SET_OK" -eq 1 ] && { SET_STEP="relay-token"; ui_set_text_retry id:set-relay-token "$HOST_FIXTURE_TOKEN" "$DUMP" down 10 0 3 || SET_OK=0; }
      [ "$SET_OK" -eq 1 ] && { SET_STEP="save"; ui_dismiss_ime; ui_tap_selector id:set-save "$DUMP" down 10 >/dev/null || SET_OK=0; }
      if [ "$SET_OK" -eq 1 ] && ui_poll_has "settings saved (write-only secrets cleared from the form)" "$DUMP" 12 1; then
        ui_scroll_soft "text:settings saved (write-only secrets cleared from the form)" "$DUMP" down 2 >/dev/null 2>&1 || true
        http_get_retry /settings "$WORK_DIR/settings-after-ui.json"
        SET_SETTINGS_OUT=""
        if [ "$HTTP_CODE" = "200" ] && SET_SETTINGS_OUT="$(validator fixtureSettings "$WORK_DIR/settings-after-ui.json" "$TOKEN_URL" true "$OPENAI_URL" true 2>&1)"; then
          record PASS studioSettingsSave "UI saved: $SET_SETTINGS_OUT"
          STUDIO_SETTINGS_OK=1
        else
          record FAIL studioSettingsSave "GET /settings HTTP ${HTTP_CODE}: ${SET_SETTINGS_OUT:-$(head -c 200 "$WORK_DIR/settings-after-ui.json" 2>/dev/null)}"
        fi
      else
        record FAIL studioSettingsSave "could not fill/save settings via UI at step ${SET_STEP:-?} (relay=${TOKEN_URL:-none} od=${OPENAI_URL:-none})"
      fi
    fi
  else
    record FAIL studioSettingsSave "studio tab not reachable"
  fi

  PROBE_OK=0
  if [ "$STUDIO_SETTINGS_OK" -eq 1 ]; then
    ensure_reverse || true
    if ui_tap_selector id:probe-services "$DUMP" down 14 >/dev/null && ui_poll_has "probe completed" "$DUMP" 34 1; then
      ui_scroll_soft "text:probe completed" "$DUMP" down 3 >/dev/null 2>&1 || true
      PROBE_REQ_OUT="$(validator reqlog "$FIXTURE_LOG_FILE" "role=token;path=/health;auth=match;status=200" "role=openai;pathContains=/models;auth=match;status=200" 2>&1)" || true
      if printf '%s' "$PROBE_REQ_OUT" | grep -q '^ok '; then
        record PASS studioProbeServices "$PROBE_REQ_OUT"
        PROBE_OK=1
      else
        FIXTURE_TAIL="$(tr '\n' ' ' < "$FIXTURE_LOG_FILE" 2>/dev/null | cut -c1-400 || true)"
        record FAIL studioProbeServices "request log mismatch: ${PROBE_REQ_OUT:-validator failed}; fixture_log=${FIXTURE_TAIL:-empty}"
      fi
    else
      FIXTURE_TAIL="$(tr '\n' ' ' < "$FIXTURE_LOG_FILE" 2>/dev/null | cut -c1-400 || true)"
      record FAIL studioProbeServices "probe services button/completion not observed (waited 34s; fixture_log=${FIXTURE_TAIL:-empty})"
    fi
  else
    record SKIP studioProbeServices "settings save failed; token-protected probe not configured"
  fi

  if ui_tap_selector "texteq:Open docs" "$DUMP" down 12 >/dev/null; then
    sleep 1.5
    DUMPSYS_ACT="$(rom_timeout 25 shell dumpsys activity activities 2>/dev/null | tr -d '\r' || true)"
    RESUMED_NOW="$(printf '%s\n' "$DUMPSYS_ACT" | grep -m1 -E 'ResumedActivity' || true)"
    if printf '%s' "$RESUMED_NOW" | grep -q 'dev\.rosebutton\.apk'; then
      ui_dump_to "$DUMP" || true
      if EXTERNAL_OUT="$(validator externalUi "$DUMP" docs 2>&1)"; then
        record PASS studioExternalAllowlist "$EXTERNAL_OUT (resumed app)"
      else
        record FAIL studioExternalAllowlist "$EXTERNAL_OUT"
      fi
    else
      URL_SEEN=no
      printf '%s' "$DUMPSYS_ACT" | grep -q 'open-design.ai/help/cloud-api' && URL_SEEN=yes
      if printf '%s' "$RESUMED_NOW" | grep -Eq 'webview_shell|WebViewBrowser|browser|chrome|intentresolver'; then
        record PASS studioExternalAllowlist "Open docs launched external VIEW activity: $(printf '%s' "$RESUMED_NOW" | cut -c1-140); allowlisted_url_seen=${URL_SEEN}"
      else
        record FAIL studioExternalAllowlist "unexpected resumed activity after Open docs: $(printf '%s' "$RESUMED_NOW" | cut -c1-140)"
      fi
      rom_timeout 30 shell am start -W -n "$ACTIVITY" >/dev/null 2>&1 || true
      sleep 1.5
      # Free the throwaway WebView browser process: it holds a second WebView devtools socket and
      # memory the 1 GiB low-ram guest needs for the release UI/media checks below.
      rom_timeout 20 shell am force-stop org.chromium.webview_shell >/dev/null 2>&1 || true
    fi
  else
    record FAIL studioExternalAllowlist "Open docs button not reachable in studio settings"
  fi

  # ---- Phase 2: mock-provider generation, MediaStore Save, xxt handoff
  GEN_OK=0
  ensure_reverse || REVERSE_OK=0
  if [ "$FIXTURE_OK" -ne 1 ] || [ "$REVERSE_OK" -ne 1 ]; then
    record FAIL studioGenerateMock "fixture servers/adb reverse unavailable"
  elif [ "$STUDIO_SETTINGS_OK" -ne 1 ]; then
    record SKIP studioGenerateMock "settings save failed; mock provider not configured"
  elif ! tap_tab studio "OpenDesign Generate"; then
    record FAIL studioGenerateMock "studio tab not reachable after external return"
  elif ! ui_wait_studio_ready "$DUMP" 30; then
    record FAIL studioGenerateMock "studio init did not settle (catalog/model/engine not ready)"
  else
    GEN_STEP_OK=1
    GEN_STEP="prompt"
    if ! ui_set_text_retry id:gen-prompt "r4 mock pixel verify" "$DUMP" down 14 1 3; then
      GEN_STEP_OK=0
    elif ! ui_dump_to "$DUMP" || ! validator uistarts "$DUMP" gen-prompt "r4 mock pixel verify" >/dev/null 2>&1; then
      GEN_STEP="prompt-verify"
      GEN_STEP_OK=0
    fi
    if [ "$GEN_STEP_OK" -eq 1 ]; then
      GEN_STEP="confirm"
      ui_dismiss_ime
      # WebView exposes the checkbox node with checkable=false/checked=false; the Generate button
      # becoming enabled is the observable confirmation state. Keep the target clear of the sticky
      # top bar before tapping.
      CONFIRM_OK=0
      for _cf in 1 2 3 4; do
        ui_tap_selector_center id:gen-confirm "$DUMP" down 12 >/dev/null || true
        sleep 0.5
        ui_dump_to "$DUMP" || true
        if validator uiattr "$DUMP" gen-confirm checked true >/dev/null 2>&1 \
          || validator uiattr "$DUMP" gen-generate enabled true >/dev/null 2>&1; then
          CONFIRM_OK=1
          break
        fi
        ui_tap_selector_center "text:Confirm paid generation" "$DUMP" down 12 >/dev/null || true
        sleep 0.5
        ui_dump_to "$DUMP" || true
        if validator uiattr "$DUMP" gen-confirm checked true >/dev/null 2>&1 \
          || validator uiattr "$DUMP" gen-generate enabled true >/dev/null 2>&1; then
          CONFIRM_OK=1
          break
        fi
        ui_page_up_fine
        sleep 0.3
      done
      [ "$CONFIRM_OK" -eq 1 ] || GEN_STEP_OK=0
    fi
    if [ "$GEN_STEP_OK" -eq 1 ]; then
      GEN_STEP="generate-enabled"
      GEN_READY=0
      for _t in 1 2 3 4 5 6 7 8; do
        ui_dismiss_ime
        ui_dump_to "$DUMP" || true
        if validator uiattr "$DUMP" gen-generate enabled true >/dev/null 2>&1; then GEN_READY=1; break; fi
        sleep 0.6
      done
      [ "$GEN_READY" -eq 1 ] || GEN_STEP_OK=0
    fi
    [ "$GEN_STEP_OK" -eq 1 ] && { ensure_reverse || true; }
    if [ "$GEN_STEP_OK" -eq 1 ] && ui_tap_selector_center id:gen-generate "$DUMP" down 8 >/dev/null; then
      if ui_poll_has "Task task_mock_r4 succeeded with 1 asset(s)." "$DUMP" 28 1; then
        ui_scroll_soft "text:Task task_mock_r4 succeeded" "$DUMP" down 4 >/dev/null 2>&1 || true
        ui_dump_to "$DUMP" || true
        GEN_UI_OUT="$(validator genUi "$DUMP" task_mock_r4 2>&1)" || true
        GEN_REQ_OUT="$(validator reqlog "$FIXTURE_LOG_FILE" "role=openai;method=GET;pathContains=/models;auth=match;status=200" "role=openai;method=POST;pathContains=/images/generations;auth=match;status=200" "role=openai;method=GET;pathContains=/images/tasks/task_mock_r4;auth=match;status=200" "role=openai;method=GET;path=/asset/sample.png;auth=none;status=200" 2>&1)" || true
        if printf '%s' "$GEN_UI_OUT" | grep -q '^ok ' && printf '%s' "$GEN_REQ_OUT" | grep -q '^ok '; then
          record PASS studioGenerateMock "mock provider generation: $GEN_UI_OUT; $GEN_REQ_OUT"
          GEN_OK=1
        else
          record FAIL studioGenerateMock "ui/request-log check failed: ${GEN_UI_OUT:-ui-failed}; ${GEN_REQ_OUT:-req-failed}"
        fi
      else
        GEN_ERR="$(grep -o 'Generate failed[^"<]*' "$DUMP" 2>/dev/null | head -n 1 || true)"
        record FAIL studioGenerateMock "Task task_mock_r4 succeeded not observed: ${GEN_ERR:-no error text} (mock=${OPENAI_URL})"
      fi
    else
      cp -f "$DUMP" "$EVIDENCE_DIR/emulator-ui-confirm-fail${SUFFIX}.xml" 2>/dev/null || true
      record FAIL studioGenerateMock "step ${GEN_STEP:-generate-tap} failed (prompt/confirm/generate not ready via UI)"
    fi
  fi

  EXPORT_OK=0
  if [ "$GEN_OK" -eq 1 ]; then
    if ui_tap_selector "texteq:Save" "$DUMP" down 8 >/dev/null && ui_poll_has "saved: content://media/" "$DUMP" 12 1; then
      ui_scroll_soft "text:saved: content://media/" "$DUMP" down 4 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      EXPORT_UI_OUT="$(validator exportUi "$DUMP" 2>&1)" || EXPORT_UI_OUT=""
      SDCARD_LIST="$(rom_timeout 20 shell 'ls -1 /sdcard/Pictures/rosebutton /sdcard/Download/rosebutton 2>&1' 2>/dev/null | tr -d '\r' || true)"
      if printf '%s' "$EXPORT_UI_OUT" | grep -q '^ok ' && printf '%s\n' "$SDCARD_LIST" | grep -q '^image.png$' && printf '%s\n' "$SDCARD_LIST" | grep -q '^image.png.generation.json$'; then
        record PASS studioExportSave "$EXPORT_UI_OUT; device files: $(printf '%s' "$SDCARD_LIST" | tr '\n' ' ' | cut -c1-160)"
        EXPORT_OK=1
      else
        record FAIL studioExportSave "UI=${EXPORT_UI_OUT:-fail}; device=$(printf '%s' "$SDCARD_LIST" | tr '\n' ' ' | cut -c1-160)"
      fi
    else
      record FAIL studioExportSave "Save button/result not observed"
    fi
  else
    record SKIP studioExportSave "mock generation failed"
  fi

  if [ "$GEN_OK" -eq 1 ]; then
    if ui_tap_selector "texteq:Parse in xxt" "$DUMP" up 6 >/dev/null; then
      HANDOFF_OK=0
      HANDOFF_OUT=""
      for _t in $(seq 1 16); do
        ui_dump_to "$DUMP" || continue
        if HANDOFF_OUT="$(validator xxtHandoff "$DUMP" 2>&1)"; then HANDOFF_OK=1; break; fi
        sleep 1
      done
      if [ "$HANDOFF_OK" -eq 1 ]; then
        ui_scroll_soft "text:Source: " "$DUMP" down 8 >/dev/null 2>&1 || true
        ui_dump_to "$DUMP" || true
        HANDOFF_OUT="$(validator xxtHandoff "$DUMP" 2>&1)" || HANDOFF_OK=0
      fi
      if [ "$HANDOFF_OK" -eq 1 ]; then
        record PASS xxtHandoff "$HANDOFF_OUT"
        cp -f "$DUMP" "$XXT_UI_FILE" 2>/dev/null || true
      else
        record FAIL xxtHandoff "${HANDOFF_OUT:-xxt handoff page did not show generated image source/readout}"
      fi
    else
      record FAIL xxtHandoff "Parse in xxt button not reachable"
    fi
  else
    record SKIP xxtHandoff "mock generation failed"
  fi

  # ---- Phase 2b: xxt tab color formats + pixel sample
  if tap_tab xxt "All 43 color notations"; then
    COLOR_OK=0
    if ui_tap_selector "texteq:#ff5c8a" "$DUMP" down 6 >/dev/null && ui_poll_has "rgb(255 92 138)" "$DUMP" 10 0.5; then
      ui_scroll_soft "text:rgb(255 92 138)" "$DUMP" down 5 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      COLOR_OUT="$(validator xxtColor "$DUMP" "#ff5c8a" "rgb(255 92 138)" "hsl(343.07 100% 68.04%)" "#ff8000" 2>&1)" || true
      if printf '%s' "$COLOR_OUT" | grep -q '^ok '; then
        record PASS xxtColorFormats "$COLOR_OUT"
        COLOR_OK=1
      else
        record FAIL xxtColorFormats "${COLOR_OUT:-xxtColor validator produced no output}"
      fi
    else
      record FAIL xxtColorFormats "preset #ff5c8a click/result not observed"
    fi
    if [ "$COLOR_OK" -eq 1 ]; then
      PIX_STEP_OK=1
      ui_set_text_retry id:pixel-x "50" "$DUMP" down 8 1 3 || PIX_STEP_OK=0
      [ "$PIX_STEP_OK" -eq 1 ] && { ui_set_text_retry id:pixel-y "50" "$DUMP" down 4 1 3 || PIX_STEP_OK=0; }
      [ "$PIX_STEP_OK" -eq 1 ] && { ui_dismiss_ime; ui_tap_selector id:pixel-submit "$DUMP" down 4 >/dev/null || PIX_STEP_OK=0; }
      PIX_SHOWN=0
      if [ "$PIX_STEP_OK" -eq 1 ]; then
        for _t in 1 2 3 4 5 6 7 8; do
          if ui_dump_to "$DUMP" && ui_scroll_soft "text:Sampled device pixel (50, 50)" "$DUMP" down 4 >/dev/null 2>&1; then
            PIX_SHOWN=1
            break
          fi
          sleep 0.5
        done
      fi
      if [ "$PIX_SHOWN" -eq 1 ]; then
        ui_dump_to "$DUMP" || true
        PIX_OUT="$(validator xxtPixel "$DUMP" 50 50 "230, 40, 90" "#e6285a" "rgb(230 40 90)" "#282828" 2>&1)" || PIX_OUT=""
        if printf '%s' "$PIX_OUT" | grep -q '^ok '; then
          record PASS xxtPixelSample "$PIX_OUT"
          cp -f "$DUMP" "$XXT_UI_FILE" 2>/dev/null || true
        else
          record FAIL xxtPixelSample "${PIX_OUT:-pixel sample output mismatch}"
        fi
      else
        record FAIL xxtPixelSample "pixel sample UI did not update to (50,50)"
      fi
    else
      record SKIP xxtPixelSample "color interaction failed; xxt pixel not exercised"
    fi
  else
    record FAIL xxtColorFormats "xxt tab not reachable"
    record SKIP xxtPixelSample "xxt tab not reachable"
  fi

  # ---- Phase 3: studio inspector generated image meta/load + self-improvement
  if tap_tab studio "OpenDesign Generate"; then
    ui_wait_studio_ready "$DUMP" 30 || true
    if ui_tap_selector id:insp-generated-refresh "$DUMP" down 8 >/dev/null && ui_poll_has "r4fixture" "$DUMP" 12 1; then
      if [ "$SEED_OK" -eq 1 ]; then
        if ui_tap_selector "text:r4fixture · 200×200" "$DUMP" down 4 >/dev/null && ui_poll_has "Source: r4fixture" "$DUMP" 8 0.6; then
          ui_scroll_soft "text:Source: r4fixture" "$DUMP" down 3 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          LOAD_OUT="$(validator inspectorSource "$DUMP" r4fixture 2>&1)" || LOAD_OUT=""
          if printf '%s' "$LOAD_OUT" | grep -q '^ok '; then
            record PASS studioInspectorLoad "$LOAD_OUT"
          else
            record FAIL studioInspectorLoad "${LOAD_OUT:-inspector source did not update}"
          fi
        else
          record FAIL studioInspectorLoad "generated item load did not update inspector source"
        fi
        if ui_tap_selector "text:metadata · r4fixture" "$DUMP" up 6 >/dev/null && ui_poll_has "openDesignImageMeta() JSON" "$DUMP" 8 0.6; then
          ui_scroll_soft "text:openDesignImageMeta() JSON" "$DUMP" down 3 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          META_OUT="$(validator imageMetaUi "$DUMP" "$FIXTURE_SHA" 2>&1)" || META_OUT=""
          if printf '%s' "$META_OUT" | grep -q '^ok '; then
            record PASS studioImageMeta "$META_OUT"
          else
            record FAIL studioImageMeta "${META_OUT:-image metadata output mismatch}"
          fi
        else
          record FAIL studioImageMeta "metadata button/result not observed for r4fixture"
        fi
      else
        record SKIP studioInspectorLoad "seeded image r4fixture unavailable"
        record SKIP studioImageMeta "seeded image r4fixture unavailable"
      fi
    else
      record FAIL studioInspectorLoad "List generated images button/result not observed"
      record SKIP studioImageMeta "generated list unavailable"
    fi

    SI_OK=0
    if ui_scroll_to id:si-run "$DUMP" down 28 >/dev/null 2>&1; then
      SI_READY=0
      for _t in 1 2 3 4 5 6 7 8; do
        ui_dump_to "$DUMP" || continue
        if validator uiattr "$DUMP" si-run enabled true >/dev/null 2>&1; then SI_READY=1; break; fi
        sleep 0.6
      done
      if [ "$SI_READY" -eq 1 ] && ui_tap_selector id:si-run "$DUMP" down 3 >/dev/null; then
        SI_DONE=0
        for _t in $(seq 1 48); do
          if ui_dump_to "$DUMP" && validator uihas "$DUMP" "Self-improvement finished:" >/dev/null 2>&1; then SI_DONE=1; break; fi
          if ui_dump_to "$DUMP" && validator uihas "$DUMP" "Self-improvement failed closed" >/dev/null 2>&1; then break; fi
          sleep 1.1
        done
        if [ "$SI_DONE" -eq 1 ]; then
          ui_scroll_soft "text:Self-improvement finished:" "$DUMP" down 3 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          SI_UI_OUT="$(validator selfImproveUi "$DUMP" 2>&1)" || SI_UI_OUT=""
          http_get_retry /self-improve "$WORK_DIR/self-improve-after-ui.json"
          SI_HIST_OUT=""
          if [ "$HTTP_CODE" = "200" ] && SI_HIST_OUT="$(validator improveHist "$WORK_DIR/self-improve-after-ui.json" 1 2>&1)"; then
            if printf '%s' "$SI_UI_OUT" | grep -q '^ok ' && printf '%s' "$SI_HIST_OUT" | grep -q '^ok '; then
              record PASS studioSelfImprove "$SI_UI_OUT; native history: $SI_HIST_OUT"
              SI_OK=1
              cp -f "$DUMP" "$STUDIO_ACTIONS_UI_FILE" 2>/dev/null || true
            else
              record FAIL studioSelfImprove "ui=${SI_UI_OUT:-fail} history=${SI_HIST_OUT:-fail}"
            fi
          else
            record FAIL studioSelfImprove "UI summary present but HTTP /self-improve failed (HTTP ${HTTP_CODE}; curl: $(tail -n 1 "$WORK_DIR/curl.err" 2>/dev/null)): ${SI_HIST_OUT:-}"
          fi
        else
          SI_ERR="$(grep -o 'Self-improvement failed closed[^"<]*' "$DUMP" 2>/dev/null | head -n 1 || true)"
          record FAIL studioSelfImprove "self-improvement did not finish within poll window (${SI_ERR:-no failure text})"
        fi
      else
        record FAIL studioSelfImprove "si-run button disabled/not tappable (engine not loaded)"
      fi
    else
      record FAIL studioSelfImprove "si-run section not reachable by scrolling"
    fi
    [ -s "$DUMP" ] && cp -f "$DUMP" "$STUDIO_ACTIONS_UI_FILE" 2>/dev/null || true
  else
    record SKIP studioInspectorLoad "studio tab not reachable"
    record SKIP studioImageMeta "studio tab not reachable"
    record FAIL studioSelfImprove "studio tab not reachable"
  fi

  # ---- Phase 4: bridge tab spatial window probe, command console, press resolve, correlation, host sync
  if tap_tab bridge "Host sync"; then
    ui_wait_bridge_ready "$DUMP" 20 || true
    # spatial window probe (L4 Spatial.kt STALE_AFTER_MS=1000 rejects samples older than 1 s,
    # so re-post fresh fixture frames immediately before tapping the probe).
    # The bridge page scroll state is racy (ui_wait_bridge_ready can pass before the spatial panel
    # is laid out, or the page may already be scrolled past it): locate spatial-window with both
    # scroll directions, set 350, and verify the field text before continuing.
    SP_WIN_OK=0
    for _sw_try in 1 2 3 4 5 6; do
      ui_dismiss_ime
      ui_dump_to "$DUMP" || true
      if ui_scroll_to id:spatial-window "$DUMP" down 26 >/dev/null 2>&1 || ui_scroll_to id:spatial-window "$DUMP" up 30 >/dev/null 2>&1; then
        cp -f "$DUMP" "$WORK_DIR/sp-window-pre.xml" 2>/dev/null || true
        if ui_set_text_retry id:spatial-window "350" "$DUMP" down 26 1 3 \
          && ui_dump_to "$DUMP" \
          && validator uistarts "$DUMP" spatial-window "350" >/dev/null 2>&1; then
          SP_WIN_OK=1
          break
        fi
      fi
      sleep 0.4
    done
    if [ "$SP_WIN_OK" -eq 1 ]; then
      # Turn off the 10 Hz live poll (searching a fresh bridge page where it defaults to checked):
      # refreshSpatial() returns early while store.spatialInFlight, which can swallow the probe click.
      if ui_scroll_soft id:spatial-live "$DUMP" down 2 >/dev/null 2>&1 || ui_scroll_soft id:spatial-live "$DUMP" up 4 >/dev/null 2>&1; then
        if ! validator uiattr "$DUMP" spatial-live checked false >/dev/null 2>&1; then
          ui_tap_selector_center id:spatial-live "$DUMP" down 2 >/dev/null 2>&1 || true
          sleep 0.3
        fi
      fi
      SP_TAPPED=0
      SP_FRAMES=0
      if ui_scroll_to id:spatial-probe "$DUMP" down 6 >/dev/null 2>&1 || ui_scroll_to id:spatial-probe "$DUMP" up 10 >/dev/null 2>&1; then
        SP_RECT="$(validator uirect "$DUMP" id:spatial-probe strict 2>/dev/null || true)"
        SP_CX="$(printf '%s' "$SP_RECT" | awk '{print $1}')"
        SP_CY="$(printf '%s' "$SP_RECT" | awk '{print $2}')"
        if printf '%s' "$SP_CX" | grep -Eq '^[0-9]+$' && printf '%s' "$SP_CY" | grep -Eq '^[0-9]+$'; then
          # Keep feeding fresh reports in a background loop while the probe runs: posting a batch
          # then tapping can exceed Spatial.STALE_AFTER_MS (1000 ms) under emulator adb latency,
          # which returns E_STALE/E_NO_DATA (and no window_ms badge).
          : > "$WORK_DIR/sp-feed-count"
          (
            for _feed in 1 2 3 4 5 6 7 8 9 10 11 12; do
              while IFS= read -r sp_line; do
                sp_line="$(printf '%s' "$sp_line" | tr -d '\r\n[:space:]')"
                [ -z "$sp_line" ] && continue
                printf '%s' "$sp_line" > "$WORK_DIR/sp-feed-body.txt"
                http_post /frame "$WORK_DIR/sp-feed-body.txt" "$WORK_DIR/sp-feed.json" application/json
                [ "$HTTP_CODE" = "200" ] && printf '.' >> "$WORK_DIR/sp-feed-count"
              done < <(tail -n 6 "$FIXTURE" 2>/dev/null | sed '/^[[:space:]]*$/d')
            done
          ) &
          SP_FEED_PID=$!
          sleep 0.15
          rom_timeout 20 shell input tap "$SP_CX" "$SP_CY" >/dev/null 2>&1 || true
          sleep 0.3
          kill "$SP_FEED_PID" 2>/dev/null || true
          wait "$SP_FEED_PID" 2>/dev/null || true
          SP_FRAMES="$(wc -c < "$WORK_DIR/sp-feed-count" 2>/dev/null | tr -d '[:space:]')"
          [ -n "$SP_FRAMES" ] || SP_FRAMES=0
          SP_TAPPED=1
        fi
      fi
      # spatial-output sits BELOW spatial-probe (web/bridge/index.html:411-417), so after tapping
      # scroll down to reveal the output panel before polling for the window_ms: 350 badge.
      SP_OK=0
      if [ "$SP_TAPPED" -eq 1 ]; then
        for _sp_try in 1 2 3 4 5 6 7 8; do
          sleep 0.35
          ui_dump_to "$DUMP" || true
          if validator uihas "$DUMP" "window_ms: 350" >/dev/null 2>&1; then SP_OK=1; break; fi
          ui_scroll_soft id:spatial-output "$DUMP" down 3 >/dev/null 2>&1 \
            || ui_scroll_soft id:spatial-output "$DUMP" up 3 >/dev/null 2>&1 \
            || ui_scroll_soft "text:window_ms:" "$DUMP" down 2 >/dev/null 2>&1 \
            || ui_scroll_soft "text:window_ms:" "$DUMP" up 2 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          if validator uihas "$DUMP" "window_ms: 350" >/dev/null 2>&1; then SP_OK=1; break; fi
        done
      fi
      if [ "$SP_OK" -eq 1 ]; then
        # The dump that matched window_ms: 350 already has the spatial panel visible; do NOT
        # scroll with a selector containing a colon in the value (selector parsing splits on the
        # first colon, so "text:window_ms: 350" never matches and would scroll past the panel into
        # the profile/command sections, breaking both this validation and the following press check).
        if ! grep -q 'resource-id="spatial-output"' "$DUMP" 2>/dev/null; then
          ui_scroll_soft id:spatial-output "$DUMP" down 2 >/dev/null 2>&1 || ui_scroll_soft id:spatial-output "$DUMP" up 2 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
        fi
        SP_OUT="$(validator bridgeSpatial "$DUMP" 350 2>&1 || true)"
        if ! printf '%s' "$SP_OUT" | grep -q '^ok ' && printf '%s' "$SP_OUT" | grep -q 'missing tilt'; then
          # Badge row wrapped: nudge up slightly until the first (tilt) badge is visible too.
          ui_scroll_soft "text:flat" "$DUMP" down 2 >/dev/null 2>&1 || ui_scroll_soft "text:flat" "$DUMP" up 2 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          SP_OUT="$(validator bridgeSpatial "$DUMP" 350 2>&1 || true)"
        fi
        if printf '%s' "$SP_OUT" | grep -q '^ok '; then
          record PASS bridgeUiSpatial "$SP_OUT (fresh /frame posts=${SP_FRAMES})"
        else
          record FAIL bridgeUiSpatial "${SP_OUT:-spatial output invalid} (fresh /frame posts=${SP_FRAMES})"
        fi
      elif [ "$SP_TAPPED" -eq 1 ]; then
        record FAIL bridgeUiSpatial "spatial output did not show window_ms: 350 (fresh /frame posts=${SP_FRAMES})"
      else
        record FAIL bridgeUiSpatial "spatial-probe button not reachable"
      fi
    else
      _sp_fail_nodes="$(grep -o '<node' "$DUMP" 2>/dev/null | wc -l | tr -d '[:space:]')"
      _sp_fail_has="$(validator uihas "$DUMP" "Spatial" "windowMs" 2>&1 | head -c 60 || true)"
      cp -f "$DUMP" "$EVIDENCE_DIR/emulator-ui-bridge-spatial-fail${SUFFIX}.xml" 2>/dev/null || true
      record FAIL bridgeUiSpatial "spatial-window input not reachable after 6 scroll tries (nodes=${_sp_fail_nodes:-0}; ${_sp_fail_has:-no spatial text})"
    fi

    # press resolution: arm with press, then switch to release and fire short action through the UI.
    # The press-output card is often clipped at the viewport edge; scroll to its summary before
    # validating, and never retap an already-armed press (a second press after 750 ms fires the
    # long action, leaving the release with no action).
    if ui_scroll_to id:press-run "$DUMP" down 30 >/dev/null 2>&1 || ui_scroll_to id:press-run "$DUMP" up 40 >/dev/null 2>&1; then
      ARM_OK=0
      RELEASE_OK=0
      ACTION_OK=0
      PRESS_REL_DUMP="$WORK_DIR/press-release.xml"
      : > "$PRESS_REL_DUMP"
      # Arm once with event=press. Never retap press-run after a press output is present
      # (a second press after 750 ms fires the long action, leaving the release with no action).
      ui_dump_to "$DUMP" || true
      if ! validator uiattr "$DUMP" press-event text press >/dev/null 2>&1; then
        ui_select_option press-event press "$DUMP" >/dev/null 2>&1 || true
        sleep 0.4
      fi
      if ! validator uiattr "$DUMP" press-control text cross >/dev/null 2>&1; then
        ui_set_text_retry id:press-control cross "$DUMP" down 6 1 2 >/dev/null 2>&1 || true
      fi
      ui_dump_to "$DUMP" || true
      if validator pressOut "$DUMP" press >/dev/null 2>&1; then
        ARM_OK=1
      elif validator pressState "$DUMP" 2>&1 | grep -q '^ok present '; then
        # A press-output card is already rendered: never retap while event=press.
        cp -f "$DUMP" "$WORK_DIR/press-arm.xml" 2>/dev/null || true
      else
        # Arm deterministically: ensure event=press, resolve press-run bounds right before the
        # tap, poll pressState; retry the arm once only if no press-output card rendered after
        # ~2s (after first checking the card is not merely scrolled out of the dump). Never
        # retap once a press is present.
        for _arm_try in 1 2; do
          ui_dismiss_ime
          ui_dump_to "$DUMP" || true
          if ! validator uiattr "$DUMP" press-event text press >/dev/null 2>&1; then
            ui_select_option press-event press "$DUMP" >/dev/null 2>&1 || true
            sleep 0.35
          fi
          if ! validator uiattr "$DUMP" press-control text cross >/dev/null 2>&1; then
            ui_set_text_retry id:press-control cross "$DUMP" down 6 1 2 >/dev/null 2>&1 || true
          fi
          ui_tap_selector_center id:press-run "$DUMP" down 10 >/dev/null 2>&1 || true
          PRESS_STATE=""
          for _w in 1 2 3 4 5; do
            sleep 0.45
            ui_dump_to "$DUMP" || true
            PRESS_STATE="$(validator pressState "$DUMP" 2>&1 || true)"
            if printf '%s' "$PRESS_STATE" | grep -q '^ok present '; then break; fi
          done
          if printf '%s' "$PRESS_STATE" | grep -q '^ok present '; then break; fi
          ui_scroll_soft id:press-output "$DUMP" down 3 >/dev/null 2>&1 || ui_scroll_soft id:press-output "$DUMP" up 3 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          PRESS_STATE="$(validator pressState "$DUMP" 2>&1 || true)"
          if printf '%s' "$PRESS_STATE" | grep -q '^ok present '; then break; fi
        done
        if printf '%s' "$PRESS_STATE" | grep -q '^ok present '; then
          ui_scroll_soft "text:RAW PRESS() JSON" "$DUMP" down 4 >/dev/null 2>&1 || true
          ui_dump_to "$DUMP" || true
          cp -f "$DUMP" "$WORK_DIR/press-arm.xml" 2>/dev/null || true
          if validator pressOut "$DUMP" press >/dev/null 2>&1; then ARM_OK=1; fi
        fi
      fi
      if [ "$ARM_OK" -eq 1 ]; then
        # Switch the select to release and tap press-run exactly once. Do not edit other fields
        # or retry the tap: a second release calls press(release) with the slot already up and
        # returns action=null, clobbering the real action rendered by the first release.
        ui_dump_to "$DUMP" || true
        if ! validator uiattr "$DUMP" press-event text release >/dev/null 2>&1; then
          ui_select_option press-event release "$DUMP" >/dev/null 2>&1 || true
          sleep 0.4
        fi
        REL_SELECTED=0
        for _rel_sel in 1 2 3 4 5; do
          ui_dump_to "$DUMP" || true
          if validator uiattr "$DUMP" press-event text release >/dev/null 2>&1; then REL_SELECTED=1; break; fi
          sleep 0.4
        done
        cp -f "$DUMP" "$WORK_DIR/press-after-select.xml" 2>/dev/null || true
        # If a release output is already rendered before we tap (e.g. a select interaction
        # triggered it), validate it instead of tapping again and clobbering the action.
        PRE_RELEASE=0
        if printf '%s' "$(validator pressState "$DUMP" 2>&1 || true)" | grep -q 'event=release'; then
          PRE_RELEASE=1
          cp -f "$DUMP" "$PRESS_REL_DUMP" 2>/dev/null || true
          if validator pressOut "$DUMP" release >/dev/null 2>&1; then
            RELEASE_OK=1
            ACTION_OK=1
          fi
        fi
        if [ "$REL_SELECTED" -eq 1 ] && [ "$PRE_RELEASE" -eq 0 ] && ui_tap_selector_center id:press-run "$DUMP" down 10 >/dev/null 2>&1; then
          PRESS_STATE=""
          for _rel in 1 2 3 4 5 6 7 8; do
            sleep 0.5
            ui_dump_to "$DUMP" || true
            PRESS_STATE="$(validator pressState "$DUMP" 2>&1 || true)"
            if printf '%s' "$PRESS_STATE" | grep -q '^ok present ' && printf '%s' "$PRESS_STATE" | grep -q 'event=release'; then
              break
            fi
          done
          if printf '%s' "$PRESS_STATE" | grep -q 'event=release'; then
            ui_scroll_soft "text:RAW PRESS() JSON" "$DUMP" down 4 >/dev/null 2>&1 || true
            ui_dump_to "$DUMP" || true
            cp -f "$DUMP" "$WORK_DIR/press-after-release.xml" 2>/dev/null || true
            cp -f "$DUMP" "$PRESS_REL_DUMP" 2>/dev/null || true
            if validator pressOut "$DUMP" release >/dev/null 2>&1; then
              RELEASE_OK=1
              ACTION_OK=1
            fi
          fi
        fi
      fi
      # Never let failure evidence be an empty/ENOENT file: seed PRESS_REL_DUMP from the latest
      # relevant dump before bridgePress/pressOut run.
      if [ ! -s "$PRESS_REL_DUMP" ]; then
        if [ -s "$DUMP" ]; then cp -f "$DUMP" "$PRESS_REL_DUMP" 2>/dev/null || true
        elif [ -s "$WORK_DIR/press-after-release.xml" ]; then cp -f "$WORK_DIR/press-after-release.xml" "$PRESS_REL_DUMP" 2>/dev/null || true
        elif [ -s "$WORK_DIR/press-after-select.xml" ]; then cp -f "$WORK_DIR/press-after-select.xml" "$PRESS_REL_DUMP" 2>/dev/null || true
        elif [ -s "$WORK_DIR/press-arm.xml" ]; then cp -f "$WORK_DIR/press-arm.xml" "$PRESS_REL_DUMP" 2>/dev/null || true
        fi
      fi
      PRESS_OUT="$(validator bridgePress "$PRESS_REL_DUMP" 2>&1)" || true
      PRESS_OUT_REL="$(validator pressOut "$PRESS_REL_DUMP" release 2>&1)" || true
      if [ "$RELEASE_OK" -eq 1 ] && [ "$ACTION_OK" -eq 1 ] && printf '%s' "$PRESS_OUT" | grep -q '^ok '; then
        record PASS bridgeUiPress "release observed; ${PRESS_OUT_REL}; ${PRESS_OUT}"
      else
        cp -f "${WORK_DIR}/press-arm.xml" "$EVIDENCE_DIR/emulator-ui-press-arm${SUFFIX}.xml" 2>/dev/null || true
        cp -f "${WORK_DIR}/press-after-select.xml" "$EVIDENCE_DIR/emulator-ui-press-after-select${SUFFIX}.xml" 2>/dev/null || true
        cp -f "${WORK_DIR}/press-after-release.xml" "$EVIDENCE_DIR/emulator-ui-press-after-release${SUFFIX}.xml" 2>/dev/null || true
        cp -f "$PRESS_REL_DUMP" "$EVIDENCE_DIR/emulator-ui-press-release${SUFFIX}.xml" 2>/dev/null || true
        record FAIL bridgeUiPress "arm=${ARM_OK} release=${RELEASE_OK} action=${ACTION_OK} validator=${PRESS_OUT:-none} pressOut=${PRESS_OUT_REL:-none}"
      fi
    else
      record FAIL bridgeUiPress "press-run control not reachable by scrolling"
    fi

    # command console
    if ui_set_text_retry id:command-input "rumble 30 40 50" "$DUMP" down 12 1 3 && ui_tap_selector id:command-send "$DUMP" down 4 >/dev/null && ui_poll_has "wire_hex" "$DUMP" 8 0.5; then
      ui_scroll_soft "text:interpretation.summary" "$DUMP" down 4 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      CMD_UI_OUT="$(validator bridgeCommand "$DUMP" 2>&1)" || CMD_UI_OUT=""
      http_get_retry /state "$WORK_DIR/state-after-ui-command.json"
      MOTORS_OUT="$(validator motors "$WORK_DIR/state-after-ui-command.json" 30 40 2>&1)" || MOTORS_OUT=""
      if printf '%s' "$CMD_UI_OUT" | grep -q '^ok ' && printf '%s' "$MOTORS_OUT" | grep -q '^ok '; then
        record PASS bridgeUiCommand "$MOTORS_OUT; UI $CMD_UI_OUT"
      else
        record FAIL bridgeUiCommand "ui=${CMD_UI_OUT:-fail}; state=${MOTORS_OUT:-HTTP $HTTP_CODE}"
      fi
    else
      record FAIL bridgeUiCommand "command input/send/result not observed"
    fi

    # correlation demo + set
    if ui_tap_selector id:measure-demo "$DUMP" down 6 >/dev/null && ui_poll_has "measureDemo produced a correlation report" "$DUMP" 10 0.6; then
      ui_poll_has "setCorrelation" "$DUMP" 4 0.5 || true
      ui_scroll_soft "text:measureDemo produced a correlation report" "$DUMP" down 4 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      http_get_retry /state "$WORK_DIR/state-after-ui-corr.json"
      CORR_OUT="$(validator corrState "$WORK_DIR/state-after-ui-corr.json" 2>&1)" || CORR_OUT=""
      if printf '%s' "$CORR_OUT" | grep -q '^ok ' && validator uihas "$DUMP" "setCorrelation" >/dev/null 2>&1; then
        record PASS bridgeUiCorrelation "UI measureDemo + setCorrelation ok; $CORR_OUT"
      else
        record FAIL bridgeUiCorrelation "${CORR_OUT:-state correlation missing}; ui_set=${DUMP}"
      fi
    else
      record FAIL bridgeUiCorrelation "measure-demo button/report not observed"
    fi

    # host sync: unauth (10.0.2.2 ephemeral), token (configured origin), origin-mismatch (E_HOST 401)
    HOST_UNAUTH_OK=0
    HOST_TOKEN_OK=0
    if ui_set_text_retry id:sync-url "$UNAUTH_URL" "$DUMP" down 14 1 3; then
      if ui_tap_selector id:sync-host "$DUMP" down 4 >/dev/null && ui_poll_has "syncHost ok for ${UNAUTH_URL}" "$DUMP" 12 0.6 && ui_poll_has "host_state populated" "$DUMP" 6 0.5; then
        http_get_retry /state "$WORK_DIR/state-host-unauth.json"
        HS_OUT="$(validator hoststate "$WORK_DIR/state-host-unauth.json" "$UNAUTH_MARKER" 2>&1)" || HS_OUT=""
        RQ_OUT="$(validator reqlog "$FIXTURE_LOG_FILE" "role=unauth;path=/state;auth=none;status=200" 2>&1)" || RQ_OUT=""
        if printf '%s' "$HS_OUT" | grep -q '^ok ' && printf '%s' "$RQ_OUT" | grep -q '^ok '; then
          record PASS bridgeUiHostSyncUnauth "UI syncHost ok (${UNAUTH_URL}); $HS_OUT; $RQ_OUT"
          HOST_UNAUTH_OK=1
        else
          record FAIL bridgeUiHostSyncUnauth "state=${HS_OUT:-fail}; reqlog=${RQ_OUT:-fail}"
        fi
      else
        record FAIL bridgeUiHostSyncUnauth "UI syncHost ok/host_state populated not observed for unauth host"
      fi
    else
      record FAIL bridgeUiHostSyncUnauth "sync-url input not reachable"
    fi

    if [ "$STUDIO_SETTINGS_OK" -eq 1 ]; then
      if ui_set_text_retry id:sync-url "$TOKEN_URL" "$DUMP" down 6 1 3; then
        if ui_tap_selector id:sync-host "$DUMP" down 4 >/dev/null && ui_poll_has "syncHost ok for ${TOKEN_URL}" "$DUMP" 12 0.6 && ui_poll_has "host_state populated" "$DUMP" 6 0.5; then
          http_get_retry /state "$WORK_DIR/state-host-token.json"
          HS_OUT="$(validator hoststate "$WORK_DIR/state-host-token.json" "$TOKEN_MARKER" 2>&1)" || HS_OUT=""
          RQ_OUT="$(validator reqlog "$FIXTURE_LOG_FILE" "role=token;path=/state;auth=match;status=200" 2>&1)" || RQ_OUT=""
          if printf '%s' "$HS_OUT" | grep -q '^ok ' && printf '%s' "$RQ_OUT" | grep -q '^ok '; then
            record PASS bridgeUiHostSyncToken "UI syncHost ok (${TOKEN_URL}); $HS_OUT; $RQ_OUT"
            HOST_TOKEN_OK=1
          else
            record FAIL bridgeUiHostSyncToken "state=${HS_OUT:-fail}; reqlog=${RQ_OUT:-fail}"
          fi
        else
          record FAIL bridgeUiHostSyncToken "UI syncHost ok not observed for token-protected host"
        fi
      else
        record FAIL bridgeUiHostSyncToken "sync-url input not reachable for token URL"
      fi
    else
      record SKIP bridgeUiHostSyncToken "studio settings token not saved"
    fi

    if [ "$HOST_TOKEN_OK" -eq 1 ]; then
      if ui_set_text_retry id:sync-url "$MISMATCH_URL" "$DUMP" down 6 1 3; then
        if ui_tap_selector id:sync-host "$DUMP" down 4 >/dev/null && { ui_scroll_soft "text:host returned HTTP 401" "$DUMP" down 8 >/dev/null 2>&1 || true; ui_poll_has "host returned HTTP 401" "$DUMP" 12 0.6; }; then
          ui_scroll_soft "text:host returned HTTP 401" "$DUMP" down 3 >/dev/null 2>&1 || true
          http_get_retry /state "$WORK_DIR/state-host-mismatch.json"
          HS_OUT="$(validator hoststate "$WORK_DIR/state-host-mismatch.json" "$TOKEN_MARKER" 2>&1)" || HS_OUT=""
          RQ_OUT="$(validator reqlog "$FIXTURE_LOG_FILE" "role=mismatch;path=/state;auth=none;status=401" 2>&1)" || RQ_OUT=""
          if printf '%s' "$HS_OUT" | grep -q '^ok ' && printf '%s' "$RQ_OUT" | grep -q '^ok '; then
            record PASS bridgeUiHostSyncMismatch "E_HOST 401 without cross-origin token; host_state unchanged; $RQ_OUT"
          else
            record FAIL bridgeUiHostSyncMismatch "state=${HS_OUT:-fail}; reqlog=${RQ_OUT:-fail}"
          fi
        else
          record FAIL bridgeUiHostSyncMismatch "syncHost HTTP 401 E_HOST error not observed for cross-origin URL"
        fi
      else
        record FAIL bridgeUiHostSyncMismatch "sync-url input not reachable for mismatch URL"
      fi
    else
      record SKIP bridgeUiHostSyncMismatch "token host sync not verified"
    fi
    [ -s "$DUMP" ] && cp -f "$DUMP" "$BRIDGE_UI_FILE" 2>/dev/null || true
  else
    record FAIL bridgeUiSpatial "bridge tab not reachable"
    record FAIL bridgeUiPress "bridge tab not reachable"
    record FAIL bridgeUiCommand "bridge tab not reachable"
    record FAIL bridgeUiCorrelation "bridge tab not reachable"
    record FAIL bridgeUiHostSyncUnauth "bridge tab not reachable"
    record SKIP bridgeUiHostSyncToken "bridge tab not reachable"
    record SKIP bridgeUiHostSyncMismatch "bridge tab not reachable"
  fi

  if [ -f "$FIXTURE_LOG_FILE" ]; then
    cp -f "$FIXTURE_LOG_FILE" "$FIXTURE_LOG_EVIDENCE" 2>/dev/null || true
  fi
fi

# ---------------------------------------------------------------- round-3 direction sub-page / mock matrix / verify+export parity
DIRECTION_CHECK_IDS="directionPageNav directionUiPlan directionUiSpatial directionMockMatrix directionBudgetRefusal directionMediaVerify directionMediaParity directionExportSave directionExportHostVerify"
if [ "$ROUND2_MODE" != "round2" ]; then
  for _id in $DIRECTION_CHECK_IDS; do record SKIP "$_id" "base APK: round-3 direction/media surfaces absent"; done
elif [ "$UI_OK" -ne 1 ] || [ "$HEALTH_OK" -ne 1 ]; then
  for _id in $DIRECTION_CHECK_IDS; do record SKIP "$_id" "UI/bridge unavailable for round-3 direction checks"; done
else
  WM_SIZE_DIR="$(rom_timeout 20 shell wm size 2>/dev/null | tr -d '\r' | awk -F': ' '/Physical size/ {print $2; exit}' || true)"
  SW=540; SH=960
  case "$WM_SIZE_DIR" in
    [0-9]*x[0-9]*) SW="${WM_SIZE_DIR%x*}"; SH="${WM_SIZE_DIR#*x}" ;;
  esac
  UI_CX=$((SW / 2))
  UI_Y_DOWN_START=$((SH * 80 / 100))
  UI_Y_DOWN_END=$((SH * 33 / 100))
  UI_Y_UP_START=$((SH * 33 / 100))
  UI_Y_UP_END=$((SH * 80 / 100))
  DUMP="$WORK_DIR/ui-live.xml"

  DIRECTION_UI_OK=0
  if tap_tab studio "OpenDesign Generate"; then
    ui_wait_studio_ready "$DUMP" 30 || true
    ui_page_up
    ui_page_up
    if ui_tap_raw_selector id:studio-direction-link "$DUMP" >/dev/null; then
      if ui_poll_has "Platform plan" "$DUMP" 18 0.7; then
        ui_dump_to "$DUMP" || true
        cp -f "$DUMP" "$DIRECTION_UI_FILE" 2>/dev/null || true
        if validator uihas "$DUMP" "Platform plan" "plan-platform" >/dev/null 2>&1; then
          record PASS directionPageNav "studio Direction link opened /direction/index.html (Platform plan + plan-platform present)"
          DIRECTION_UI_OK=1
        else
          record FAIL directionPageNav "direction page loaded but Platform plan/plan-platform markers missing"
        fi
      else
        record FAIL directionPageNav "Platform plan not observed after tapping studio Direction link"
      fi
    else
      record FAIL directionPageNav "studio Direction link not reachable"
    fi
  else
    record FAIL directionPageNav "studio tab not reachable"
  fi

  if [ "$DIRECTION_UI_OK" -eq 1 ]; then
    PLAN_COVER_OK=0
    if ui_poll_has "640×360" "$DUMP" 15 0.6; then
      ui_dump_to "$DUMP" || true
      cp -f "$DUMP" "$DIRECTION_PLAN_UI_FILE" 2>/dev/null || true
      if validator uihas "$DUMP" "640×360" "clip_frame" >/dev/null 2>&1; then PLAN_COVER_OK=1; fi
    fi
    PLAN_CLIP_OK=0
    if ui_tap_selector id:role-clip "$DUMP" up 20 >/dev/null && ui_poll_has "1920×1080" "$DUMP" 12 0.6; then
      ui_dump_to "$DUMP" || true
      if validator uihas "$DUMP" "1920×1080" "magi-2" >/dev/null 2>&1; then PLAN_CLIP_OK=1; fi
    fi
    if [ "$PLAN_COVER_OK" -eq 1 ] && [ "$PLAN_CLIP_OK" -eq 1 ]; then
      record PASS directionUiPlan "pornhub cover plan 640×360 source clip_frame; role-clip plan 1920×1080 provider magi-2"
    else
      record FAIL directionUiPlan "cover_ok=${PLAN_COVER_OK} clip_ok=${PLAN_CLIP_OK}"
    fi

    SPATIAL_UI_OK=0
    if ui_tap_selector id:spatial-cell-1-1 "$DUMP" down 30 >/dev/null && ui_poll_has "spatial direction source: touch" "$DUMP" 12 0.6; then
      ui_scroll_soft "text:spatial direction source: touch" "$DUMP" down 3 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      cp -f "$DUMP" "$DIRECTION_SPATIAL_UI_FILE" 2>/dev/null || true
      if validator uihas "$DUMP" "spatial direction source: touch" "focal x" >/dev/null 2>&1; then
        SPATIAL_UI_OK=1
      fi
    fi
    if [ "$SPATIAL_UI_OK" -eq 1 ]; then
      record PASS directionUiSpatial "3×3 touch cell tap -> native directionSpatial source=touch focal/crop rendered"
    else
      record FAIL directionUiSpatial "touch cell tap or directionSpatial output not observed"
    fi
  else
    record SKIP directionUiPlan "direction page navigation failed"
    record SKIP directionUiSpatial "direction page navigation failed"
  fi

  # CDP forward for device-level native matrix / verify / export checks (uiautomator stays the
  # release UI surface; CDP only evaluates window.RosebuttonNative calls on the loaded page).
  CDP_OK=0
  DIR_APP_PID="$(rom_timeout 20 shell pidof "$PACKAGE" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)"
  DEVTOOLS_SOCK=""
  if printf '%s' "$DIR_APP_PID" | grep -Eq '^[0-9]+$'; then
    # The app's WebView socket is named for the app pid; other WebView processes (e.g. the
    # allowlist browser) can expose a second socket and must not be selected.
    if rom_timeout 20 shell "cat /proc/net/unix 2>/dev/null | grep -q 'webview_devtools_remote_${DIR_APP_PID}'" >/dev/null 2>&1; then
      DEVTOOLS_SOCK="webview_devtools_remote_${DIR_APP_PID}"
    else
      DEVTOOLS_SOCK="$(rom_timeout 20 shell "cat /proc/net/unix 2>/dev/null | grep -o 'webview_devtools_remote_[0-9]*' | head -n 1" 2>/dev/null | tr -d '\r\n ' || true)"
    fi
  fi
  if [ -n "$DEVTOOLS_SOCK" ] && [ -f "$CDP_SCRIPT" ]; then
    if rom_timeout 20 adb forward "tcp:${HOST_CDP_PORT}" "localabstract:${DEVTOOLS_SOCK}" >/dev/null 2>&1; then
      CDP_FORWARD_ADDED=1
      for _c in 1 2 3 4 5; do
        CDP_PROBE="$("$NODE_BIN" "$CDP_SCRIPT" --port "$HOST_CDP_PORT" --expr 'typeof window.RosebuttonNative === "object" ? "native-ok" : "native-missing"' --timeout-ms 6000 2>/dev/null || true)"
        if printf '%s' "$CDP_PROBE" | grep -q 'native-ok'; then CDP_OK=1; break; fi
        sleep 0.6
      done
    fi
  fi
  if [ "$CDP_OK" -ne 1 ]; then
    record FAIL webviewCdp "WebView CDP unavailable (pid=${DIR_APP_PID:-none} socket=${DEVTOOLS_SOCK:-none})"
    for _dir_cdp_id in directionMockMatrix directionBudgetRefusal directionMediaVerify directionMediaParity directionExportSave directionExportHostVerify; do
      record SKIP "$_dir_cdp_id" "WebView CDP unavailable (pid=${DIR_APP_PID:-none} socket=${DEVTOOLS_SOCK:-none})"
    done
  else
    record PASS webviewCdp "WebView CDP attached (pid=${DIR_APP_PID:-none} socket=${DEVTOOLS_SOCK:-none} port=${HOST_CDP_PORT})"
    cat > "$WORK_DIR/direction-matrix.js" <<'JS'
(async () => {
  const raw = window.RosebuttonNative;
  if (!raw) return { ok: false, error: 'no native bridge' };
  const parse = (s) => (typeof s === 'string' ? JSON.parse(s) : s);
  const cat = parse(raw.openDesignCatalog(false));
  const models = (cat && cat.models) || [];
  const byKind = {};
  for (const m of models) { if (m && m.kind && !byKind[m.kind]) byKind[m.kind] = m; }
  const kinds = Object.keys(byKind).sort();
  const dry = [];
  let videoReq = null;
  for (const kind of kinds) {
    const m = byKind[kind];
    const req = { kind, model: m.id, prompt: 'e2e matrix' };
    if (kind === 'image') {
      let pair = m.defaultPair;
      if (!pair && m.pairs) {
        const res = Object.keys(m.pairs)[0];
        const aspect = m.pairs[res] && m.pairs[res][0];
        if (res && aspect) pair = aspect + '@' + res;
      }
      if (!pair) pair = '1:1@1K';
      const parts = String(pair).split('@');
      req.output = { aspect_ratio: parts[0], resolution: parts[1] };
    } else if (kind === 'video') {
      req.ratio = (m.ratios && m.ratios[0]) || '16:9';
      req.resolution = (m.resolutions && m.resolutions[0]) || '720p';
      req.duration = (m.durations && m.durations[0]) || 5;
      videoReq = Object.assign({}, req, { confirm: true });
    } else if (kind === 'audio_speech') {
      req.voice = (m.voices && m.voices[0]) || 'alloy';
    } else if (kind === '3d_generations' || kind === 'world_generations') {
      req.operation = (m.operations && m.operations[0]) || 'text_to_model';
    }
    const r = parse(raw.openDesignDryRun(JSON.stringify(req)));
    dry.push({ kind, model: m.id, ok: r && r.ok === true, dryRun: r && r.dryRun === true, route: r && r.route || null, code: r && r.code || null });
  }
  const beforeBudget = parse(raw.openDesignBudget());
  parse(raw.openDesignSaveBudget(JSON.stringify({ budget_usd: 0 })));
  const noBudget = videoReq ? parse(raw.openDesignSubmit(JSON.stringify(videoReq))) : { ok: false, code: 'no_video_model' };
  parse(raw.openDesignSaveBudget(JSON.stringify({ budget_usd: 0.000001 })));
  const exceeded = videoReq ? parse(raw.openDesignSubmit(JSON.stringify(videoReq))) : { ok: false, code: 'no_video_model' };
  parse(raw.openDesignSaveBudget(JSON.stringify({ budget_usd: 0 })));
  const afterBudget = parse(raw.openDesignBudget());
  return { ok: true, kinds, dry, videoReq, noBudget, exceeded, beforeBudget, afterBudget };
})()
JS
    POSTS_BEFORE="$(grep -c '"method":"POST"' "$FIXTURE_LOG_FILE" 2>/dev/null || true)"
    [ -n "$POSTS_BEFORE" ] || POSTS_BEFORE=0
    if "$NODE_BIN" "$CDP_SCRIPT" --port "$HOST_CDP_PORT" --expr-file "$WORK_DIR/direction-matrix.js" --timeout-ms 20000 > "$WORK_DIR/direction-matrix-result.json" 2>"$WORK_DIR/cdp-matrix.err"; then
      POSTS_AFTER="$(grep -c '"method":"POST"' "$FIXTURE_LOG_FILE" 2>/dev/null || true)"
      [ -n "$POSTS_AFTER" ] || POSTS_AFTER=0
      "$NODE_BIN" -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));j.posts_before=Number(process.argv[2]);j.posts_after=Number(process.argv[3]);fs.writeFileSync(process.argv[4],JSON.stringify(j));' "$WORK_DIR/direction-matrix-result.json" "$POSTS_BEFORE" "$POSTS_AFTER" "$DIRECTION_MATRIX_FILE" 2>/dev/null || true
      DRY_OUT="$(validator directionMatrixDry "$DIRECTION_MATRIX_FILE" 2>&1)" || true
      if printf '%s' "$DRY_OUT" | grep -q '^ok '; then
        record PASS directionMockMatrix "$DRY_OUT"
      else
        record FAIL directionMockMatrix "${DRY_OUT:-validator failed}"
      fi
      BUD_OUT="$(validator directionMatrixBudget "$DIRECTION_MATRIX_FILE" 2>&1)" || true
      if printf '%s' "$BUD_OUT" | grep -q '^ok ' && [ "$POSTS_BEFORE" = "$POSTS_AFTER" ]; then
        record PASS directionBudgetRefusal "$BUD_OUT; loopback POSTs unchanged=${POSTS_AFTER}"
      else
        record FAIL directionBudgetRefusal "${BUD_OUT:-validator failed}; posts ${POSTS_BEFORE}->${POSTS_AFTER}"
      fi
    else
      record FAIL directionMockMatrix "CDP matrix evaluation failed: $(tail -n 2 "$WORK_DIR/cdp-matrix.err" 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
      record FAIL directionBudgetRefusal "CDP matrix evaluation failed"
    fi

    if [ -f "$EMEDIA_SCRIPT" ] && "$NODE_BIN" "$EMEDIA_SCRIPT" --outdir "$WORK_DIR/emedia" > "$WORK_DIR/emedia-summary.json" 2>"$WORK_DIR/emedia.err"; then
      CLIP_SHA="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).clip.sha256)' "$WORK_DIR/emedia-summary.json" 2>/dev/null || true)"
      AUDIO_SHA="$("$NODE_BIN" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).audio.sha256)' "$WORK_DIR/emedia-summary.json" 2>/dev/null || true)"
      if [ -z "${APP_UID:-}" ] || ! printf '%s' "$APP_UID" | grep -Eq '^[0-9]+$'; then
        APP_UID="$(rom_timeout 20 shell 'stat -c %u /data/data/dev.rosebutton.apk' 2>/dev/null | tr -d '\r\n ' || true)"
        APP_GID="$(rom_timeout 20 shell 'stat -c %g /data/data/dev.rosebutton.apk' 2>/dev/null | tr -d '\r\n ' || true)"
      fi
      SEED_OK=0
      if printf '%s' "$APP_UID" | grep -Eq '^[0-9]+$' && printf '%s' "$APP_GID" | grep -Eq '^[0-9]+$'; then
        rom_timeout 20 shell 'rm -rf /data/local/tmp/e2eseed && mkdir -p /data/local/tmp/e2eseed/clip /data/local/tmp/e2eseed/audio' >/dev/null 2>&1 || true
        if rom_timeout 30 adb push "$WORK_DIR/emedia/clip/video.mp4" /data/local/tmp/e2eseed/clip/ >/dev/null 2>&1 \
          && rom_timeout 30 adb push "$WORK_DIR/emedia/clip/video.mp4.generation.json" /data/local/tmp/e2eseed/clip/ >/dev/null 2>&1 \
          && rom_timeout 30 adb push "$WORK_DIR/emedia/audio/audio.wav" /data/local/tmp/e2eseed/audio/ >/dev/null 2>&1 \
          && rom_timeout 30 adb push "$WORK_DIR/emedia/audio/audio.wav.generation.json" /data/local/tmp/e2eseed/audio/ >/dev/null 2>&1 \
          && rom_timeout 30 shell "su -c 'mkdir -p /data/data/dev.rosebutton.apk/files/generated/e2eclip /data/data/dev.rosebutton.apk/files/generated/e2eaudio && cp /data/local/tmp/e2eseed/clip/* /data/data/dev.rosebutton.apk/files/generated/e2eclip/ && cp /data/local/tmp/e2eseed/audio/* /data/data/dev.rosebutton.apk/files/generated/e2eaudio/ && chown -R ${APP_UID}:${APP_GID} /data/data/dev.rosebutton.apk/files/generated && chmod 755 /data/data/dev.rosebutton.apk/files/generated && chmod 700 /data/data/dev.rosebutton.apk/files/generated/e2eclip /data/data/dev.rosebutton.apk/files/generated/e2eaudio && chmod 600 /data/data/dev.rosebutton.apk/files/generated/e2eclip/* /data/data/dev.rosebutton.apk/files/generated/e2eaudio/* && rm -rf /data/local/tmp/e2eseed'" >/dev/null 2>&1; then
          DEV_CLIP_SHA="$(rom_timeout 20 shell "su -c 'sha256sum /data/data/dev.rosebutton.apk/files/generated/e2eclip/video.mp4'" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)"
          DEV_AUDIO_SHA="$(rom_timeout 20 shell "su -c 'sha256sum /data/data/dev.rosebutton.apk/files/generated/e2eaudio/audio.wav'" 2>/dev/null | tr -d '\r' | awk '{print $1}' || true)"
          if [ "$DEV_CLIP_SHA" = "$CLIP_SHA" ] && [ "$DEV_AUDIO_SHA" = "$AUDIO_SHA" ]; then SEED_OK=1; fi
        fi
      fi
      if [ "$SEED_OK" -ne 1 ]; then
        record FAIL directionMediaVerify "media fixture seed failed (clip=${CLIP_SHA:0:12}… audio=${AUDIO_SHA:0:12}… uid=${APP_UID:-none})"
        record FAIL directionMediaParity "media fixture seed failed"
        record FAIL directionExportSave "media fixture seed failed"
        record FAIL directionExportHostVerify "media fixture seed failed"
      else
        ensure_reverse || true
        cat > "$WORK_DIR/direction-verify.js" <<'JS'
(async () => {
  const raw = window.RosebuttonNative;
  if (!raw) return { ok: false, error: 'no native bridge' };
  const parse = (s) => (typeof s === 'string' ? JSON.parse(s) : s);
  const clipV = parse(raw.openDesignMediaVerify('e2eclip', 'youtube'));
  const audioV = parse(raw.openDesignMediaVerify('e2eaudio', 'spotify'));
  const clipE = parse(raw.openDesignExportMedia('e2eclip', 'save'));
  const audioE = parse(raw.openDesignExportMedia('e2eaudio', 'save'));
  return { ok: true, clipV, audioV, clipE, audioE };
})()
JS
        if "$NODE_BIN" "$CDP_SCRIPT" --port "$HOST_CDP_PORT" --expr-file "$WORK_DIR/direction-verify.js" --timeout-ms 20000 > "$DIRECTION_VERIFY_FILE" 2>"$WORK_DIR/cdp-verify.err"; then
          VERIFY_OUT="$(validator directionVerifyResult "$DIRECTION_VERIFY_FILE" "$WORK_DIR/device-clip-verdict.json" "$WORK_DIR/device-audio-verdict.json" 2>&1)" || true
          if printf '%s' "$VERIFY_OUT" | grep -q '^ok '; then
            record PASS directionMediaVerify "$VERIFY_OUT"
            VERIFY_OK=1
          else
            record FAIL directionMediaVerify "${VERIFY_OUT:-validator failed}"
            VERIFY_OK=0
          fi
        else
          record FAIL directionMediaVerify "CDP verify/export evaluation failed: $(tail -n 2 "$WORK_DIR/cdp-verify.err" 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
          VERIFY_OK=0
        fi

        YTCHAN_SRC="${YTCHAN_DIR:-/home/vgpnk/Projects/ytchan}/src"
        if [ "$VERIFY_OK" -eq 1 ] && [ -d "$YTCHAN_SRC/trndsttr_media" ] && command -v python3 >/dev/null 2>&1; then
          PYTHONPATH="$YTCHAN_SRC" PYTHONDONTWRITEBYTECODE=1 python3 -m trndsttr_media verify "$WORK_DIR/emedia/clip/video.mp4" --platform youtube --json > "$WORK_DIR/host-clip-verdict.json" 2>"$WORK_DIR/host-clip.err" || true
          PYTHONPATH="$YTCHAN_SRC" PYTHONDONTWRITEBYTECODE=1 python3 -m trndsttr_media verify "$WORK_DIR/emedia/audio/audio.wav" --platform spotify --json > "$WORK_DIR/host-audio-verdict.json" 2>"$WORK_DIR/host-audio.err" || true
          CLIP_PAR="$(validator mediaParity "$WORK_DIR/device-clip-verdict.json" "$WORK_DIR/host-clip-verdict.json" 2>&1)" || true
          AUD_PAR="$(validator mediaParity "$WORK_DIR/device-audio-verdict.json" "$WORK_DIR/host-audio-verdict.json" 2>&1)" || true
          if printf '%s' "$CLIP_PAR" | grep -q '^ok ' && printf '%s' "$AUD_PAR" | grep -q '^ok '; then
            record PASS directionMediaParity "clip: $CLIP_PAR | audio: $AUD_PAR"
          else
            record FAIL directionMediaParity "clip=${CLIP_PAR:-fail} | audio=${AUD_PAR:-fail}"
          fi
        else
          record SKIP directionMediaParity "device verdict missing or ytchan/python3 unavailable"
        fi

        # Export files to MediaStore and pull them back for host media verify parity.
        EXPORT_LIST="$(rom_timeout 20 shell 'ls -1 /sdcard/Movies/rosebutton /sdcard/Music/rosebutton /sdcard/Download/rosebutton 2>&1' 2>/dev/null | tr -d '\r' || true)"
        EXPORT_SAVE_OK=0
        if printf '%s\n' "$EXPORT_LIST" | grep -q '^video.mp4$' \
          && printf '%s\n' "$EXPORT_LIST" | grep -q '^audio.wav$' \
          && printf '%s\n' "$EXPORT_LIST" | grep -q '^video.mp4.generation.json$' \
          && printf '%s\n' "$EXPORT_LIST" | grep -q '^audio.wav.generation.json$'; then
          EXPORT_SAVE_OK=1
        fi
        if [ "$VERIFY_OK" -eq 1 ] && [ "$EXPORT_SAVE_OK" -eq 1 ]; then
          record PASS directionExportSave "MediaStore save: Movies/rosebutton/video.mp4 + Music/rosebutton/audio.wav + Download/rosebutton sidecars"
        else
          record FAIL directionExportSave "verify_ok=${VERIFY_OK} files=$(printf '%s' "$EXPORT_LIST" | tr '\n' ' ' | cut -c1-220)"
        fi

        rm -f "$WORK_DIR/exported-video.mp4" "$WORK_DIR/exported-audio.wav" 2>/dev/null || true
        rom_timeout 60 adb pull /sdcard/Movies/rosebutton/video.mp4 "$WORK_DIR/exported-video.mp4" >/dev/null 2>&1 || true
        rom_timeout 60 adb pull /sdcard/Music/rosebutton/audio.wav "$WORK_DIR/exported-audio.wav" >/dev/null 2>&1 || true
        EXP_CLIP_SHA="$(sha256sum "$WORK_DIR/exported-video.mp4" 2>/dev/null | awk '{print $1}' || true)"
        EXP_AUDIO_SHA="$(sha256sum "$WORK_DIR/exported-audio.wav" 2>/dev/null | awk '{print $1}' || true)"
        if [ "$VERIFY_OK" -eq 1 ] && [ "$EXP_CLIP_SHA" = "$CLIP_SHA" ] && [ "$EXP_AUDIO_SHA" = "$AUDIO_SHA" ] \
          && [ -d "$YTCHAN_SRC/trndsttr_media" ] && command -v python3 >/dev/null 2>&1; then
          PYTHONPATH="$YTCHAN_SRC" PYTHONDONTWRITEBYTECODE=1 python3 -m trndsttr_media verify "$WORK_DIR/exported-video.mp4" --platform youtube --json > "$WORK_DIR/host-exported-clip.json" 2>"$WORK_DIR/host-exported-clip.err" || true
          PYTHONPATH="$YTCHAN_SRC" PYTHONDONTWRITEBYTECODE=1 python3 -m trndsttr_media verify "$WORK_DIR/exported-audio.wav" --platform spotify --json > "$WORK_DIR/host-exported-audio.json" 2>"$WORK_DIR/host-exported-audio.err" || true
          CLIP_EXP_PAR="$(validator mediaParity "$WORK_DIR/device-clip-verdict.json" "$WORK_DIR/host-exported-clip.json" 2>&1)" || true
          AUD_EXP_PAR="$(validator mediaParity "$WORK_DIR/device-audio-verdict.json" "$WORK_DIR/host-exported-audio.json" 2>&1)" || true
          if printf '%s' "$CLIP_EXP_PAR" | grep -q '^ok ' && printf '%s' "$AUD_EXP_PAR" | grep -q '^ok '; then
            record PASS directionExportHostVerify "pulled exports sha match; clip: $CLIP_EXP_PAR | audio: $AUD_EXP_PAR"
          else
            record FAIL directionExportHostVerify "clip=${CLIP_EXP_PAR:-fail} | audio=${AUD_EXP_PAR:-fail}"
          fi
        else
          record FAIL directionExportHostVerify "export pull/sha failed (verify_ok=${VERIFY_OK} clip_sha=${EXP_CLIP_SHA:0:12} audio_sha=${EXP_AUDIO_SHA:0:12})"
        fi
      fi
    else
      record FAIL directionMediaVerify "emulator media fixture generation failed: $(tail -n 2 "$WORK_DIR/emedia.err" 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
      record FAIL directionMediaParity "emulator media fixture generation failed"
      record FAIL directionExportSave "emulator media fixture generation failed"
      record FAIL directionExportHostVerify "emulator media fixture generation failed"
    fi
  fi
  if [ -f "$FIXTURE_LOG_FILE" ]; then
    cp -f "$FIXTURE_LOG_FILE" "$FIXTURE_LOG_EVIDENCE" 2>/dev/null || true
  fi
fi

# ---------------------------------------------------------------- round-4 interface checks (sourced)
if [ -f "$SCRIPT_DIR/verify-emulator-round4.sh" ]; then
  # shellcheck disable=SC1091
  . "$SCRIPT_DIR/verify-emulator-round4.sh"
else
  record FAIL round4Harness "tools/verify/verify-emulator-round4.sh missing"
  for _r4_missing_id in rosebuttonBridgeConnect directionImageEditDryRun directionSelfImproveHistory directionDualsenseReplay studioShareTap studioCatalogRefreshDefaultModel; do
    record SKIP "$_r4_missing_id" "round-4 checks helper missing"
  done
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
  if [ -d "$WORK_DIR/r4" ]; then
    while IFS= read -r f; do [ -n "$f" ] && SECRET_FILES+=("$f"); done < <(find "$WORK_DIR/r4" -maxdepth 1 -type f \( -name '*.json' -o -name '*.xml' -o -name '*.txt' \) 2>/dev/null | sort)
  fi
  for f in "$LOGCAT_FILE" "$UI_FILE" "$STUDIO_UI_FILE" "$BRIDGE_UI_FILE" "$XXT_UI_FILE" "$DIRECTION_UI_FILE" "$DIRECTION_PLAN_UI_FILE" "$DIRECTION_SPATIAL_UI_FILE" "$STUDIO_ACTIONS_UI_FILE"; do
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

# ---------------------------------------------------------------- live/spatial DualSense replay (read-only)
LIVE_SCRIPT="$SCRIPT_DIR/verify-live-dualsense.mjs"
LIVE_REPLAY_DEFAULT="$REPO_ROOT/fixtures/rest.hex"
LIVE_REPLAY_FALLBACK="$REPO_ROOT/fixtures/spatial/live-50.hex"
if [ "$NO_LIVE" -eq 1 ]; then
  record SKIP liveDualsense "disabled (--no-live)"
  record SKIP spatialReplay "disabled (--no-live)"
elif [ "${RBAPK_LIVE_DUAL:-}" = "0" ]; then
  record SKIP liveDualsense "disabled (RBAPK_LIVE_DUAL=0)"
  record SKIP spatialReplay "disabled (RBAPK_LIVE_DUAL=0)"
elif [ ! -f "$LIVE_SCRIPT" ]; then
  record SKIP liveDualsense "tools/verify/verify-live-dualsense.mjs not present"
  record SKIP spatialReplay "tools/verify/verify-live-dualsense.mjs not present"
elif [ "${RBAPK_LIVE_DUAL:-}" = "1" ]; then
  if [ "$HEALTH_OK" -ne 1 ] || [ "$FORWARD_ADDED" -ne 1 ]; then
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
  record SKIP spatialReplay "not run in hidraw mode (RBAPK_LIVE_DUAL=1)"
else
  # Default / RBAPK_LIVE_DUAL=replay: relay fixture reports into the APK loopback bridge and
  # verify /state + /spatial against the independent reference. No hardware is claimed.
  LIVE_BRIDGE_OK=0
  if [ "$HEALTH_OK" -eq 1 ] && [ "$FORWARD_ADDED" -eq 1 ]; then
    # Re-assert the host forward/health if the private adb server restarted during the UI checks.
    if [ "$(port_check "$HOST_BRIDGE_PORT")" != "busy" ]; then
      for _live_fwd_try in 1 2 3 4 5; do
        rom_timeout 20 adb wait-for-device >/dev/null 2>&1 || true
        rom_timeout 20 adb forward "tcp:${HOST_BRIDGE_PORT}" "tcp:5190" >/dev/null 2>&1 || true
        [ "$(port_check "$HOST_BRIDGE_PORT")" = "busy" ] && break
        sleep 1
      done
    fi
    for _live_health_try in 1 2 3 4 5; do
      http_get /health "$WORK_DIR/live-health.json"
      if [ "$HTTP_CODE" = "200" ] && grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$WORK_DIR/live-health.json" 2>/dev/null; then
        LIVE_BRIDGE_OK=1
        break
      fi
      sleep 0.5
    done
  fi
  if [ "$LIVE_BRIDGE_OK" -ne 1 ]; then
    record SKIP spatialReplay "bridge HTTP unreachable; cannot replay fixture"
    record SKIP liveDualsense "hidraw mode not requested (set RBAPK_LIVE_DUAL=1); replay skipped (bridge HTTP unreachable)"
  else
    REPLAY_FIXTURE="$LIVE_REPLAY_DEFAULT"
    REPLAY_REL="fixtures/rest.hex"
    if [ ! -s "$REPLAY_FIXTURE" ]; then
      REPLAY_FIXTURE="$LIVE_REPLAY_FALLBACK"
      REPLAY_REL="fixtures/spatial/live-50.hex"
    fi
    if [ ! -s "$REPLAY_FIXTURE" ]; then
      record SKIP spatialReplay "replay fixture missing: fixtures/rest.hex and fixtures/spatial/live-50.hex"
      record SKIP liveDualsense "hidraw mode not requested (set RBAPK_LIVE_DUAL=1); replay skipped (replay fixture missing)"
    else
      LIVE_OUT="$("$NODE_BIN" "$LIVE_SCRIPT" --root "$REPO_ROOT" --bridge-port "$HOST_BRIDGE_PORT" --replay-hex "$REPLAY_FIXTURE" --evidence "$LIVE_EVIDENCE_FILE" 2>&1)"
      LIVE_RC=$?
      LIVE_DETAIL="$(printf '%s' "$LIVE_OUT" | tail -n 2 | tr '\n' ' ' | cut -c1-400)"
      if [ "$LIVE_RC" -eq 0 ] && [ -s "$LIVE_EVIDENCE_FILE" ] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"PASS"' "$LIVE_EVIDENCE_FILE"; then
        record PASS spatialReplay "replay $REPLAY_REL: $LIVE_DETAIL"
      else
        if [ -s "$LIVE_EVIDENCE_FILE" ]; then _replay_ev="written"; else _replay_ev="missing"; fi
        record FAIL spatialReplay "replay $REPLAY_REL: exit $LIVE_RC evidence=${_replay_ev}: $LIVE_DETAIL"
      fi
      record SKIP liveDualsense "hidraw mode not requested (set RBAPK_LIVE_DUAL=1); replay covered by spatialReplay"
    fi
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
