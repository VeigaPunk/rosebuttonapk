#!/usr/bin/env node
// Optional read-only live DualSense -> APK loopback relay verification.
// Zero dependencies, Node 24 ESM.
//
// Safety: opens hidraw read-only with O_NONBLOCK and only calls readSync; never writes to
// hidraw or the controller, never calls ioctl or feature reports, never calls /command, and
// never records controller serial/MAC/HID_UNIQ.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const DEFAULT_BRIDGE_PORT = 5190;
const DEFAULT_CAPTURE_MS = 1000;
const DEFAULT_EVIDENCE = '/fast/scratch/rbx-r4/evidence/emulator-live-dualsense.json';
const EVIDENCE_SCHEMA = 'rosebutton.verify.live-dualsense.v1';
const FLOAT_TOL = 1e-9;
const POSE_TOL_DEG = 2.0;
const RATE_MIN_HZ = 200;
const RATE_MAX_HZ = 300;
// Replay mode forwards fixture reports as fast as the host HTTP loop allows; the APK's measured
// rate is still validated, but against the host-measured forwarding cadence (±max(15 Hz, 15%))
// plus a sane 100..500 Hz band instead of the live hidraw 200..300 Hz expectation.
const REPLAY_RATE_MIN_HZ = 100;
const REPLAY_RATE_MAX_HZ = 500;
function rateWithinExpectation(rate, replayForwardHz = null) {
  if (typeof replayForwardHz === 'number' && Number.isFinite(replayForwardHz)) {
    return (
      rate >= REPLAY_RATE_MIN_HZ &&
      rate <= REPLAY_RATE_MAX_HZ &&
      Math.abs(rate - replayForwardHz) <= Math.max(15, replayForwardHz * 0.15)
    );
  }
  return rate >= RATE_MIN_HZ && rate <= RATE_MAX_HZ;
}
const MAX_CAPTURE_REPORTS = 600;
const MAX_FORWARD_REPORTS = 250;
const HTTP_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const CALIBRATION_RE = /^05[0-9a-fA-F]{80}$/;
const TEXT_RE =
  /^space \d+ Hz, \d+ reports \| pose pitch -?\d+\.\d+ roll -?\d+\.\d+ deg \| tilt .+ \| nav .+ \| sticks L .+ R .+ \| dpad .+ \| touch .+$/;
const DIRECTIONS = ['right', 'up-right', 'up', 'up-left', 'left', 'down-left', 'down', 'down-right'];
const DIRECTION_SET = new Set(['none', ...DIRECTIONS]);
const TOUCH_ZONES = [
  ['top-left', 'top', 'top-right'],
  ['left', 'center', 'right'],
  ['bottom-left', 'bottom', 'bottom-right'],
];
const ZONE_SET = new Set(TOUCH_ZONES.flat());
const TOUCH_PANEL_WIDTH = 1920;
const TOUCH_PANEL_HEIGHT = 1080;
const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

class CliError extends Error {}

function usage() {
  return `Usage: verify-live-dualsense.mjs [options]

Optional read-only live DualSense relay verification (Node 24 ESM, zero dependencies).
Captures 64-byte USB 0x01 reports from a Sony DualSense hidraw node, POSTs calibration and
reports to the APK loopback bridge, then checks /state and /spatial (text + snapshot) against
an independent reference computation.

Options:
  --root <dir>          repository root (default: resolved from script location)
  --bridge-port <n>     APK loopback bridge port at http://127.0.0.1:<n> (default: 5190)
  --hidraw <path>       hidraw device path (default: $RBAPK_HIDRAW, else sysfs discovery)
  --capture-ms <n>      hidraw capture window in milliseconds (default: 1000)
  --calibration <file>  feature 0x05 calibration hex file (default: <root>/fixtures/calibration.hex)
  --evidence <path>     evidence JSON path (default: ${DEFAULT_EVIDENCE})
  --replay-hex <file>   bypass hidraw and forward reports from a fixture hex file (read-only test mode)
  --help, -h            show this help and exit

Safety: hidraw is opened with O_RDONLY | O_NONBLOCK and only readSync is used; nothing is
written to hidraw or the controller, no ioctl/feature reports are issued, /command is never
called, and only the hidraw basename is recorded (never serial/MAC/HID_UNIQ).

Exit codes: 0 = PASS or SKIP (no DualSense hidraw device), 1 = FAIL, 2 = CLI usage error.
`;
}

function parseArgs(argv) {
  const opts = {
    root: null,
    bridgePort: null,
    hidraw: null,
    captureMs: null,
    calibration: null,
    evidence: null,
    replayHex: null,
    help: false,
  };
  const valueFlags = {
    '--root': 'root',
    '--bridge-port': 'bridgePort',
    '--hidraw': 'hidraw',
    '--capture-ms': 'captureMs',
    '--calibration': 'calibration',
    '--evidence': 'evidence',
    '--replay-hex': 'replayHex',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    const key = valueFlags[arg];
    if (key !== undefined) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new CliError(`missing value for ${arg}`);
      }
      i += 1;
      opts[key] = value;
      continue;
    }
    throw new CliError(`unknown argument: ${arg}`);
  }
  return opts;
}

