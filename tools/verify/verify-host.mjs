#!/usr/bin/env node
// Host-side verification gate for rosebuttonapk.
// Zero dependencies, Node 24 ESM. Never edits repository sources; writes only the
// evidence JSON (default /fast/scratch/rosebuttonapk/evidence/host-verify.json) and
// the Gradle TMPDIR scratch directory. Gradle itself writes its normal build outputs.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const DEFAULT_EVIDENCE = '/fast/scratch/rosebuttonapk/evidence/host-verify.json';
const GRADLE_TMPDIR = '/fast/scratch/rosebuttonapk/tmp/verify/gradle';
const DEFAULT_ANDROID_HOME = '/home/vgpnk/Android/Sdk';
const GRADLE_TIMEOUT_MS = 900_000;
const BRIDGE_CLI_REL = 'tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs';

const checks = [];
const summaryLines = [];
let root = DEFAULT_ROOT;
let evidencePath = DEFAULT_EVIDENCE;

function usage() {
  return `usage: node tools/verify/verify-host.mjs [--root <repo-root>] [--evidence <json-path>]\n\nRuns host-side rosebuttonapk verification gates and writes a JSON + human summary.\nOptional slices (bridge tool, profile checker, asset sync, bridge CLI) are reported as SKIP when absent.`;
}

function parseArgs(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    } else if (arg === '--root') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--root requires a directory');
      root = path.resolve(value);
    } else if (arg === '--evidence') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--evidence requires a file path');
      evidencePath = path.resolve(value);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
}

function clip(text, max = 6000) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${value.slice(0, head)}\n...[${value.length - max} chars truncated]...\n${value.slice(-tail)}`;
}

function formatCommand(cmd, args) {
  return [cmd, ...args]
    .map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(' ');
}

function record(id, status, detail, extra = {}) {
  const entry = { id, status, detail, ...extra };
  checks.push(entry);
  const line = `${status.padEnd(4)} ${id}: ${detail}`;
  summaryLines.push(line);
  console.log(line);
  return entry;
}

function runCommand(cmd, args, { cwd = root, env = {}, timeoutMs = 300_000, input } = {}) {
  const started = Date.now();
  const result = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    killSignal: 'SIGKILL',
    input,
  });
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const code = typeof result.status === 'number' ? result.status : null;
  return {
    code,
    signal: result.signal ?? null,
    error: result.error ? (timedOut ? 'timeout' : result.error.message) : null,
    timedOut,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    duration_ms: Date.now() - started,
  };
}

function parseJsonLoose(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Tolerate a CLI that logs a line before the JSON document.
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // keep looking
      }
    }
    return null;
  }
}

function checkDualsenseBridgeTests() {
  const bridgeDir = path.join(root, 'tools/dualsense-bridge');
  const testDir = path.join(bridgeDir, 'test');
  if (!existsSync(bridgeDir)) {
    return record('dualsenseBridgeTests', 'SKIP', 'tools/dualsense-bridge not present');
  }
  if (!existsSync(testDir)) {
    return record('dualsenseBridgeTests', 'FAIL', 'tools/dualsense-bridge exists but test/ directory is missing');
  }
  const testFiles = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => `tools/dualsense-bridge/test/${name}`);
  if (testFiles.length === 0) {
    return record('dualsenseBridgeTests', 'FAIL', 'no *.test.mjs files under tools/dualsense-bridge/test');
  }
  const args = ['--test', '--test-reporter=tap', ...testFiles];
  const res = runCommand(process.execPath, args, { timeoutMs: 300_000 });
  const command = formatCommand('node', args);
  const stats = {};
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
    const match = new RegExp(`^# ${key} (\\d+)$`, 'm').exec(res.stdout);
    if (match) stats[key] = Number(match[1]);
  }
  if (res.timedOut || res.code !== 0) {
    return record('dualsenseBridgeTests', 'FAIL', `node --test failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (stats.tests === undefined || stats.pass === undefined) {
    return record('dualsenseBridgeTests', 'FAIL', 'TAP summary missing from node --test output', {
      command,
      exit_code: res.code,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (stats.tests <= 0 || stats.pass <= 0 || stats.fail !== 0 || (stats.cancelled ?? 0) !== 0) {
    return record('dualsenseBridgeTests', 'FAIL', `no effective tests passed (${stats.tests} tests, ${stats.pass} pass, ${stats.fail} fail, ${stats.skipped ?? 0} skipped)`, {
      command,
      exit_code: res.code,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const summary = `${stats.tests} tests, ${stats.pass} pass, ${stats.fail} fail, ${stats.skipped ?? 0} skipped`;
  return record('dualsenseBridgeTests', 'PASS', summary, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    stats,
    test_files: testFiles.length,
  });
}

function checkProfileTool() {
  const checker = path.join(root, 'tools/profile-check.mjs');
  const profile = path.join(root, 'profiles/android.toml');
  if (!existsSync(checker)) {
    return record('profileCheck', 'SKIP', 'tools/profile-check.mjs not present');
  }
  if (!existsSync(profile)) {
    return record('profileCheck', 'FAIL', 'tools/profile-check.mjs exists but profiles/android.toml is missing');
  }
  const args = ['tools/profile-check.mjs', 'profiles/android.toml', '--json'];
  const res = runCommand(process.execPath, args, { timeoutMs: 60_000 });
  const command = formatCommand('node', args);
  if (res.timedOut || res.code !== 0) {
    return record('profileCheck', 'FAIL', `profile-check failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const parsed = parseJsonLoose(res.stdout);
  if (parsed === null) {
    return record('profileCheck', 'FAIL', 'profile-check --json did not emit parseable JSON', {
      command,
      exit_code: res.code,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (parsed && parsed.ok === false) {
    return record('profileCheck', 'FAIL', 'profile-check reported ok:false', {
      command,
      exit_code: res.code,
      json: parsed,
      stderr: clip(res.stderr),
    });
  }
  const detail = parsed && typeof parsed === 'object'
    ? `ok${parsed.buttons !== undefined ? `, buttons=${parsed.buttons}` : ''}${parsed.profiles !== undefined ? `, profiles=${parsed.profiles}` : ''}`
    : 'ok';
  return record('profileCheck', 'PASS', detail, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    json: parsed,
  });
}

function checkSyncAssets() {
  const sync = path.join(root, 'tools/sync-assets.mjs');
  if (!existsSync(sync)) {
    return record('syncAssetsCheck', 'SKIP', 'tools/sync-assets.mjs not present');
  }
  const args = ['tools/sync-assets.mjs', '--check'];
  const res = runCommand(process.execPath, args, { timeoutMs: 120_000 });
  const command = formatCommand('node', args);
  if (res.timedOut || res.code !== 0) {
    return record('syncAssetsCheck', 'FAIL', `sync-assets --check failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  return record('syncAssetsCheck', 'PASS', 'assets in sync', {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    stdout: clip(res.stdout, 2000),
  });
}

function checkGradle() {
  const gradlew = path.join(root, 'gradlew');
  if (!existsSync(gradlew)) {
    return record('gradleBuild', 'FAIL', 'gradlew not found in repository root', { gradle_failed: true });
  }
  try {
    mkdirSync(GRADLE_TMPDIR, { recursive: true });
  } catch (error) {
    return record('gradleBuild', 'FAIL', `cannot create TMPDIR ${GRADLE_TMPDIR}: ${error.message}`, { gradle_failed: true });
  }
  const env = {
    ANDROID_HOME: DEFAULT_ANDROID_HOME,
    TMPDIR: GRADLE_TMPDIR,
    PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
  };
  const args = [':app:testDebugUnitTest', ':app:assembleDebug', '--console=plain'];
  const res = runCommand(gradlew, args, { cwd: root, env, timeoutMs: GRADLE_TIMEOUT_MS });
  const command = `ANDROID_HOME=${DEFAULT_ANDROID_HOME} TMPDIR=${GRADLE_TMPDIR} ./gradlew ${args.join(' ')}`;
  if (res.timedOut) {
    return record('gradleBuild', 'FAIL', `gradle timed out after ${GRADLE_TIMEOUT_MS / 1000}s`, {
      command,
      gradle_failed: true,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (res.code !== 0) {
    return record('gradleBuild', 'FAIL', `gradle failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      gradle_failed: true,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  return record('gradleBuild', 'PASS', `exit 0 in ${(res.duration_ms / 1000).toFixed(1)}s`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    stdout_tail: clip(res.stdout, 3000),
  });
}

function checkAndroidUnitTestResults(gradleEntry) {
  if (gradleEntry?.gradle_failed) {
    return record('androidUnitTests', 'FAIL', 'gradle build failed; unit test results are not valid');
  }
  const dir = path.join(root, 'app/build/test-results/testDebugUnitTest');
  if (!existsSync(dir)) {
    return record('androidUnitTests', 'FAIL', 'no JUnit XML results under app/build/test-results/testDebugUnitTest (test task ran no tests?)');
  }
  const files = readdirSync(dir).filter((name) => /^TEST-.*\.xml$/.test(name)).sort();
  if (files.length === 0) {
    return record('androidUnitTests', 'FAIL', 'no TEST-*.xml files under app/build/test-results/testDebugUnitTest');
  }
  let tests = 0;
  let failures = 0;
  let errors = 0;
  let skipped = 0;
  const suites = [];
  for (const file of files) {
    const xml = readFileSync(path.join(dir, file), 'utf8');
    const suiteRegex = /<testsuite\b([^>]*)>/g;
    let match;
    let found = false;
    while ((match = suiteRegex.exec(xml)) !== null) {
      found = true;
      const attrs = match[1];
      const attr = (name) => {
        const m = new RegExp(`\\b${name}="(\\d+)"`).exec(attrs);
        return m ? Number(m[1]) : 0;
      };
      tests += attr('tests');
      failures += attr('failures');
      errors += attr('errors');
      skipped += attr('skipped');
      const nameMatch = /\bname="([^"]*)"/.exec(attrs);
      suites.push(nameMatch ? nameMatch[1] : file);
    }
    if (!found) {
      return record('androidUnitTests', 'FAIL', `${file} has no <testsuite> element`);
    }
  }
  const detail = `${suites.length} suites, ${tests} tests, ${failures} failures, ${errors} errors, ${skipped} skipped`;
  if (tests - skipped <= 0) {
    return record('androidUnitTests', 'FAIL', `no executed tests (${detail})`, { suites });
  }
  if (failures > 0 || errors > 0) {
    return record('androidUnitTests', 'FAIL', detail, { suites, tests, failures, errors, skipped });
  }
  return record('androidUnitTests', 'PASS', detail, { suites, tests, failures, errors, skipped });
}

function checkApkExists() {
  const apk = path.join(root, 'app/build/outputs/apk/debug/app-debug.apk');
  if (!existsSync(apk)) {
    return record('apkExists', 'FAIL', 'app/build/outputs/apk/debug/app-debug.apk not found', { apk });
  }
  const stat = statSync(apk);
  if (stat.size <= 0) {
    return record('apkExists', 'FAIL', 'app-debug.apk is empty', { apk });
  }
  return record('apkExists', 'PASS', `${stat.size} bytes`, {
    apk,
    bytes: stat.size,
    mtime: stat.mtime.toISOString(),
  });
}

function findAapt2() {
  const candidates = [];
  const sdks = [...new Set([DEFAULT_ANDROID_HOME, process.env.ANDROID_HOME].filter(Boolean))];
  for (const sdk of sdks) {
    const buildTools = path.join(sdk, 'build-tools');
    if (!existsSync(buildTools)) continue;
    const versions = readdirSync(buildTools)
      .filter((version) => existsSync(path.join(buildTools, version, 'aapt2')))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const candidate = path.join(buildTools, version, 'aapt2');
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  const onPath = spawnSync('aapt2', ['version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) candidates.push('aapt2');
  return candidates[0] ?? null;
}

function checkApkBadging(apkEntry) {
  if (apkEntry.status !== 'PASS') {
    return [
      record('apkBadging', 'FAIL', 'APK missing; cannot inspect badging'),
      record('apkLaunchableActivity', 'FAIL', 'APK missing; cannot inspect badging'),
    ];
  }
  const aapt2 = findAapt2();
  if (!aapt2) {
    return [
      record('apkBadging', 'FAIL', `aapt2 not found under ${process.env.ANDROID_HOME || DEFAULT_ANDROID_HOME}/build-tools or PATH`),
      record('apkLaunchableActivity', 'FAIL', 'aapt2 not found'),
    ];
  }
  const res = runCommand(aapt2, ['dump', 'badging', apkEntry.apk], { timeoutMs: 60_000 });
  if (res.timedOut || res.code !== 0) {
    return [
      record('apkBadging', 'FAIL', `aapt2 dump badging failed (exit ${res.code ?? res.error ?? res.signal})`, {
        command: formatCommand(aapt2, ['dump', 'badging', apkEntry.apk]),
        stderr: clip(res.stderr),
      }),
      record('apkLaunchableActivity', 'FAIL', 'aapt2 dump badging failed'),
    ];
  }
  const text = res.stdout;
  const pkg = /package: name='([^']+)'/.exec(text)?.[1] ?? null;
  const minSdk = /minSdkVersion:'(\d+)'/.exec(text)?.[1] ?? null;
  const targetSdk = /targetSdkVersion:'(\d+)'/.exec(text)?.[1] ?? null;
  const launchable = /launchable-activity: name='([^']+)'/.exec(text)?.[1] ?? null;
  const expected = { package: 'dev.rosebutton.apk', minSdk: '29', targetSdk: '36' };
  const problems = [];
  if (pkg !== expected.package) problems.push(`package=${pkg} (expected ${expected.package})`);
  if (minSdk !== expected.minSdk) problems.push(`minSdk=${minSdk} (expected ${expected.minSdk})`);
  if (targetSdk !== expected.targetSdk) problems.push(`targetSdk=${targetSdk} (expected ${expected.targetSdk})`);
  const badgingEntry = problems.length === 0
    ? record('apkBadging', 'PASS', `package=${pkg} minSdk=${minSdk} targetSdk=${targetSdk}`, { package: pkg, minSdk, targetSdk, aapt2 })
    : record('apkBadging', 'FAIL', problems.join('; '), { package: pkg, minSdk, targetSdk, aapt2, problems });
  const launchOk = launchable === 'dev.rosebutton.apk.MainActivity' || launchable === 'dev.rosebutton.apk/.MainActivity';
  const launchEntry = launchOk
    ? record('apkLaunchableActivity', 'PASS', launchable, { launchable_activity: launchable })
    : record('apkLaunchableActivity', 'FAIL', `launchable-activity=${launchable} (expected dev.rosebutton.apk.MainActivity)`, { launchable_activity: launchable });
  return [badgingEntry, launchEntry];
}

function checkFixturesFormat() {
  const dir = path.join(root, 'fixtures');
  if (!existsSync(dir)) {
    return record('fixturesFormat', 'FAIL', 'fixtures/ directory missing');
  }
  const required = ['rest.hex', 'calibration.hex', 'pitch-roll-30-45.hex', 'touch-two.hex', 'cross-pressed.hex'];
  const issues = [];
  for (const name of required) {
    if (!existsSync(path.join(dir, name))) issues.push(`missing ${name}`);
  }
  const hexFiles = readdirSync(dir).filter((name) => name.endsWith('.hex')).sort();
  if (hexFiles.length < 40) issues.push(`expected >= 40 .hex fixtures, found ${hexFiles.length}`);
  let reportFixtures = 0;
  for (const file of hexFiles) {
    const lines = readFileSync(path.join(dir, file), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (file === 'calibration.hex') {
      if (lines.length !== 1 || !/^05[0-9a-fA-F]{80}$/.test(lines[0])) {
        issues.push('calibration.hex: expected one 41-byte feature 0x05 line (82 hex chars)');
      }
      continue;
    }
    reportFixtures++;
    if (lines.length !== 50) {
      issues.push(`${file}: expected 50 report lines, found ${lines.length}`);
      continue;
    }
    const badLine = lines.findIndex((line) => !/^01[0-9a-fA-F]{126}$/.test(line));
    if (badLine !== -1) issues.push(`${file}: line ${badLine + 1} is not a 64-byte USB 0x01 report`);
  }
  if (issues.length > 0) {
    return record('fixturesFormat', 'FAIL', issues.slice(0, 6).join('; '), { issues, hex_files: hexFiles.length });
  }
  return record('fixturesFormat', 'PASS', `${hexFiles.length} files: ${reportFixtures} report fixtures × 50 lines + calibration.hex`);
}

function fixtureFirstLine(name) {
  const text = readFileSync(path.join(root, 'fixtures', name), 'utf8');
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) throw new Error(`fixture ${name} is empty`);
  return line;
}

function normalizeParseOutput(json) {
  if (Array.isArray(json)) {
    const last = json[json.length - 1];
    const entry = last && typeof last === 'object' ? last : null;
    return {
      input: entry?.input ?? (entry?.decoder ? entry : null),
      physics: entry?.physics ?? null,
    };
  }
  if (!json || typeof json !== 'object') return { input: null, physics: null };
  let input = json.input ?? null;
  if (!input && Array.isArray(json.inputs) && json.inputs.length > 0) {
    input = json.inputs[json.inputs.length - 1];
  }
  if (!input && typeof json.decoder === 'string') input = json;
  let physics = json.physics ?? null;
  if (!physics && typeof json.pitch_deg === 'number' && typeof json.tilt === 'string') physics = json;
  return { input, physics };
}

function validateInputBase(input, failures) {
  if (!input || typeof input !== 'object') {
    failures.push('input object missing');
    return;
  }
  if (input.decoder !== 'dualsense-usb-0x01') failures.push(`decoder=${input.decoder}`);
  if (input.model !== 'dualsense') failures.push(`model=${input.model}`);
  if (input.transport !== 'usb') failures.push(`transport=${input.transport}`);
  const s = input.sticks;
  if (!s || ['lx', 'ly', 'rx', 'ry'].some((k) => typeof s[k] !== 'number')) failures.push('sticks missing/non-numeric');
  const t = input.triggers;
  if (!t || typeof t.l2 !== 'number' || typeof t.r2 !== 'number') failures.push('triggers missing/non-numeric');
  if (!Array.isArray(input.buttons)) failures.push('buttons not an array');
  if (!input.dpad || ['up', 'down', 'left', 'right'].some((k) => typeof input.dpad[k] !== 'boolean')) failures.push('dpad missing/non-boolean');
  if (!input.controls || typeof input.controls !== 'object' || Object.keys(input.controls).length === 0) failures.push('controls missing/empty');
  if (!input.raw || !Array.isArray(input.raw.gyro) || input.raw.gyro.length !== 3 || !Array.isArray(input.raw.accel) || input.raw.accel.length !== 3) {
    failures.push('raw gyro/accel missing');
  }
  if (!Array.isArray(input.touch)) failures.push('touch not an array');
}

function validatePhysicsBase(physics, failures) {
  const finite = (value) => typeof value === 'number' && Number.isFinite(value);
  const vec3 = (value) => Array.isArray(value) && value.length === 3 && value.every(finite);
  if (!physics || typeof physics !== 'object') {
    failures.push('physics object missing');
    return;
  }
  if (!finite(physics.window_ms)) failures.push('physics.window_ms missing/non-numeric');
  if (!finite(physics.count)) failures.push('physics.count missing/non-numeric');
  if (!finite(physics.rate_hz)) failures.push('physics.rate_hz missing/non-numeric');
  if (typeof physics.still !== 'boolean') failures.push('physics.still not boolean');
  if (!vec3(physics.accel_g)) failures.push('physics.accel_g not 3 finite numbers');
  if (!finite(physics.accel_magnitude_g)) failures.push('physics.accel_magnitude_g missing/non-numeric');
  if (!finite(physics.accel_variance_g2)) failures.push('physics.accel_variance_g2 missing/non-numeric');
  if (!vec3(physics.gyro_dps)) failures.push('physics.gyro_dps not 3 finite numbers');
  if (!finite(physics.gyro_magnitude_dps)) failures.push('physics.gyro_magnitude_dps missing/non-numeric');
  if (!finite(physics.pitch_deg) || !finite(physics.roll_deg)) failures.push('physics pitch/roll not finite numbers');
  if (typeof physics.tilt !== 'string' || physics.tilt.length === 0) failures.push('physics.tilt missing');
  const da = physics.derived_axes;
  if (!da || typeof da !== 'object') {
    failures.push('physics.derived_axes missing/not object');
  } else {
    for (const key of ['vertical_g', 'lateral_g', 'fore_aft_g', 'pitch_rate_dps', 'yaw_rate_dps', 'roll_rate_dps', 'motion_energy_g2', 'angular_energy_dps2']) {
      if (!finite(da[key])) failures.push(`derived_axes.${key} missing/non-numeric`);
    }
  }
}

function validateFixtureSpecific(name, input, physics, failures) {
  const activeTouch = Array.isArray(input.touch) ? input.touch.filter((entry) => entry && entry.active !== false) : [];
  const near = (value, target, tol) => typeof value === 'number' && Math.abs(value - target) <= tol;
  validatePhysicsBase(physics, failures);
  if (name === 'rest.hex') {
    if (input.buttons.length !== 0) failures.push(`rest buttons=${JSON.stringify(input.buttons)} (expected empty)`);
    if (input.dpad && (input.dpad.up || input.dpad.down || input.dpad.left || input.dpad.right)) failures.push('rest dpad not released');
    if (!near(input.triggers.l2, 0, 0.01) || !near(input.triggers.r2, 0, 0.01)) failures.push(`rest triggers l2=${input.triggers.l2} r2=${input.triggers.r2}`);
    for (const axis of ['lx', 'ly', 'rx', 'ry']) {
      if (!near(input.sticks?.[axis], 0, 0.05)) failures.push(`rest stick ${axis}=${input.sticks?.[axis]} (expected ~0)`);
    }
    if (activeTouch.length !== 0) failures.push(`rest active touches=${activeTouch.length}`);
    if (!near(physics.rate_hz, 250, 5)) failures.push(`rest rate_hz=${physics.rate_hz} (expected ~250)`);
    if (physics.still !== true) failures.push(`rest still=${physics.still} (expected true)`);
    if (typeof physics.tilt !== 'string' || !physics.tilt.startsWith('flat face up')) failures.push(`rest tilt=${physics.tilt}`);
    if (!near(physics.pitch_deg, 0, 15) || !near(physics.roll_deg, 0, 15)) failures.push(`rest pitch/roll=${physics.pitch_deg}/${physics.roll_deg}`);
    const mag = Array.isArray(physics.accel_g) ? Math.hypot(...physics.accel_g) : NaN;
    if (!(mag >= 0.9 && mag <= 1.1)) failures.push(`rest |accel_g|=${mag}`);
  } else if (name === 'touch-two.hex') {
    if (activeTouch.length !== 2) {
      failures.push(`touch-two active contacts=${activeTouch.length} (expected 2)`);
    } else {
      const has = (id, x, y) => activeTouch.some((t) => t.id === id && t.x === x && t.y === y);
      if (!has(3, 100, 200)) failures.push('touch-two missing slot {id:3,x:100,y:200}');
      if (!has(7, 1800, 1000)) failures.push('touch-two missing slot {id:7,x:1800,y:1000}');
    }
  } else if (name === 'cross-pressed.hex') {
    if (!input.buttons.includes('cross')) failures.push(`cross-pressed buttons=${JSON.stringify(input.buttons)} missing cross`);
    if (input.controls?.['face.bottom'] !== 1) failures.push(`cross-pressed controls.face.bottom=${input.controls?.['face.bottom']} (expected 1)`);
  } else if (name === 'left-stick-up.hex') {
    if (!near(input.sticks?.ly, -1, 0.01)) failures.push(`left-stick-up ly=${input.sticks?.ly} (expected -1)`);
    if (!near(input.sticks?.ly_up, 1, 0.01)) failures.push(`left-stick-up ly_up=${input.sticks?.ly_up} (expected 1)`);
  } else if (name === 'r2-half.hex') {
    if (!near(input.triggers?.r2, 128 / 255, 0.01)) failures.push(`r2-half r2=${input.triggers?.r2} (expected ${128 / 255})`);
  } else if (name === 'nose-up-60.hex') {
    if (!near(physics.pitch_deg, 60, 0.5) || !near(physics.roll_deg, 0, 0.5)) failures.push(`nose-up-60 pitch/roll=${physics.pitch_deg}/${physics.roll_deg}`);
    if (typeof physics.tilt !== 'string' || !physics.tilt.startsWith('nose up')) failures.push(`nose-up-60 tilt=${physics.tilt}`);
  } else if (name === 'pitch-roll-30-45.hex') {
    if (!near(physics.pitch_deg, 30, 0.5) || !near(physics.roll_deg, 45, 0.5)) failures.push(`pitch-roll-30-45 pitch/roll=${physics.pitch_deg}/${physics.roll_deg}`);
    if (typeof physics.tilt !== 'string' || !physics.tilt.startsWith('tilted right')) failures.push(`pitch-roll-30-45 tilt=${physics.tilt}`);
  }
}

function runBridgeCli(cliAbs, args, timeoutMs = 30_000) {
  return runCommand(process.execPath, [path.relative(root, cliAbs), ...args], { cwd: root, timeoutMs });
}

function checkFixtureParityCli() {
  const cliAbs = path.join(root, BRIDGE_CLI_REL);
  if (!existsSync(cliAbs)) {
    return record('fixtureParityCli', 'SKIP', `${BRIDGE_CLI_REL} not present`);
  }
  const fixtureNames = ['rest.hex', 'touch-two.hex', 'cross-pressed.hex', 'left-stick-up.hex', 'r2-half.hex', 'nose-up-60.hex', 'pitch-roll-30-45.hex'];
  const results = [];
  const failures = [];
  for (const name of fixtureNames) {
    const args = ['parse-input', `@fixtures/${name}`, '--calibration', '@fixtures/calibration.hex', '--json'];
    const res = runBridgeCli(cliAbs, args);
    const json = parseJsonLoose(res.stdout);
    const fixtureFailures = [];
    if (res.code !== 0 || json === null) {
      failures.push(`${name}: parse-input failed (exit ${res.code}, json=${json !== null})`);
      results.push({ fixture: name, ok: false, exit_code: res.code, stdout: clip(res.stdout, 800), stderr: clip(res.stderr, 800) });
      continue;
    }
    if (json.ok !== true) fixtureFailures.push(`ok=${json.ok}`);
    if (json.count !== 50) fixtureFailures.push(`count=${json.count} (expected 50)`);
    const { input, physics } = normalizeParseOutput(json);
    validateInputBase(input, fixtureFailures);
    if (input) validateFixtureSpecific(name, input, physics, fixtureFailures);
    if (fixtureFailures.length > 0) failures.push(`${name}: ${fixtureFailures.join(', ')}`);
    results.push({
      fixture: name,
      ok: fixtureFailures.length === 0,
      invocation: `parse-input @fixtures/${name} --calibration @fixtures/calibration.hex --json`,
      count: json.count,
      has_physics: Boolean(physics),
      failures: fixtureFailures,
    });
  }
  // Calibration feature report acceptance + single-report hex form (count 1).
  try {
    const restFirst = fixtureFirstLine('rest.hex');
    const calRes = runBridgeCli(cliAbs, ['parse-input', restFirst, '--calibration', '@fixtures/calibration.hex', '--json']);
    const calJson = parseJsonLoose(calRes.stdout);
    const calFailures = [];
    if (calRes.code !== 0 || calJson === null) {
      calFailures.push(`single-hex parse-input failed (exit ${calRes.code}, json=${calJson !== null})`);
    } else {
      if (calJson.ok !== true) calFailures.push(`ok=${calJson.ok}`);
      if (calJson.count !== 1) calFailures.push(`count=${calJson.count} (expected 1)`);
      const { input: calInput, physics: calPhysics } = normalizeParseOutput(calJson);
      validateInputBase(calInput, calFailures);
      validatePhysicsBase(calPhysics, calFailures);
    }
    if (calFailures.length > 0) {
      failures.push(`calibration/single-hex: ${calFailures.join(', ')}`);
      results.push({ fixture: 'calibration.hex + single-hex', ok: false, failures: calFailures });
    } else {
      results.push({ fixture: 'calibration.hex + single-hex', ok: true, invocation: 'parse-input <rest line1> --calibration @fixtures/calibration.hex --json', count: 1 });
    }
  } catch (error) {
    failures.push(`calibration/single-hex: ${error.message}`);
  }
  if (failures.length > 0) {
    return record('fixtureParityCli', 'FAIL', failures.slice(0, 4).join(' | '), { failures, results });
  }
  const fixtureCount = results.filter((r) => r.fixture.endsWith('.hex')).length;
  return record('fixtureParityCli', 'PASS', `${fixtureCount} fixtures decoded via CLI with physics + calibration/single-hex accepted`, {
    results,
  });
}

function checkCommandGrammarCli() {
  const cliAbs = path.join(root, BRIDGE_CLI_REL);
  if (!existsSync(cliAbs)) {
    return record('commandGrammarCli', 'SKIP', `${BRIDGE_CLI_REL} not present`);
  }
  const failures = [];
  const validArgs = ['command', 'rumble 200 120 100', '--json'];
  const validRes = runBridgeCli(cliAbs, validArgs);
  const validJson = parseJsonLoose(validRes.stdout);
  let validWire = null;
  if (validRes.code !== 0 || validJson === null) {
    failures.push(`valid command failed (exit ${validRes.code}, json=${validJson !== null})`);
  } else {
    if (validJson.ok !== true) failures.push(`ok=${validJson.ok}`);
    if (validJson.command?.name !== 'rumble') failures.push(`command.name=${validJson.command?.name}`);
    if (validJson.command?.duration_ms !== 100) failures.push(`command.duration_ms=${validJson.command?.duration_ms} (expected 100)`);
    if (validJson.command?.args?.left !== 200 || validJson.command?.args?.right !== 120) failures.push(`command.args=${JSON.stringify(validJson.command?.args)}`);
    if (validJson.interpretation?.kind !== 'rumble') failures.push(`interpretation.kind=${validJson.interpretation?.kind}`);
    const wireUsb = validJson.wire_hex;
    const wireBt = validJson.wire_bt_hex;
    if (typeof wireUsb !== 'string' || !/^02[0-9a-f]{94}$/.test(wireUsb)) failures.push('wire_hex is not 48-byte lowercase USB 0x02 hex');
    if (typeof wireBt !== 'string' || !/^31[0-9a-f]{154}$/.test(wireBt)) failures.push('wire_bt_hex is not 78-byte lowercase BT 0x31 hex');
    if (!(Number(validJson.valid_flags?.flag0) & 0x02)) failures.push(`flag0=${validJson.valid_flags?.flag0} missing rumble bit 0x02`);
    if (Number(validJson.valid_flags?.flag0) & 0x01) failures.push(`flag0=${validJson.valid_flags?.flag0} has v1 bit 0x01 for default v2 rumble`);
    if (!(Number(validJson.valid_flags?.flag2) & 0x04)) failures.push(`flag2=${validJson.valid_flags?.flag2} missing compatible-vibration-v2 bit 0x04`);
    validWire = { wire_hex: wireUsb, wire_bt_hex: wireBt, valid_flags: validJson.valid_flags };
  }
  const invalidArgs = ['command', 'rumble 999 0 100', '--json'];
  const invalidRes = runBridgeCli(cliAbs, invalidArgs);
  const invalidJson = parseJsonLoose(invalidRes.stdout);
  if (invalidRes.code !== 1) failures.push(`invalid command exit=${invalidRes.code} (expected 1)`);
  if (invalidJson === null) {
    failures.push('invalid command did not emit parseable JSON on stdout');
  } else {
    if (invalidJson.ok !== false) failures.push(`invalid command ok=${invalidJson.ok}`);
    if (invalidJson.code !== 'E_RANGE') failures.push(`invalid command code=${invalidJson.code}`);
    if (typeof invalidJson.message !== 'string' || invalidJson.message.length === 0) failures.push('invalid command message missing');
  }
  if (failures.length > 0) {
    return record('commandGrammarCli', 'FAIL', failures.join('; '), {
      failures,
      valid_exit: validRes.code,
      invalid_exit: invalidRes.code,
      valid_stdout: clip(validRes.stdout, 1500),
      invalid_stdout: clip(invalidRes.stdout, 1000),
      invalid_stderr: clip(invalidRes.stderr, 1000),
    });
  }
  return record('commandGrammarCli', 'PASS', 'rumble 200 120 100 -> 48B USB / 78B BT frames; E_RANGE rejected', {
    command: 'node ' + BRIDGE_CLI_REL + ' command "rumble 200 120 100" --json',
    valid: validWire,
  });
}

function writeEvidence() {
  const counts = {
    pass: checks.filter((c) => c.status === 'PASS').length,
    fail: checks.filter((c) => c.status === 'FAIL').length,
    skip: checks.filter((c) => c.status === 'SKIP').length,
  };
  const ok = counts.fail === 0;
  const payload = {
    schema: 'rosebutton.verify.host.v1',
    generated_at: new Date().toISOString(),
    root,
    ok,
    counts,
    checks,
    summary: summaryLines,
  };
  try {
    mkdirSync(path.dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`\nEvidence: ${evidencePath}`);
  } catch (error) {
    console.error(`failed to write evidence JSON ${evidencePath}: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`RESULT: ${ok ? 'PASS' : 'FAIL'} (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip)`);
  process.exitCode = ok ? 0 : 1;
}

function main() {
  try {
    parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`verify-host: ${error.message}\n\n${usage()}`);
    process.exit(2);
  }
  console.log(`rosebuttonapk host verification (root: ${root})`);
  try {
    checkDualsenseBridgeTests();
    checkProfileTool();
    checkSyncAssets();
    const gradleEntry = checkGradle();
    checkAndroidUnitTestResults(gradleEntry);
    const apkEntry = checkApkExists();
    checkApkBadging(apkEntry);
    checkFixturesFormat();
    checkFixtureParityCli();
    checkCommandGrammarCli();
  } catch (error) {
    record('verifyHostUnexpectedError', 'FAIL', `${error.stack || error.message}`);
  }
  writeEvidence();
}

main();