function parsePositiveInt(value, flag, min, max) {
  if (!/^\d+$/.test(String(value))) throw new CliError(`${flag} requires an integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new CliError(`${flag} must be in ${min}..${max}`);
  }
  return parsed;
}

function sleepMs(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

function clip(text, max = 600) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max)}...`;
}

function discoverSonyHidraw() {
  const sysDir = '/sys/class/hidraw';
  let entries;
  try {
    entries = fs.readdirSync(sysDir);
  } catch {
    return null;
  }
  const names = entries
    .filter((name) => /^hidraw\d+$/.test(name))
    .sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)));
  for (const name of names) {
    let uevent;
    try {
      uevent = fs.readFileSync(path.join(sysDir, name, 'device', 'uevent'), 'utf8');
    } catch {
      continue;
    }
    let hidName = '';
    let hidId = '';
    for (const line of uevent.split(/\r?\n/)) {
      if (line.startsWith('HID_NAME=')) hidName = line.slice('HID_NAME='.length);
      else if (line.startsWith('HID_ID=')) hidId = line.slice('HID_ID='.length);
    }
    const nameMatch = /sony|dualsense/i.test(hidName);
    const idMatch = /0000054c:00000(?:ce6|df2)/i.test(hidId);
    if (nameMatch || idMatch) return path.join('/dev', name);
  }
  return null;
}

function captureHidraw(devicePath, captureMs) {
  let fd;
  try {
    fd = fs.openSync(devicePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch (err) {
    const code = err?.code || err?.message || String(err);
    if (code === 'ENOENT' || code === 'ENODEV' || code === 'ENXIO') {
      return { kind: 'skip', detail: 'no DualSense hidraw device' };
    }
    return { kind: 'fail', detail: `hidraw open failed (${code})` };
  }
  const reports = [];
  const buf = Buffer.allocUnsafe(128);
  const started = performance.now();
  const deadline = started + captureMs;
  let firstAt = null;
  let lastAt = null;
  let readError = null;
  try {
    while (reports.length < MAX_CAPTURE_REPORTS) {
      if (performance.now() >= deadline) break;
      let bytesRead = 0;
      try {
        bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      } catch (err) {
        const code = err?.code || err?.message || String(err);
        if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') {
          sleepMs(Math.min(2, Math.max(0, deadline - performance.now())));
          continue;
        }
        readError = code;
        break;
      }
      if (bytesRead === 64 && buf[0] === 0x01) {
        const at = performance.now();
        reports.push(Buffer.from(buf.subarray(0, 64)));
        if (firstAt === null) firstAt = at;
        lastAt = at;
      } else if (bytesRead === 0) {
        sleepMs(Math.min(2, Math.max(0, deadline - performance.now())));
      }
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // closing a read-only fd should not fail verification
    }
  }
  if (readError !== null) return { kind: 'fail', detail: `hidraw read failed (${readError})` };
  if (reports.length === 0) {
    return { kind: 'fail', detail: 'no 64-byte USB 0x01 reports captured from hidraw' };
  }
  let rateHz = null;
  if (reports.length > 1 && firstAt !== null && lastAt !== null && lastAt > firstAt) {
    rateHz = (reports.length - 1) / ((lastAt - firstAt) / 1000);
  } else {
    const elapsed = (performance.now() - started) / 1000;
    rateHz = elapsed > 0 ? reports.length / elapsed : null;
  }
  return { kind: 'ok', reports, rateHz };
}

function loadReplayReports(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const code = err?.code || err?.message || String(err);
    return { kind: 'fail', detail: `replay file unreadable (${code})` };
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { kind: 'fail', detail: 'replay file has no report lines' };
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^01[0-9a-fA-F]{126}$/.test(lines[i])) {
      return { kind: 'fail', detail: `invalid replay line ${i + 1} (expected 64-byte USB 0x01 hex)` };
    }
  }
  const reports = lines.slice(0, MAX_CAPTURE_REPORTS).map((line) => Buffer.from(line, 'hex'));
  return { kind: 'ok', reports, rateHz: null };
}

function bridgeRequest(port, method, requestPath, { body, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (body !== undefined) {
      headers['Content-Type'] = contentType ?? 'text/plain';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({ host: '127.0.0.1', port, path: requestPath, method, headers }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('bridge response exceeds 4 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, text, json });
      });
      res.on('error', reject);
    });
    req.setTimeout(HTTP_TIMEOUT_MS, () => {
      req.destroy(new Error(`timeout after ${HTTP_TIMEOUT_MS} ms`));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function loadCalibration(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const code = err?.code || err?.message || String(err);
    return { ok: false, detail: `calibration file unreadable (${code})` };
  }
  const line =
    text
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find(Boolean) ?? '';
  if (!CALIBRATION_RE.test(line)) {
    return { ok: false, detail: 'calibration first non-empty line must match /^05[0-9a-fA-F]{80}$/' };
  }
  return { ok: true, hex: line };
}
function fixed(value, digits) {
  const rounded = Number(value.toFixed(digits));
  return (Object.is(rounded, -0) ? 0 : rounded).toFixed(digits);
}

function directionOf(x, y, magnitude = Math.hypot(x, y)) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(magnitude)) return 'none';
  if (magnitude <= 0.2) return 'none';
  const sector = Math.floor((Math.atan2(y, x) + Math.PI / 8) / (Math.PI / 4) + 1e-12);
  return DIRECTIONS[((sector % 8) + 8) % 8];
}

function stickState(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { dir: 'none', magnitude: 0, x: 0, y: 0 };
  const magnitude = Math.hypot(x, y);
  return { dir: directionOf(x, y, magnitude), magnitude: Math.min(1, magnitude), x, y };
}

function dpadDirection(dpad) {
  if (dpad.up && dpad.right) return 'up-right';
  if (dpad.up && dpad.left) return 'up-left';
  if (dpad.down && dpad.right) return 'down-right';
  if (dpad.down && dpad.left) return 'down-left';
  if (dpad.up) return 'up';
  if (dpad.down) return 'down';
  if (dpad.left) return 'left';
  if (dpad.right) return 'right';
  return 'none';
}

function navDirection(dpad, left, right) {
  if (dpad !== 'none') return dpad;
  if (left.dir !== 'none') return left.dir;
  if (right.dir !== 'none') return right.dir;
  return 'none';
}

function touchInfo(slot, id, rawX, rawY) {
  const normX = rawX / TOUCH_PANEL_WIDTH;
  const normY = rawY / TOUCH_PANEL_HEIGHT;
  const cellX = Math.min(2, Math.max(0, Math.floor((rawX * 3) / TOUCH_PANEL_WIDTH)));
  const cellY = Math.min(2, Math.max(0, Math.floor((rawY * 3) / TOUCH_PANEL_HEIGHT)));
  return {
    slot,
    id,
    raw_x: rawX,
    raw_y: rawY,
    norm_x: normX,
    norm_y: normY,
    cell_x: cellX,
    cell_y: cellY,
    zone: TOUCH_ZONES[cellY][cellX],
  };
}

function computeReference(input) {
  const sticks = {
    left: stickState(input.sticks.lx, -input.sticks.ly),
    right: stickState(input.sticks.rx, -input.sticks.ry),
  };
  const dpad = dpadDirection(input.dpad);
  const nav = navDirection(dpad, sticks.left, sticks.right);
  const touches = input.touch
    .filter((entry) => entry.active !== false)
    .map((entry) => ({ slot: entry.slot, id: entry.id, x: entry.x, y: entry.y }))
    .sort((a, b) => a.slot - b.slot)
    .map((entry) => touchInfo(entry.slot, entry.id, entry.x, entry.y));
  return { nav, dpad, sticks, touches };
}

function formatSpatialText(snapshot) {
  const { pose, sticks, nav, dpad, touches } = snapshot;
  const touchText =
    touches.length === 0
      ? 'touch none'
      : `touch ${touches
          .map(
            (touch) =>
              `${touch.slot}:${touch.id}@${touch.raw_x},${touch.raw_y} norm ${fixed(touch.norm_x, 3)},${fixed(
                touch.norm_y,
                3,
              )} cell ${touch.cell_x},${touch.cell_y} ${touch.zone}`,
          )
          .join(';')}`;
  const { left, right } = sticks;
  return [
    `space ${Math.round(snapshot.rate_hz)} Hz, ${snapshot.reports} reports`,
    `pose pitch ${fixed(pose.pitch_deg, 2)} roll ${fixed(pose.roll_deg, 2)} deg`,
    `tilt ${pose.tilt}`,
    `nav ${nav}`,
    `sticks L ${left.dir} ${fixed(left.magnitude, 2)} (${fixed(left.x, 2)},${fixed(left.y, 2)}) R ${right.dir} ${fixed(
      right.magnitude,
      2,
    )} (${fixed(right.x, 2)},${fixed(right.y, 2)})`,
    `dpad ${dpad}`,
    touchText,
  ].join(' | ');
}

function closeEnough(actual, expected, tol = FLOAT_TOL) {
  return (
    typeof actual === 'number' &&
    typeof expected === 'number' &&
    Number.isFinite(actual) &&
    Number.isFinite(expected) &&
    Math.abs(actual - expected) <= tol
  );
}

function compareSpatialSnapshots(candidate, reference) {
  const diffs = [];
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return ['/state.spatial is not an object'];
  }
  const walk = (expected, actual, p) => {
    if (diffs.length >= 6) return;
    if (expected === null || typeof expected !== 'object') {
      if (typeof expected === 'number' && typeof actual === 'number') {
        if (!Number.isFinite(actual) || Math.abs(expected - actual) > FLOAT_TOL) {
          diffs.push(`${p}: /state.spatial ${actual} != /spatial ${expected}`);
        }
      } else if (expected !== actual) {
        diffs.push(`${p}: /state.spatial ${JSON.stringify(actual)} != /spatial ${JSON.stringify(expected)}`);
      }
      return;
    }
    if (actual === null || typeof actual !== 'object') {
      diffs.push(`${p}: expected object/array`);
      return;
    }
    if (Array.isArray(expected)) {
      if (!Array.isArray(actual) || actual.length !== expected.length) {
        diffs.push(`${p}: array length mismatch`);
        return;
      }
      for (let i = 0; i < expected.length; i += 1) walk(expected[i], actual[i], `${p}[${i}]`);
      return;
    }
    for (const key of Object.keys(expected)) {
      if (key === 'extensions' && !(key in actual)) continue;
      if (!(key in actual)) {
        diffs.push(`${p}.${key}: missing in /state.spatial`);
        continue;
      }
      walk(expected[key], actual[key], `${p}.${key}`);
    }
    for (const key of Object.keys(actual)) {
      if (!(key in expected) && key !== 'extensions') diffs.push(`${p}.${key}: unexpected in /state.spatial`);
    }
  };
  walk(reference, candidate, 'spatial');
  return diffs;
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { errors: ['state.input missing'], usable: false };
  }
  const errors = [];
  const sticks = input.sticks;
  if (!sticks || typeof sticks !== 'object' || Array.isArray(sticks)) {
    errors.push('state.input.sticks missing');
  } else {
    for (const key of ['lx', 'ly', 'rx', 'ry']) {
      if (!Number.isFinite(sticks[key])) errors.push(`state.input.sticks.${key} must be a finite number`);
    }
  }
  const dpad = input.dpad;
  if (!dpad || typeof dpad !== 'object' || Array.isArray(dpad)) {
    errors.push('state.input.dpad missing');
  } else {
    for (const key of ['up', 'down', 'left', 'right']) {
      if (typeof dpad[key] !== 'boolean') errors.push(`state.input.dpad.${key} must be a boolean`);
    }
  }
  if (!Array.isArray(input.touch)) {
    errors.push('state.input.touch must be an array');
  } else {
    input.touch.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push(`state.input.touch[${index}] invalid`);
        return;
      }
      if (entry.active !== undefined && typeof entry.active !== 'boolean') {
        errors.push(`state.input.touch[${index}].active must be a boolean`);
        return;
      }
      if (entry.active === false) return;
      if (!Number.isInteger(entry.slot) || entry.slot < 0) {
        errors.push(`state.input.touch[${index}].slot must be a non-negative integer`);
      }
      if (!Number.isInteger(entry.id) || entry.id < 0) {
        errors.push(`state.input.touch[${index}].id must be a non-negative integer`);
      }
      if (!Number.isFinite(entry.x)) errors.push(`state.input.touch[${index}].x must be a finite number`);
      if (!Number.isFinite(entry.y)) errors.push(`state.input.touch[${index}].y must be a finite number`);
    });
  }
  return { errors, usable: errors.length === 0 };
}

function readPhysics(state, replayForwardHz = null) {
  const physics = state?.physics;
  if (!physics || typeof physics !== 'object' || Array.isArray(physics)) {
    return { errors: ['state.physics missing'], view: null, usable: false };
  }
  const errors = [];
  const view = {
    count: Number.isInteger(physics.count) ? physics.count : null,
    rate_hz: Number.isFinite(physics.rate_hz) ? physics.rate_hz : null,
    pitch_deg: Number.isFinite(physics.pitch_deg) ? physics.pitch_deg : null,
    roll_deg: Number.isFinite(physics.roll_deg) ? physics.roll_deg : null,
    tilt: typeof physics.tilt === 'string' && physics.tilt !== '' ? physics.tilt : null,
  };
  if (view.count === null || physics.count < 0) errors.push('state.physics.count must be a non-negative integer');
  if (view.rate_hz === null) errors.push('state.physics.rate_hz must be a finite number');
  if (view.pitch_deg === null) errors.push('state.physics.pitch_deg must be a finite number');
  if (view.roll_deg === null) errors.push('state.physics.roll_deg must be a finite number');
  if (view.tilt === null) errors.push('state.physics.tilt must be a non-empty string');
  if (view.count !== null && view.count < 2) errors.push(`state.physics.count ${view.count} < 2`);
  if (view.rate_hz !== null && !rateWithinExpectation(view.rate_hz, replayForwardHz)) {
    const expect = typeof replayForwardHz === 'number' && Number.isFinite(replayForwardHz)
      ? `replay cadence ${replayForwardHz.toFixed(1)} Hz ±max(15, 15%) within ${REPLAY_RATE_MIN_HZ}..${REPLAY_RATE_MAX_HZ}`
      : `${RATE_MIN_HZ}..${RATE_MAX_HZ}`;
    errors.push(`state.physics.rate_hz ${view.rate_hz} outside ${expect} Hz`);
  }
  const usable = view.pitch_deg !== null && view.roll_deg !== null && view.tilt !== null;
  return { errors, view, usable };
}

function validateSpatialShape(spatial) {
  if (!spatial || typeof spatial !== 'object' || Array.isArray(spatial)) {
    return ['spatial is not an object'];
  }
  const errors = [];
  if (!Number.isFinite(spatial.window_ms) || spatial.window_ms <= 0) {
    errors.push('spatial.window_ms must be a positive number');
  }
  if (typeof spatial.transport !== 'string' || spatial.transport === '') {
    errors.push('spatial.transport must be a non-empty string');
  }
  if (!Number.isFinite(spatial.rate_hz) || spatial.rate_hz < 0) {
    errors.push('spatial.rate_hz must be a non-negative finite number');
  }
  if (!Number.isInteger(spatial.reports) || spatial.reports < 0) {
    errors.push('spatial.reports must be a non-negative integer');
  }
  if (!spatial.pose || typeof spatial.pose !== 'object' || Array.isArray(spatial.pose)) {
    errors.push('spatial.pose missing');
  } else {
    if (!Number.isFinite(spatial.pose.pitch_deg)) errors.push('spatial.pose.pitch_deg must be a finite number');
    if (!Number.isFinite(spatial.pose.roll_deg)) errors.push('spatial.pose.roll_deg must be a finite number');
    if (typeof spatial.pose.tilt !== 'string' || spatial.pose.tilt === '') {
      errors.push('spatial.pose.tilt must be a non-empty string');
    }
  }
  if (!DIRECTION_SET.has(spatial.nav)) errors.push(`spatial.nav invalid: ${JSON.stringify(spatial.nav)}`);
  if (!DIRECTION_SET.has(spatial.dpad)) errors.push(`spatial.dpad invalid: ${JSON.stringify(spatial.dpad)}`);
  if (!spatial.sticks || typeof spatial.sticks !== 'object' || Array.isArray(spatial.sticks)) {
    errors.push('spatial.sticks missing');
  } else {
    for (const side of ['left', 'right']) {
      const stick = spatial.sticks[side];
      if (!stick || typeof stick !== 'object' || Array.isArray(stick)) {
        errors.push(`spatial.sticks.${side} missing`);
        continue;
      }
      if (!DIRECTION_SET.has(stick.dir)) errors.push(`spatial.sticks.${side}.dir invalid: ${JSON.stringify(stick.dir)}`);
      if (!Number.isFinite(stick.magnitude) || stick.magnitude < 0) {
        errors.push(`spatial.sticks.${side}.magnitude must be a non-negative finite number`);
      }
      if (!Number.isFinite(stick.x)) errors.push(`spatial.sticks.${side}.x must be a finite number`);
      if (!Number.isFinite(stick.y)) errors.push(`spatial.sticks.${side}.y must be a finite number`);
    }
  }
  if (!Array.isArray(spatial.touches)) {
    errors.push('spatial.touches must be an array');
  } else {
    spatial.touches.forEach((touch, index) => {
      if (!touch || typeof touch !== 'object' || Array.isArray(touch)) {
        errors.push(`spatial.touches[${index}] invalid`);
        return;
      }
      if (!Number.isInteger(touch.slot) || touch.slot < 0) {
        errors.push(`spatial.touches[${index}].slot must be a non-negative integer`);
      }
      if (!Number.isInteger(touch.id) || touch.id < 0) {
        errors.push(`spatial.touches[${index}].id must be a non-negative integer`);
      }
      for (const key of ['raw_x', 'raw_y', 'norm_x', 'norm_y']) {
        if (!Number.isFinite(touch[key])) errors.push(`spatial.touches[${index}].${key} must be a finite number`);
      }
      if (!Number.isInteger(touch.cell_x) || touch.cell_x < 0 || touch.cell_x > 2) {
        errors.push(`spatial.touches[${index}].cell_x must be an integer in 0..2`);
      }
      if (!Number.isInteger(touch.cell_y) || touch.cell_y < 0 || touch.cell_y > 2) {
        errors.push(`spatial.touches[${index}].cell_y must be an integer in 0..2`);
      }
      if (!ZONE_SET.has(touch.zone)) errors.push(`spatial.touches[${index}].zone invalid: ${JSON.stringify(touch.zone)}`);
    });
  }
  return errors;
}

function compareReference(spatial, reference) {
  const errors = [];
  if (spatial.nav !== reference.nav) {
    errors.push(`spatial.nav ${JSON.stringify(spatial.nav)} != reference ${JSON.stringify(reference.nav)}`);
  }
  if (spatial.dpad !== reference.dpad) {
    errors.push(`spatial.dpad ${JSON.stringify(spatial.dpad)} != reference ${JSON.stringify(reference.dpad)}`);
  }
  for (const side of ['left', 'right']) {
    const actual = spatial.sticks[side];
    const expected = reference.sticks[side];
    if (actual.dir !== expected.dir) {
      errors.push(
        `spatial.sticks.${side}.dir ${JSON.stringify(actual.dir)} != reference ${JSON.stringify(expected.dir)}`,
      );
    }
    for (const key of ['magnitude', 'x', 'y']) {
      if (!closeEnough(actual[key], expected[key])) {
        errors.push(`spatial.sticks.${side}.${key} ${actual[key]} != reference ${expected[key]} (tol ${FLOAT_TOL})`);
      }
    }
  }
  if (spatial.touches.length !== reference.touches.length) {
    errors.push(`spatial.touches length ${spatial.touches.length} != reference ${reference.touches.length}`);
  }
  const count = Math.min(spatial.touches.length, reference.touches.length);
  for (let i = 0; i < count; i += 1) {
    const actual = spatial.touches[i];
    const expected = reference.touches[i];
    for (const key of ['slot', 'id', 'raw_x', 'raw_y', 'cell_x', 'cell_y', 'zone']) {
      if (actual[key] !== expected[key]) {
        errors.push(
          `spatial.touches[${i}].${key} ${JSON.stringify(actual[key])} != reference ${JSON.stringify(expected[key])}`,
        );
      }
    }
    for (const key of ['norm_x', 'norm_y']) {
      if (!closeEnough(actual[key], expected[key])) {
        errors.push(`spatial.touches[${i}].${key} ${actual[key]} != reference ${expected[key]} (tol ${FLOAT_TOL})`);
      }
    }
  }
  return errors;
}

function emptySpatialEvidence() {
  return {
    text: null,
    details_equal: false,
    pose_delta_deg: null,
    text_valid: false,
    reference_equal: false,
    shape_valid: false,
  };
}
function baseEvidence(source) {
  return {
    schema: EVIDENCE_SCHEMA,
    generated_at: new Date().toISOString(),
    ok: true,
    status: 'SKIP',
    detail: 'no DualSense hidraw device',
    source,
    hidraw: null,
    reports_captured: 0,
    captured_rate_hz: null,
    forwarded: 0,
    apk_physics: null,
    spatial: null,
    reference: null,
    tolerance: { float: FLOAT_TOL, pose_deg: POSE_TOL_DEG },
    failures: [],
  };
}

function finalizeEvidence(base, status, detail, overrides = {}) {
  return {
    ...base,
    ...overrides,
    schema: EVIDENCE_SCHEMA,
    generated_at: new Date().toISOString(),
    ok: status !== 'FAIL',
    status,
    detail,
    tolerance: { float: FLOAT_TOL, pose_deg: POSE_TOL_DEG },
  };
}

async function verify(options) {
  const base = baseEvidence(options.source);
  const failures = [];
  let hidraw = null;
  let reports = null;
  let capturedRateHz = null;

  if (options.replayHex) {
    const replay = loadReplayReports(options.replayHex);
    if (replay.kind !== 'ok') {
      return finalizeEvidence(base, 'FAIL', replay.detail, { failures: [replay.detail] });
    }
    reports = replay.reports;
  } else {
    const devicePath = options.hidraw || discoverSonyHidraw();
    if (!devicePath) {
      return finalizeEvidence(base, 'SKIP', 'no DualSense hidraw device');
    }
    const capture = captureHidraw(devicePath, options.captureMs);
    if (capture.kind === 'skip') {
      return finalizeEvidence(base, 'SKIP', 'no DualSense hidraw device');
    }
    if (capture.kind === 'fail') {
      const selected = path.basename(devicePath);
      return finalizeEvidence(base, 'FAIL', capture.detail, {
        hidraw: selected,
        failures: [capture.detail],
      });
    }
    hidraw = path.basename(devicePath);
    reports = capture.reports;
    capturedRateHz = capture.rateHz;
    if (reports.length < 2) {
      const detail = `captured fewer than 2 USB 0x01 reports (${reports.length})`;
      return finalizeEvidence(base, 'FAIL', detail, {
        hidraw,
        reports_captured: reports.length,
        captured_rate_hz: capturedRateHz,
        failures: [detail],
      });
    }
    if (!(capturedRateHz >= RATE_MIN_HZ && capturedRateHz <= RATE_MAX_HZ)) {
      const rateText = capturedRateHz === null ? 'null' : capturedRateHz.toFixed(1);
      const detail = `captured report rate ${rateText} Hz outside ${RATE_MIN_HZ}..${RATE_MAX_HZ} Hz`;
      return finalizeEvidence(base, 'FAIL', detail, {
        hidraw,
        reports_captured: reports.length,
        captured_rate_hz: capturedRateHz,
        failures: [detail],
      });
    }
  }

  if (!reports || reports.length < 2) {
    const detail = `captured fewer than 2 USB 0x01 reports (${reports ? reports.length : 0})`;
    return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
  }
  base.hidraw = hidraw;
  base.reports_captured = reports.length;
  base.captured_rate_hz = capturedRateHz;

  const calibration = loadCalibration(options.calibration);
  if (!calibration.ok) {
    return finalizeEvidence(base, 'FAIL', calibration.detail, { failures: [calibration.detail] });
  }

  try {
    const result = await bridgeRequest(options.bridgePort, 'POST', '/calibration', {
      body: calibration.hex,
      contentType: 'application/json',
    });
    if (result.status !== 200) {
      const detail = `POST /calibration returned HTTP ${result.status}`;
      return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
    }
    if (!result.json || result.json.ok !== true) {
      const detail = 'POST /calibration did not return {ok:true}';
      return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
    }
  } catch (err) {
    const detail = `POST /calibration failed: ${clip(err?.message || String(err), 200)}`;
    return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
  }

  const toForward = reports.slice(-MAX_FORWARD_REPORTS);
  let forwarded = 0;
  const replaySendTimes = [];
  let replayForwardRateHz = null;
  for (let i = 0; i < toForward.length; i += 1) {
    if (options.replayHex) replaySendTimes.push(Date.now());
    try {
      const result = await bridgeRequest(options.bridgePort, 'POST', '/frame', {
        body: toForward[i].toString('hex'),
        contentType: 'application/json',
      });
      if (result.status !== 200) {
        const detail = `POST /frame returned HTTP ${result.status} at report ${i + 1}/${toForward.length}`;
        base.forwarded = forwarded;
        return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
      }
      if (result.json && result.json.ok === false) {
        const code = typeof result.json.code === 'string' ? ` (${result.json.code})` : '';
        const detail = `POST /frame returned ok:false at report ${i + 1}/${toForward.length}${code}`;
        base.forwarded = forwarded;
        return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
      }
      forwarded += 1;
    } catch (err) {
      const detail = `POST /frame failed at report ${i + 1}/${toForward.length}: ${clip(
        err?.message || String(err),
        200,
      )}`;
      base.forwarded = forwarded;
      return finalizeEvidence(base, 'FAIL', detail, { failures: [detail] });
    }
  }
  base.forwarded = forwarded;
  if (options.replayHex && replaySendTimes.length >= 2) {
    const spanMs = replaySendTimes[replaySendTimes.length - 1] - replaySendTimes[0];
    if (spanMs > 0) replayForwardRateHz = ((replaySendTimes.length - 1) * 1000) / spanMs;
  }

  const stateFailures = [];
  let stateBody = null;
  try {
    const result = await bridgeRequest(options.bridgePort, 'GET', '/state');
    if (result.status !== 200) {
      stateFailures.push(`GET /state returned HTTP ${result.status}`);
    } else if (!result.json || typeof result.json !== 'object' || Array.isArray(result.json)) {
      stateFailures.push('GET /state did not return a JSON object');
    } else {
      stateBody = result.json;
    }
  } catch (err) {
    stateFailures.push(`GET /state failed: ${clip(err?.message || String(err), 200)}`);
  }

  let physicsInfo = { errors: [], view: null, usable: false };
  let inputInfo = { errors: [], usable: false };
  let reference = null;
  if (stateBody) {
    physicsInfo = readPhysics(stateBody, replayForwardRateHz);
    inputInfo = validateInput(stateBody.input);
    if (inputInfo.usable) reference = computeReference(stateBody.input);
  }

  const spatialFailures = [];
  let spatialEvidence = emptySpatialEvidence();
  let spatialResponse = null;
  let spatialFetchError = null;
  try {
    spatialResponse = await bridgeRequest(options.bridgePort, 'GET', '/spatial');
  } catch (err) {
    spatialFetchError = `GET /spatial failed: ${clip(err?.message || String(err), 200)}`;
  }

  if (spatialFetchError !== null) {
    spatialFailures.push(spatialFetchError);
  } else if (!spatialResponse) {
    spatialFailures.push('GET /spatial failed: no response');
  } else if (spatialResponse.status === 404) {
    spatialFailures.push('GET /spatial not implemented');
  } else if (spatialResponse.status !== 200) {
    spatialFailures.push(`GET /spatial returned HTTP ${spatialResponse.status}`);
  } else if (
    !spatialResponse.json ||
    typeof spatialResponse.json !== 'object' ||
    Array.isArray(spatialResponse.json)
  ) {
    spatialFailures.push('GET /spatial did not return a JSON object');
  } else if (spatialResponse.json.ok !== true) {
    const code = typeof spatialResponse.json.code === 'string' ? ` (${spatialResponse.json.code})` : '';
    spatialFailures.push(`GET /spatial returned ok:false${code}`);
  } else {
    const body = spatialResponse.json;
    const spatialText = body.text;
    const snapshot = body.spatial;
    const shapeErrors = validateSpatialShape(snapshot);
    const spatialErrors = [...shapeErrors];
    let poseDelta = null;
    let referenceEqual = false;
    let textValid = false;

    const textIsString = typeof spatialText === 'string' && spatialText !== '';
    if (!textIsString) {
      spatialErrors.push('spatial.text missing or not a string');
    } else {
      if (spatialText.length > 600) spatialErrors.push(`spatial.text length ${spatialText.length} exceeds 600`);
      const regexOk = TEXT_RE.test(spatialText);
      if (!regexOk) spatialErrors.push('spatial.text does not match rb_spatial format');
      if (shapeErrors.length === 0) {
        let expectedText = null;
        try {
          expectedText = formatSpatialText(snapshot);
        } catch (err) {
          spatialErrors.push(`spatial text recomputation failed: ${clip(err?.message || String(err), 200)}`);
        }
        if (expectedText !== null && spatialText !== expectedText) {
          spatialErrors.push(
            `spatial.text mismatch: expected ${JSON.stringify(clip(expectedText, 240))} got ${JSON.stringify(
              clip(spatialText, 240),
            )}`,
          );
        }
        textValid =
          regexOk && spatialText.length <= 600 && expectedText !== null && spatialText === expectedText;
      }
    }

    if (shapeErrors.length === 0) {
      if (snapshot.reports < 2) spatialErrors.push(`spatial.reports ${snapshot.reports} < 2`);
      if (!rateWithinExpectation(snapshot.rate_hz, replayForwardRateHz)) {
        const expect = typeof replayForwardRateHz === 'number' && Number.isFinite(replayForwardRateHz)
          ? `replay cadence ${replayForwardRateHz.toFixed(1)} Hz ±max(15, 15%) within ${REPLAY_RATE_MIN_HZ}..${REPLAY_RATE_MAX_HZ}`
          : `${RATE_MIN_HZ}..${RATE_MAX_HZ}`;
        spatialErrors.push(`spatial.rate_hz ${snapshot.rate_hz} outside ${expect} Hz`);
      }
      const inputTransport =
        stateBody?.input && typeof stateBody.input.transport === 'string'
          ? stateBody.input.transport
          : null;
      if (inputTransport !== null && snapshot.transport !== inputTransport) {
        spatialErrors.push(
          `spatial.transport ${JSON.stringify(snapshot.transport)} != /state.input.transport ${JSON.stringify(
            inputTransport,
          )}`,
        );
      }
      if (physicsInfo.usable) {
        const pitchDelta = Math.abs(snapshot.pose.pitch_deg - physicsInfo.view.pitch_deg);
        const rollDelta = Math.abs(snapshot.pose.roll_deg - physicsInfo.view.roll_deg);
        poseDelta = Math.max(pitchDelta, rollDelta);
        if (!(pitchDelta <= POSE_TOL_DEG)) {
          spatialErrors.push(`pose pitch delta ${pitchDelta} deg exceeds ${POSE_TOL_DEG} deg`);
        }
        if (!(rollDelta <= POSE_TOL_DEG)) {
          spatialErrors.push(`pose roll delta ${rollDelta} deg exceeds ${POSE_TOL_DEG} deg`);
        }
        if (snapshot.pose.tilt !== physicsInfo.view.tilt) {
          spatialErrors.push(
            `pose tilt ${JSON.stringify(snapshot.pose.tilt)} != /state.physics.tilt ${JSON.stringify(
              physicsInfo.view.tilt,
            )}`,
          );
        }
      } else {
        spatialErrors.push('pose comparison unavailable: /state.physics invalid or missing');
      }
      if (reference !== null) {
        const refErrors = compareReference(snapshot, reference);
        spatialErrors.push(...refErrors);
        referenceEqual = refErrors.length === 0;
      } else {
        spatialErrors.push('reference comparison unavailable: /state.input invalid or missing');
      }
    }

    spatialFailures.push(...spatialErrors);
    spatialEvidence = {
      text: typeof spatialText === 'string' ? spatialText : null,
      details_equal: spatialErrors.length === 0,
      pose_delta_deg: poseDelta,
      text_valid: textValid,
      reference_equal: referenceEqual,
      shape_valid: shapeErrors.length === 0,
    };
  }

  const stateSpatialFailures = [];
  if (stateBody) {
    if (!('spatial' in stateBody)) {
      stateSpatialFailures.push('/state missing spatial field (contract rosebutton.bridge.v1 includes spatial)');
    } else if (stateBody.spatial === null) {
      stateSpatialFailures.push('/state.spatial is null while /spatial returned a snapshot');
    } else if (spatialResponse?.json?.ok === true && spatialResponse.json.spatial) {
      const snapshotDiffs = compareSpatialSnapshots(stateBody.spatial, spatialResponse.json.spatial);
      if (snapshotDiffs.length > 0) stateSpatialFailures.push(...snapshotDiffs);
      else spatialEvidence.state_spatial_equal = true;
    }
  }
  spatialFailures.push(...stateSpatialFailures);

  failures.push(...stateFailures, ...physicsInfo.errors, ...inputInfo.errors, ...spatialFailures);
  const status = failures.length === 0 ? 'PASS' : 'FAIL';
  const detail =
    status === 'PASS'
      ? `${options.source === 'replay' ? 'replay' : 'live'} relay verified: ${forwarded} reports forwarded, ${physicsInfo.view.rate_hz.toFixed(1)} Hz, /spatial matches reference`
      : failures.join('; ');
  return finalizeEvidence(base, status, detail, {
    hidraw,
    reports_captured: reports.length,
    captured_rate_hz: capturedRateHz,
    forwarded,
    apk_physics: physicsInfo.view,
    spatial: spatialEvidence,
    reference,
    failures,
  });
}
function writeEvidence(filePath, evidence) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
}

async function run(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof CliError) {
      console.error(`verify-live-dualsense: ${err.message}\n\n${usage()}`);
      return 2;
    }
    throw err;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  let root;
  let bridgePort;
  let captureMs;
  let calibration;
  let evidencePath;
  let replayHex;
  let hidraw;
  try {
    root = path.resolve(opts.root ?? DEFAULT_ROOT);
    bridgePort =
      opts.bridgePort !== null ? parsePositiveInt(opts.bridgePort, '--bridge-port', 1, 65535) : DEFAULT_BRIDGE_PORT;
    captureMs =
      opts.captureMs !== null ? parsePositiveInt(opts.captureMs, '--capture-ms', 1, 600000) : DEFAULT_CAPTURE_MS;
    calibration = opts.calibration
      ? path.resolve(opts.calibration)
      : path.join(root, 'fixtures', 'calibration.hex');
    evidencePath = opts.evidence ? path.resolve(opts.evidence) : DEFAULT_EVIDENCE;
    replayHex = opts.replayHex ? path.resolve(opts.replayHex) : null;
    const envHidraw =
      typeof process.env.RBAPK_HIDRAW === 'string' && process.env.RBAPK_HIDRAW.trim() !== ''
        ? process.env.RBAPK_HIDRAW.trim()
        : null;
    hidraw = opts.hidraw ?? envHidraw;
  } catch (err) {
    if (err instanceof CliError) {
      console.error(`verify-live-dualsense: ${err.message}\n\n${usage()}`);
      return 2;
    }
    throw err;
  }

  const source = replayHex ? 'replay' : 'hidraw';
  let evidence;
  try {
    evidence = await verify({ source, hidraw, captureMs, calibration, bridgePort, replayHex });
  } catch (err) {
    const detail = `unexpected verification error: ${clip(err?.message || String(err), 300)}`;
    evidence = finalizeEvidence(baseEvidence(source), 'FAIL', detail, { failures: [detail] });
  }

  let writeError = null;
  try {
    writeEvidence(evidencePath, evidence);
  } catch (err) {
    writeError = clip(err?.message || String(err), 200);
  }

  console.log(`verify-live-dualsense: ${evidence.status} - ${evidence.detail}`);
  console.log(`RESULT: ${writeError ? 'FAIL' : evidence.status}`);
  if (writeError) {
    console.error(`verify-live-dualsense: failed to write evidence ${evidencePath}: ${writeError}`);
    return 1;
  }
  return evidence.status === 'FAIL' ? 1 : 0;
}

const exitCode = await run(process.argv.slice(2));
process.exitCode = exitCode;
