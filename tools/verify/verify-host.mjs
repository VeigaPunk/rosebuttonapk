#!/usr/bin/env node
// Host-side verification gate for rosebuttonapk.
// Zero dependencies, Node 24 ESM. Never edits repository sources; writes only the
// evidence JSON (default /fast/scratch/rbx-r4/evidence/host-verify.json) and
// scratch directories under /fast/scratch/rbx-r4/tmp (or RBAPK_TMP). Gradle itself
// writes its normal build outputs.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const DEFAULT_EVIDENCE = '/fast/scratch/rbx-r4/evidence/host-verify.json';
const SCRATCH_BASE = process.env.RBAPK_TMP || '/fast/scratch/rbx-r4/tmp';
const GRADLE_TMPDIR = path.join(SCRATCH_BASE, 'verify', 'gradle');
const SELFIMPROVE_TMPDIR = path.join(SCRATCH_BASE, 'verify', 'selfimprove-tmp');
const DEFAULT_ANDROID_HOME = '/home/vgpnk/Android/Sdk';
const GRADLE_TIMEOUT_MS = 900_000;
const BRIDGE_CLI_REL = 'tools/dualsense-bridge/bin/rosebutton-dualsense-bridge.mjs';
const RELEASE_APK_REL = 'dist/rosebuttonapk-0.3.1-release.apk';
const EXPECTED_RELEASE_VERSION_CODE = '6';
const EXPECTED_RELEASE_VERSION_NAME = '0.3.1';
const RELEASE_SIZE_BUDGET = 700_000;
const BASELINE_0_2_2_BYTES = 523_269;
const EXPECTED_RELEASE_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.TRANSMIT_IR',
];

const checks = [];
const summaryLines = [];
let root = DEFAULT_ROOT;
let evidencePath = DEFAULT_EVIDENCE;

function usage() {
  return `usage: node tools/verify/verify-host.mjs [--root <repo-root>] [--evidence <json-path>]\n\nRuns host-side rosebuttonapk verification gates and writes a JSON + human summary.\nOptional slices (bridge tool, profile checker, asset sync, assets verify, xxt browser verify, bridge CLI, self-improve, direction/media, spatial direction, image verify) are reported as SKIP when absent. Release APK checks run when dist/rosebuttonapk-0.3.1-release.apk (or RBAPK_RELEASE_APK) exists, or are required when REQUIRE_RELEASE=1.`;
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

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function findBuildTool(name) {
  const candidates = [];
  const sdks = [...new Set([DEFAULT_ANDROID_HOME, process.env.ANDROID_HOME].filter(Boolean))];
  for (const sdk of sdks) {
    const buildTools = path.join(sdk, 'build-tools');
    if (!existsSync(buildTools)) continue;
    const versions = readdirSync(buildTools)
      .filter((version) => existsSync(path.join(buildTools, version, name)))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const candidate = path.join(buildTools, version, name);
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  const onPath = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0 && onPath.stdout.trim()) candidates.push(name);
  return candidates[0] ?? null;
}

function fileSha256Safe(filePath) {
  try {
    return sha256File(filePath);
  } catch {
    return null;
  }
}

function listZipEntries(filePath) {
  const buf = readFileSync(filePath);
  let eocd = -1;
  const min = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a ZIP archive (EOCD not found)');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new Error('central directory out of bounds');
  const entries = [];
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`central directory entry ${i} malformed`);
    }
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) throw new Error(`central directory entry ${i} name out of bounds`);
    entries.push(buf.toString('utf8', nameStart, nameEnd));
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function approxEqual(a, b, tol = 1e-9) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= tol;
  }
  return a === b;
}

function diffValues(expected, actual, prefix = '', { top = true, tol = 1e-9, diffs = [] } = {}) {
  if (diffs.length >= 8) return diffs;
  if (expected === null || typeof expected !== 'object') {
    if (!approxEqual(expected, actual, tol)) diffs.push(`${prefix || '<root>'}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
    return diffs;
  }
  if (actual === null || typeof actual !== 'object') {
    diffs.push(`${prefix || '<root>'}: expected ${Array.isArray(expected) ? 'array' : 'object'} got ${JSON.stringify(actual)}`);
    return diffs;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      diffs.push(`${prefix}: expected array got object`);
      return diffs;
    }
    if (expected.length !== actual.length) diffs.push(`${prefix}: array length expected ${expected.length} got ${actual.length}`);
    const len = Math.min(expected.length, actual.length);
    for (let i = 0; i < len; i++) diffValues(expected[i], actual[i], `${prefix}[${i}]`, { top: false, tol, diffs });
    return diffs;
  }
  const expectedKeys = Object.keys(expected);
  for (const key of expectedKeys) {
    if (!(key in actual)) {
      diffs.push(`${prefix ? `${prefix}.` : ''}${key}: missing`);
      continue;
    }
    diffValues(expected[key], actual[key], prefix ? `${prefix}.${key}` : key, { top: false, tol, diffs });
  }
  for (const key of Object.keys(actual)) {
    if (key in expected) continue;
    if (top && key === 'extensions') continue;
    diffs.push(`${prefix ? `${prefix}.` : ''}${key}: unexpected field`);
  }
  return diffs;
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
  const env = { RBAPK_TMP: SCRATCH_BASE };
  const args = ['tools/sync-assets.mjs', '--check'];
  const res = runCommand(process.execPath, args, { timeoutMs: 180_000, env });
  const command = formatCommand('node', args);
  const rosebuttonDir = process.env.RB_ROSEBUTTON_DIR ?? null;
  const envNote = rosebuttonDir ? ` (RB_ROSEBUTTON_DIR=${rosebuttonDir})` : '';
  const envRecord = { RB_ROSEBUTTON_DIR: rosebuttonDir, RBAPK_TMP: SCRATCH_BASE };
  if (res.timedOut || res.code !== 0) {
    return record('syncAssetsCheck', 'FAIL', `sync-assets --check failed${envNote} (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      env: envRecord,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  return record('syncAssetsCheck', 'PASS', `assets in sync${envNote}`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    env: envRecord,
    stdout: clip(res.stdout, 2000),
  });
}

function checkSelfImproveTests() {
  const sliceDir = path.join(root, 'tools/selfimprove');
  if (!existsSync(sliceDir)) {
    return record('selfImproveTests', 'SKIP', 'tools/selfimprove not present');
  }
  const testDir = path.join(sliceDir, 'test');
  if (!existsSync(testDir)) {
    return record('selfImproveTests', 'FAIL', 'tools/selfimprove exists but test/ directory is missing');
  }
  const testFiles = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => `tools/selfimprove/test/${name}`);
  if (testFiles.length === 0) {
    return record('selfImproveTests', 'FAIL', 'tools/selfimprove/test exists but has no *.test.mjs files');
  }
  const args = ['--test', '--test-concurrency=1', '--test-reporter=tap', ...testFiles];
  const res = runCommand(process.execPath, args, { timeoutMs: 300_000 });
  const command = formatCommand('node', args);
  const stats = {};
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
    const match = new RegExp(`^# ${key} (\\d+)$`, 'm').exec(res.stdout);
    if (match) stats[key] = Number(match[1]);
  }
  if (res.timedOut || res.code !== 0) {
    return record('selfImproveTests', 'FAIL', `node --test failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (stats.tests === undefined || stats.pass === undefined) {
    return record('selfImproveTests', 'FAIL', 'TAP summary missing from node --test output', {
      command,
      exit_code: res.code,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (stats.tests <= 0 || stats.pass <= 0 || stats.fail !== 0 || (stats.cancelled ?? 0) !== 0) {
    return record('selfImproveTests', 'FAIL', `no effective tests passed (${stats.tests} tests, ${stats.pass} pass, ${stats.fail} fail, ${stats.skipped ?? 0} skipped)`, {
      command,
      exit_code: res.code,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  return record('selfImproveTests', 'PASS', `${stats.tests} tests, ${stats.pass} pass, ${stats.fail} fail, ${stats.skipped ?? 0} skipped`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    stats,
    test_files: testFiles.length,
  });
}

function checkSelfImproveSelftest() {
  const runner = path.join(root, 'tools/selfimprove/run.mjs');
  if (!existsSync(runner)) {
    return record('selfImproveSelftest', 'SKIP', 'tools/selfimprove/run.mjs not present');
  }
  try {
    mkdirSync(SELFIMPROVE_TMPDIR, { recursive: true });
  } catch (error) {
    return record('selfImproveSelftest', 'FAIL', `cannot create scratch dir ${SELFIMPROVE_TMPDIR}: ${error.message}`);
  }
  const outDir = path.join(SELFIMPROVE_TMPDIR, 'selfimprove-out');
  try {
    rmSync(outDir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup of our own scratch output dir
  }
  const args = [runner, '--selftest', '--require-isolation', '--out', outDir];
  const res = runCommand(process.execPath, args, {
    cwd: SELFIMPROVE_TMPDIR,
    env: { TMPDIR: SELFIMPROVE_TMPDIR },
    timeoutMs: 180_000,
  });
  const command = `${formatCommand('node', ['tools/selfimprove/run.mjs', '--selftest', '--require-isolation', '--out', outDir])} (cwd ${SELFIMPROVE_TMPDIR})`;
  let summaryJson = parseJsonLoose(res.stdout);
  if (!summaryJson) {
    const selftestPath = path.join(outDir, 'selftest.json');
    if (existsSync(selftestPath)) summaryJson = parseJsonLoose(readFileSync(selftestPath, 'utf8'));
  }
  if (res.timedOut || res.code !== 0) {
    return record('selfImproveSelftest', 'FAIL', `selftest failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (!summaryJson || typeof summaryJson !== 'object') {
    return record('selfImproveSelftest', 'FAIL', 'selftest exited 0 but no parseable JSON summary was emitted', {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (summaryJson.ok !== true) {
    return record('selfImproveSelftest', 'FAIL', `selftest summary ok=${summaryJson.ok}`, {
      command,
      exit_code: res.code,
      json: summaryJson,
    });
  }
  const schema = typeof summaryJson.schema === 'string' ? summaryJson.schema : '';
  if (!schema.startsWith('rosebutton.selfimprove.')) {
    return record('selfImproveSelftest', 'FAIL', `selftest summary schema=${JSON.stringify(summaryJson.schema)} (expected rosebutton.selfimprove.*)`, {
      command,
      exit_code: res.code,
      json: summaryJson,
    });
  }
  const isolationRaw = summaryJson.isolation
    ?? summaryJson.artifact?.isolation
    ?? summaryJson.isolation_report
    ?? summaryJson.summary?.isolation
    ?? null;
  const reportedIsolation = isolationRaw && typeof isolationRaw === 'object'
    ? (isolationRaw.mode ?? isolationRaw.isolation ?? isolationRaw.type ?? null)
    : isolationRaw;
  if (reportedIsolation !== null && reportedIsolation !== 'bwrap') {
    return record('selfImproveSelftest', 'FAIL', `selftest reported isolation=${JSON.stringify(reportedIsolation)} (expected "bwrap")`, {
      command,
      exit_code: res.code,
      json: summaryJson,
    });
  }
  const checks = Array.isArray(summaryJson.checks) ? summaryJson.checks : null;
  if (!checks || checks.length < 10 || checks.some((c) => !c || c.ok !== true)) {
    return record('selfImproveSelftest', 'FAIL', `selftest summary needs >=10 all-pass checks (checks=${checks ? checks.length : 'null'})`, {
      command,
      exit_code: res.code,
      json: summaryJson,
    });
  }
  const ids = checks.map((c) => String(c.id ?? ''));
  const requiredPatterns = [
    ['wrong_guard_golden', /golden/i],
    ['tamper', /tamper/i],
    ['throwing_candidate', /throw/i],
    ['timeout', /timeout/i],
    ['nonfinite_metrics', /nonfinite|finite|negative_zero|metric/i],
    ['adversarial_engine', /adversarial/i],
  ];
  const missingAdversarial = requiredPatterns.filter(([, re]) => !ids.some((id) => re.test(id))).map(([name]) => name);
  if (missingAdversarial.length > 0) {
    return record('selfImproveSelftest', 'FAIL', `selftest missing required adversarial checks: ${missingAdversarial.join(', ')}`, {
      command,
      exit_code: res.code,
      json: summaryJson,
    });
  }
  return record('selfImproveSelftest', 'PASS', `adversarial selftest exit 0 with --require-isolation (bwrap enforced): ${checks.length}/${checks.length} checks ok incl. required adversarial set (${res.duration_ms} ms)`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    isolation: 'bwrap',
    isolation_enforced: true,
    isolation_reported: reportedIsolation,
    json: summaryJson,
    stdout_tail: clip(res.stdout, 2500),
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
  // Round-2 production bridge files must be covered by named JUnit suites when present.
  const bridgeDir = path.join(root, 'app/src/main/java/dev/rosebutton/apk/bridge');
  const suiteBlob = suites.join(' ');
  const missingSuites = [];
  if (existsSync(path.join(bridgeDir, 'Spatial.kt')) && !/SpatialTest\b/.test(suiteBlob)) missingSuites.push('SpatialTest');
  if (existsSync(path.join(bridgeDir, 'OpenDesignModels.kt')) && !/OpenDesign\w*Test\b/.test(suiteBlob)) missingSuites.push('OpenDesign*Test');
  if (existsSync(path.join(bridgeDir, 'Settings.kt')) && !/Settings\w*Test\b/.test(suiteBlob)) missingSuites.push('Settings*Test');
  if (missingSuites.length > 0) {
    return record('androidUnitTests', 'FAIL', `missing required round-2 test suites: ${missingSuites.join(', ')} (${detail})`, { suites, tests, failures, errors, skipped, missing_suites: missingSuites });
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
  return findBuildTool('aapt2');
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

function checkSpatialFixturesParity() {
  const expectedPath = path.join(root, 'fixtures/spatial/expected.json');
  if (!existsSync(expectedPath)) {
    if (existsSync(path.join(root, 'tools/dualsense-bridge/src/spatial.mjs'))) {
      return record('spatialFixturesParity', 'FAIL', 'spatial implementation present but fixtures/spatial/expected.json is missing');
    }
    return record('spatialFixturesParity', 'SKIP', 'fixtures/spatial/expected.json not present');
  }
  const cliAbs = path.join(root, BRIDGE_CLI_REL);
  if (!existsSync(cliAbs)) {
    return record('spatialFixturesParity', 'FAIL', `fixtures/spatial/expected.json exists but ${BRIDGE_CLI_REL} is missing`);
  }
  let raw;
  try {
    raw = JSON.parse(readFileSync(expectedPath, 'utf8'));
  } catch (error) {
    return record('spatialFixturesParity', 'FAIL', `cannot parse fixtures/spatial/expected.json: ${error.message}`);
  }
  let entries = [];
  if (Array.isArray(raw)) entries = raw;
  else if (raw && Array.isArray(raw.fixtures)) entries = raw.fixtures;
  else if (raw && Array.isArray(raw.entries)) entries = raw.entries;
  else if (raw && raw.fixtures && typeof raw.fixtures === 'object') {
    entries = Object.entries(raw.fixtures).map(([name, value]) => ({ name, ...(value && typeof value === 'object' ? value : { text: value }) }));
  } else if (raw && typeof raw === 'object') {
    const metaKeys = new Set(['schema', 'generated_at', 'source', 'count', 'tolerance', 'golden_sha256', 'extensions']);
    entries = Object.entries(raw)
      .filter(([name, value]) => !metaKeys.has(name) && value !== null && (typeof value === 'object' || typeof value === 'string'))
      .map(([name, value]) => ({ name, ...(value && typeof value === 'object' ? value : { text: value }) }));
  }
  const normalizeName = (name) => String(name ?? '').replace(/\.hex$/i, '');
  const expectedByName = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const name = normalizeName(entry.name ?? entry.fixture ?? entry.id);
    if (!name) continue;
    expectedByName.set(name, entry);
  }
  const fixtureDir = path.join(root, 'fixtures');
  const fixtureNames = existsSync(fixtureDir)
    ? readdirSync(fixtureDir).filter((name) => name.endsWith('.hex') && name !== 'calibration.hex').map(normalizeName).sort()
    : [];
  const failures = [];
  if (fixtureNames.length !== 39) failures.push(`expected 39 report fixtures, found ${fixtureNames.length}`);
  for (const name of fixtureNames) {
    if (!expectedByName.has(name)) failures.push(`fixture ${name} has no golden entry`);
  }
  for (const name of expectedByName.keys()) {
    if (!fixtureNames.includes(name)) failures.push(`golden entry ${name} has no fixture file`);
  }
  const results = [];
  let passed = 0;
  const runSpatial = (args) => runBridgeCli(cliAbs, args, 30_000);
  if (failures.length === 0) {
    for (const name of fixtureNames) {
      const entry = expectedByName.get(name);
      const expectedText = entry.text ?? entry.line ?? entry.output ?? null;
      const expectedDetails = entry.details ?? entry.spatial ?? entry.snapshot ?? null;
      if (expectedText === null && expectedDetails === null) {
        failures.push(`${name}: golden entry has neither text nor snapshot`);
        continue;
      }
      let res = null;
      let json = null;
      const attemptArgSets = [
        ['spatial', '--input', `@fixtures/${name}.hex`, '--calibration', '@fixtures/calibration.hex', '--json'],
        ['spatial', '--input', `@fixtures/${name}.hex`, '--calibration', 'fixtures/calibration.hex', '--json'],
        ['spatial', `@fixtures/${name}.hex`, '--calibration', '@fixtures/calibration.hex', '--json'],
        ['spatial', `@fixtures/${name}.hex`, '--calibration', 'fixtures/calibration.hex', '--json'],
      ];
      for (const attemptArgs of attemptArgSets) {
        const attemptRes = runSpatial(attemptArgs);
        const attemptJson = parseJsonLoose(attemptRes.stdout);
        res = attemptRes;
        json = attemptJson;
        if (attemptRes.code === 0 && attemptJson !== null) break;
      }
      const fixtureFailures = [];
      if (!res || res.code !== 0 || json === null) {
        fixtureFailures.push(`spatial CLI failed (exit ${res?.code}, json=${json !== null})`);
        failures.push(`${name}: ${fixtureFailures[0]}`);
        results.push({ fixture: name, ok: false, failures: fixtureFailures, stderr: clip(res.stderr, 400) });
        continue;
      }
      if (json.ok !== true) fixtureFailures.push(`ok=${json.ok} code=${json.code ?? ''}`);
      const actualText = json.text ?? json.line ?? null;
      const actualDetails = json.spatial ?? json.details ?? json.snapshot ?? null;
      if (expectedText !== null && actualText !== expectedText) {
        fixtureFailures.push(`text mismatch: expected ${JSON.stringify(String(expectedText).slice(0, 120))} got ${JSON.stringify(String(actualText).slice(0, 120))}`);
      }
      if (expectedDetails !== null) {
        if (actualDetails === null) {
          fixtureFailures.push('spatial snapshot missing');
        } else {
          const diffs = diffValues(expectedDetails, actualDetails, '', { top: true, tol: 1e-9 });
          if (diffs.length > 0) fixtureFailures.push(...diffs.slice(0, 4));
        }
      }
      if (fixtureFailures.length > 0) {
        failures.push(`${name}: ${fixtureFailures.join('; ')}`);
        results.push({ fixture: name, ok: false, failures: fixtureFailures });
      } else {
        passed++;
        results.push({ fixture: name, ok: true });
      }
    }
  }
  if (failures.length > 0) {
    return record('spatialFixturesParity', 'FAIL', `${passed}/${fixtureNames.length} fixtures match; ${failures.slice(0, 4).join(' | ')}`, {
      golden: 'fixtures/spatial/expected.json',
      golden_sha256: fileSha256Safe(expectedPath),
      fixtures: fixtureNames.length,
      passed,
      failures: failures.slice(0, 20),
      results: results.filter((r) => !r.ok).slice(0, 10),
    });
  }
  if (passed !== fixtureNames.length || fixtureNames.length !== 39) {
    return record('spatialFixturesParity', 'FAIL', `only ${passed}/${fixtureNames.length} fixtures matched (expected 39)`, {
      golden: 'fixtures/spatial/expected.json',
      fixtures: fixtureNames.length,
      passed,
      failures: failures.slice(0, 20),
    });
  }
  return record('spatialFixturesParity', 'PASS', `${passed}/${fixtureNames.length} fixtures match golden text + snapshot (tol 1e-9)`, {
    golden: 'fixtures/spatial/expected.json',
    golden_sha256: fileSha256Safe(expectedPath),
    fixtures: fixtureNames.length,
    passed,
    tolerance: 1e-9,
  });
}

function checkImageVerify() {
  const script = path.join(root, 'tools/verify/verify-image.mjs');
  if (!existsSync(script)) {
    return record('imageVerify', 'SKIP', 'tools/verify/verify-image.mjs not present');
  }
  const imageEvidence = path.join(path.dirname(evidencePath), 'image-verify.json');
  const args = ['tools/verify/verify-image.mjs', '--root', root, '--evidence', imageEvidence];
  const res = runCommand(process.execPath, args, { cwd: root, timeoutMs: 180_000 });
  const command = formatCommand('node', args);
  const parsed = existsSync(imageEvidence) ? parseJsonLoose(readFileSync(imageEvidence, 'utf8')) : null;
  if (res.timedOut || res.code !== 0) {
    return record('imageVerify', 'FAIL', `verify-image.mjs failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: imageEvidence,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (!parsed || parsed.ok !== true) {
    return record('imageVerify', 'FAIL', 'verify-image.mjs exited 0 but evidence is missing or ok!=true', {
      command,
      exit_code: res.code,
      evidence: imageEvidence,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const counts = parsed.counts ?? {};
  if (parsed.mode !== 'offline') {
    return record('imageVerify', 'FAIL', `verify-image evidence mode=${parsed.mode} (expected offline default gate)`, {
      command,
      exit_code: res.code,
      evidence: imageEvidence,
      counts,
    });
  }
  const imageChecks = Array.isArray(parsed.checks) ? parsed.checks : [];
  const editsCheck = imageChecks.find((entry) => entry && entry.id === 'imageEditsDryRun');
  if ((counts.fail ?? 0) !== 0 || (counts.skip ?? 0) !== 0 || (counts.pass ?? 0) < 13 || editsCheck?.status !== 'PASS') {
    return record('imageVerify', 'FAIL', `verify-image evidence counts/checks unexpected: pass=${counts.pass} fail=${counts.fail} skip=${counts.skip} imageEditsDryRun=${editsCheck?.status ?? 'missing'} (need >=13 pass, 0 fail, 0 skip, imageEditsDryRun PASS)`, {
      command,
      exit_code: res.code,
      evidence: imageEvidence,
      counts,
    });
  }
  return record('imageVerify', 'PASS', `offline image checks: ${counts.pass ?? 0} pass, ${counts.fail ?? 0} fail, ${counts.skip ?? 0} skip`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    evidence: imageEvidence,
    counts,
  });
}

function checkAssetsVerify() {
  const script = path.join(root, 'tools/verify/verify-assets.mjs');
  if (!existsSync(script)) {
    return record('assetsVerify', 'SKIP', 'tools/verify/verify-assets.mjs not present');
  }
  const out = path.join(path.dirname(evidencePath), 'assets-verify.json');
  try {
    rmSync(out, { force: true });
  } catch {
    // best-effort cleanup of our own evidence file
  }
  const args = ['tools/verify/verify-assets.mjs', '--root', root, '--evidence', out];
  const res = runCommand(process.execPath, args, { cwd: root, timeoutMs: 180_000 });
  const command = formatCommand('node', args);
  if (res.timedOut || res.code !== 0) {
    return record('assetsVerify', 'FAIL', `verify-assets.mjs failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const parsed = existsSync(out) ? parseJsonLoose(readFileSync(out, 'utf8')) : null;
  if (!parsed || typeof parsed !== 'object' || parsed.ok !== true) {
    return record('assetsVerify', 'FAIL', 'verify-assets.mjs exited 0 but evidence is missing or ok!=true', {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const counts = parsed.counts ?? {};
  if ((counts.fail ?? 0) !== 0 || (counts.pass ?? 0) <= 0) {
    return record('assetsVerify', 'FAIL', `verify-assets evidence counts unexpected: pass=${counts.pass} fail=${counts.fail} skip=${counts.skip} (need pass>0, fail=0)`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      counts,
    });
  }
  return record('assetsVerify', 'PASS', `assets checks: ${counts.pass} pass, ${counts.fail} fail, ${counts.skip ?? 0} skip`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    evidence: out,
    counts,
  });
}

function checkXxtBrowserVerify() {
  const script = path.join(root, 'tools/verify/verify-xxt-browser.mjs');
  if (!existsSync(script)) {
    return record('xxtBrowserVerify', 'SKIP', 'tools/verify/verify-xxt-browser.mjs not present');
  }
  const out = path.join(path.dirname(evidencePath), 'xxt-browser-verify.json');
  try {
    rmSync(out, { force: true });
  } catch {
    // best-effort cleanup of our own evidence file
  }
  const args = ['tools/verify/verify-xxt-browser.mjs', '--root', root, '--evidence', out];
  const res = runCommand(process.execPath, args, {
    cwd: root,
    env: { RBAPK_TMP: SCRATCH_BASE },
    timeoutMs: 180_000,
  });
  const command = formatCommand('node', args);
  const output = `${res.stderr || ''}${res.stdout || ''}`;
  if (res.code === 2 && /No Chromium\/Chrome binary found/i.test(output)) {
    return record('xxtBrowserVerify', 'SKIP', 'Chromium/Chrome binary not found (missing prerequisite for verify-xxt-browser.mjs)', {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stderr: clip(res.stderr, 1200),
    });
  }
  if (res.timedOut || res.code !== 0) {
    return record('xxtBrowserVerify', 'FAIL', `verify-xxt-browser.mjs failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const parsed = existsSync(out) ? parseJsonLoose(readFileSync(out, 'utf8')) : null;
  if (!parsed || typeof parsed !== 'object' || parsed.ok !== true) {
    return record('xxtBrowserVerify', 'FAIL', 'verify-xxt-browser.mjs exited 0 but evidence is missing or ok!=true', {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  const counts = parsed.counts ?? {};
  if ((counts.fail ?? 0) !== 0 || (counts.pass ?? 0) <= 0) {
    return record('xxtBrowserVerify', 'FAIL', `verify-xxt-browser evidence counts unexpected: pass=${counts.pass} fail=${counts.fail} skip=${counts.skip} (need pass>0, fail=0)`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence: out,
      counts,
    });
  }
  return record('xxtBrowserVerify', 'PASS', `xxt browser checks: ${counts.pass} pass, ${counts.fail} fail, ${counts.skip ?? 0} skip (${parsed.chromium ?? 'chromium'})`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    evidence: out,
    counts,
    chromium: parsed.chromium ?? null,
  });
}

function checkSpatialDirectionTests() {
  const testRel = 'tools/dualsense-bridge/test/spatial-direction.test.mjs';
  const testAbs = path.join(root, testRel);
  if (!existsSync(path.join(root, 'tools/dualsense-bridge'))) {
    return record('spatialDirectionTests', 'SKIP', 'tools/dualsense-bridge not present');
  }
  if (!existsSync(testAbs)) {
    return record('spatialDirectionTests', 'FAIL', `${testRel} missing`);
  }
  const args = ['--test', '--test-reporter=tap', testRel];
  const res = runCommand(process.execPath, args, { timeoutMs: 120_000 });
  const command = formatCommand('node', args);
  const stats = {};
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped']) {
    const match = new RegExp(`^# ${key} (\\d+)$`, 'm').exec(res.stdout);
    if (match) stats[key] = Number(match[1]);
  }
  if (res.timedOut || res.code !== 0) {
    return record('spatialDirectionTests', 'FAIL', `node --test failed (exit ${res.code ?? res.error ?? res.signal})`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  if (stats.tests === undefined || stats.pass === undefined || stats.tests < 10 || stats.pass < 10 || (stats.fail ?? 0) !== 0 || (stats.cancelled ?? 0) !== 0) {
    return record('spatialDirectionTests', 'FAIL', `expected >=10 passing spatial-direction tests (${JSON.stringify(stats)})`, {
      command,
      exit_code: res.code,
      stats,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
  return record('spatialDirectionTests', 'PASS', `${stats.tests} tests, ${stats.pass} pass, ${stats.fail ?? 0} fail, ${stats.skipped ?? 0} skipped`, {
    command,
    exit_code: res.code,
    duration_ms: res.duration_ms,
    stats,
  });
}

function checkDirectionMedia() {
  const script = path.join(root, 'tools/verify/verify-direction-media.mjs');
  const ids = ['directionCatalog', 'mediaMockMatrix', 'imageEditsDryRun', 'signedUploadLoopback', 'mediaParity'];
  if (!existsSync(script)) {
    for (const id of ids) record(id, 'SKIP', 'tools/verify/verify-direction-media.mjs not present');
    return;
  }
  const evidence = path.join(path.dirname(evidencePath), 'direction-media-verify.json');
  const args = ['tools/verify/verify-direction-media.mjs', '--root', root, '--evidence', evidence, '--scratch', SCRATCH_BASE];
  const res = runCommand(process.execPath, args, { cwd: root, timeoutMs: 300_000 });
  const command = formatCommand('node', args);
  const parsed = existsSync(evidence) ? parseJsonLoose(readFileSync(evidence, 'utf8')) : null;
  if (!parsed || !Array.isArray(parsed.checks)) {
    const detail = `verify-direction-media.mjs produced no parseable evidence (exit ${res.code ?? res.error ?? res.signal}): ${clip(res.stderr || res.stdout, 1200)}`;
    for (const id of ids) record(id, 'FAIL', detail, { command, exit_code: res.code, duration_ms: res.duration_ms, evidence });
    return;
  }
  const byId = new Map(parsed.checks.map((entry) => [entry.id, entry]));
  let recordedPass = 0;
  for (const id of ids) {
    const entry = byId.get(id);
    if (!entry) {
      record(id, 'FAIL', `missing from direction-media evidence (exit ${res.code ?? res.error ?? res.signal})`, {
        command,
        exit_code: res.code,
        duration_ms: res.duration_ms,
        evidence,
      });
      continue;
    }
    const extra = {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      evidence,
    };
    if (Array.isArray(entry.failures) && entry.failures.length) extra.failures = entry.failures.slice(0, 20);
    if (Array.isArray(entry.cases)) extra.cases = entry.cases;
    if (entry.live_platforms_compared !== undefined) extra.live_platforms_compared = entry.live_platforms_compared;
    if (entry.plan_cases !== undefined) extra.plan_cases = entry.plan_cases;
    if (entry.dry_runs !== undefined) extra.dry_runs = entry.dry_runs;
    if (entry.loopback_posts !== undefined) extra.loopback_posts = entry.loopback_posts;
    if (entry.ledger_after !== undefined) extra.ledger_after = entry.ledger_after;
    if (entry.pre_submit_ledger !== undefined) extra.pre_submit_ledger = entry.pre_submit_ledger;
    if (entry.harness_compiled !== undefined) extra.harness_compiled = entry.harness_compiled;
    if (entry.edit_dry_run !== undefined) extra.edit_dry_run = entry.edit_dry_run;
    if (entry.mask_without_reference !== undefined) extra.mask_without_reference = entry.mask_without_reference;
    if (entry.upload_flow !== undefined) extra.upload_flow = entry.upload_flow;
    const status = ['PASS', 'FAIL', 'SKIP'].includes(entry.status) ? entry.status : 'FAIL';
    record(id, status, entry.detail, extra);
    if (status === 'PASS') recordedPass += 1;
  }
  if ((res.timedOut || res.code !== 0) && recordedPass === ids.length) {
    record('directionMediaScript', 'FAIL', `verify-direction-media.mjs exited ${res.code ?? res.error ?? res.signal} despite all sub-checks PASS`, {
      command,
      exit_code: res.code,
      duration_ms: res.duration_ms,
      stdout: clip(res.stdout),
      stderr: clip(res.stderr),
    });
  }
}

function checkReleaseApk() {
  const envApk = process.env.RBAPK_RELEASE_APK;
  const apk = envApk ? path.resolve(root, envApk) : path.join(root, RELEASE_APK_REL);
  const required = process.env.REQUIRE_RELEASE === '1' || Boolean(envApk);
  const skipOthers = (detail) => {
    record('releaseApkSize', 'SKIP', detail);
    record('releaseApkEntries', 'SKIP', detail);
    record('releaseApkMetadata', 'SKIP', detail);
    record('releaseApkSignature', 'SKIP', detail);
    record('releaseApkZipalign', 'SKIP', detail);
    record('releaseApkBadging', 'SKIP', detail);
  };
  if (!existsSync(apk)) {
    if (required) {
      record('releaseApkExists', 'FAIL', `release APK not found: ${apk}${envApk ? ' (RBAPK_RELEASE_APK is set)' : ' (REQUIRE_RELEASE=1)'}`, { apk });
      skipOthers('release APK missing');
    } else {
      record('releaseApkExists', 'SKIP', `release APK not present: ${apk} (set RBAPK_RELEASE_APK or REQUIRE_RELEASE=1 to require)`);
      skipOthers('release APK not present');
    }
    return;
  }
  let st;
  try {
    st = statSync(apk);
  } catch (error) {
    record('releaseApkExists', 'FAIL', `cannot stat release APK: ${error.message}`, { apk });
    skipOthers('release APK unreadable');
    return;
  }
  if (!st.isFile() || st.size <= 0) {
    record('releaseApkExists', 'FAIL', 'release APK is empty or not a file', { apk });
    skipOthers('release APK invalid');
    return;
  }
  const sha256 = fileSha256Safe(apk);
  record('releaseApkExists', 'PASS', `${st.size} bytes sha256=${sha256}`, {
    apk,
    bytes: st.size,
    sha256,
    mtime: st.mtime.toISOString(),
  });

  // Signed APK size budget + delta vs 0.2.2
  const sizeDelta = st.size - BASELINE_0_2_2_BYTES;
  const sizeDetail = `${st.size} bytes (budget <= ${RELEASE_SIZE_BUDGET}; delta ${sizeDelta >= 0 ? '+' : ''}${sizeDelta} B vs 0.2.2 ${BASELINE_0_2_2_BYTES} B)`;
  if (st.size > RELEASE_SIZE_BUDGET) {
    record('releaseApkSize', 'FAIL', `${sizeDetail} exceeds budget`, {
      apk,
      size_bytes: st.size,
      size_budget: RELEASE_SIZE_BUDGET,
      baseline_0_2_2_bytes: BASELINE_0_2_2_BYTES,
      size_delta_bytes: sizeDelta,
    });
  } else {
    record('releaseApkSize', 'PASS', sizeDetail, {
      apk,
      size_bytes: st.size,
      size_budget: RELEASE_SIZE_BUDGET,
      baseline_0_2_2_bytes: BASELINE_0_2_2_BYTES,
      size_delta_bytes: sizeDelta,
      size_delta_percent: Number(((sizeDelta / BASELINE_0_2_2_BYTES) * 100).toFixed(3)),
    });
  }

  // ZIP entry check: zero native lib/ entries
  let zipEntries = null;
  let libEntries = null;
  try {
    zipEntries = listZipEntries(apk);
    libEntries = zipEntries.filter((name) => name.startsWith('lib/'));
    if (libEntries.length > 0) {
      record('releaseApkEntries', 'FAIL', `release APK contains ${libEntries.length} native lib/ entries: ${libEntries.slice(0, 6).join(', ')}`, {
        apk,
        zip_entry_count: zipEntries.length,
        lib_entries: libEntries,
      });
    } else {
      record('releaseApkEntries', 'PASS', `${zipEntries.length} ZIP entries, 0 lib/ native entries`, {
        apk,
        zip_entry_count: zipEntries.length,
        lib_entries: [],
      });
    }
  } catch (error) {
    record('releaseApkEntries', 'FAIL', `cannot inspect release APK ZIP entries: ${error.message}`, { apk });
  }

  // Release metadata JSON (dist/<stem>.json) must match the APK and record the budget contract.
  const metaPath = apk.replace(/\.apk$/i, '.json');
  if (!existsSync(metaPath)) {
    record('releaseApkMetadata', 'FAIL', `release metadata JSON missing: ${metaPath}`, { apk, metadata: metaPath });
  } else {
    let meta;
    try {
      meta = parseJsonLoose(readFileSync(metaPath, 'utf8'));
    } catch (error) {
      meta = null;
    }
    if (!meta || typeof meta !== 'object') {
      record('releaseApkMetadata', 'FAIL', `release metadata JSON unreadable: ${metaPath}`, { apk, metadata: metaPath });
    } else {
      const expectedPerms = [...EXPECTED_RELEASE_PERMISSIONS].sort();
      const metaPerms = Array.isArray(meta.permissions) ? [...meta.permissions].sort() : null;
      const problems = [];
      if (meta.package !== 'dev.rosebutton.apk') problems.push(`package=${meta.package}`);
      if (meta.version_code !== Number(EXPECTED_RELEASE_VERSION_CODE)) problems.push(`version_code=${meta.version_code}`);
      if (meta.version_name !== EXPECTED_RELEASE_VERSION_NAME) problems.push(`version_name=${meta.version_name}`);
      if (meta.bytes !== st.size || meta.size_bytes !== st.size) problems.push(`bytes/size_bytes=${meta.bytes}/${meta.size_bytes} != ${st.size}`);
      if (meta.sha256 !== sha256) problems.push(`sha256 mismatch (${meta.sha256})`);
      if (meta.size_budget !== RELEASE_SIZE_BUDGET) problems.push(`size_budget=${meta.size_budget} (expected ${RELEASE_SIZE_BUDGET})`);
      if (!metaPerms || JSON.stringify(metaPerms) !== JSON.stringify(expectedPerms)) problems.push(`permissions=${JSON.stringify(meta.permissions)}`);
      if (!Array.isArray(meta.lib_entries) || meta.lib_entries.length !== 0) problems.push(`lib_entries=${JSON.stringify(meta.lib_entries)}`);
      if (meta.baseline_0_2_2_bytes !== BASELINE_0_2_2_BYTES) problems.push(`baseline_0_2_2_bytes=${meta.baseline_0_2_2_bytes}`);
      if (meta.size_delta_vs_0_2_2_bytes !== sizeDelta) problems.push(`size_delta_vs_0_2_2_bytes=${meta.size_delta_vs_0_2_2_bytes} (expected ${sizeDelta})`);
      if (meta.debuggable !== false) problems.push(`debuggable=${meta.debuggable}`);
      if (meta.artifact !== undefined && meta.artifact !== path.basename(apk)) problems.push(`artifact=${meta.artifact} (expected ${path.basename(apk)})`);
      const metaExtra = {
        apk,
        metadata: metaPath,
        version_name: meta.version_name,
        version_code: meta.version_code,
        size_bytes: meta.size_bytes,
        size_budget: meta.size_budget,
        permissions: meta.permissions,
        lib_entries: meta.lib_entries,
        size_delta_vs_0_2_2_bytes: meta.size_delta_vs_0_2_2_bytes,
        size_delta_vs_0_2_2_percent: meta.size_delta_vs_0_2_2_percent,
      };
      if (problems.length) {
        record('releaseApkMetadata', 'FAIL', problems.join('; '), { ...metaExtra, problems });
      } else {
        record('releaseApkMetadata', 'PASS', `${meta.version_name} (${meta.version_code}) size=${meta.size_bytes}/${meta.size_budget} delta=${meta.size_delta_vs_0_2_2_bytes >= 0 ? '+' : ''}${meta.size_delta_vs_0_2_2_bytes} B permissions=${meta.permissions.join(',')} lib_entries=[]`, metaExtra);
      }
    }
  }

  // Signature
  const apksigner = findBuildTool('apksigner');
  if (!apksigner) {
    record('releaseApkSignature', 'FAIL', `apksigner not found under ${process.env.ANDROID_HOME || DEFAULT_ANDROID_HOME}/build-tools or PATH`);
  } else {
    const args = ['verify', '--verbose', '--print-certs', '--min-sdk-version', '29', apk];
    const res = runCommand(apksigner, args, { timeoutMs: 60_000 });
    const command = formatCommand(apksigner, args);
    if (res.timedOut || res.code !== 0) {
      record('releaseApkSignature', 'FAIL', `apksigner verify failed (exit ${res.code ?? res.error ?? res.signal})`, {
        command,
        exit_code: res.code,
        stdout: clip(res.stdout, 2500),
        stderr: clip(res.stderr, 2500),
      });
    } else {
      const out = `${res.stdout}\n${res.stderr}`;
      const scheme = {};
      for (const match of out.matchAll(/Verified using v(\d+) scheme[^:]*:\s*(true|false)/g)) {
        scheme[`v${match[1]}`] = match[2] === 'true';
      }
      const dn = /Signer #1 certificate DN:\s*(.+)/.exec(out)?.[1]?.trim() ?? null;
      const certSha256 = /Signer #1 certificate SHA-256 digest:\s*([0-9a-f]{64})/i.exec(out)?.[1]?.toLowerCase() ?? null;
      const problems = [];
      if (!scheme.v3) problems.push(`no v3 signature (${JSON.stringify(scheme)})`);
      if (!dn) problems.push('signer DN missing');
      if (dn && /android debug/i.test(dn)) problems.push(`signer DN is Android Debug (${dn})`);
      if (problems.length > 0) {
        record('releaseApkSignature', 'FAIL', problems.join('; '), {
          command,
          exit_code: res.code,
          scheme,
          signer_dn: dn,
          cert_sha256: certSha256,
          stdout: clip(res.stdout, 2500),
          stderr: clip(res.stderr, 1500),
        });
      } else {
        record('releaseApkSignature', 'PASS', `v2=${Boolean(scheme.v2)} v3=${Boolean(scheme.v3)} DN=${dn} cert_sha256=${certSha256}`, {
          command,
          exit_code: res.code,
          scheme,
          signer_dn: dn,
          cert_sha256: certSha256,
        });
      }
    }
  }

  // zipalign
  const zipalign = findBuildTool('zipalign');
  if (!zipalign) {
    record('releaseApkZipalign', 'FAIL', `zipalign not found under ${process.env.ANDROID_HOME || DEFAULT_ANDROID_HOME}/build-tools or PATH`);
  } else {
    const args = ['-c', '-P', '16', '-v', '4', apk];
    const res = runCommand(zipalign, args, { timeoutMs: 60_000 });
    const command = formatCommand(zipalign, args);
    if (res.timedOut || res.code !== 0 || !/Verification successful/i.test(`${res.stdout}${res.stderr}`)) {
      record('releaseApkZipalign', 'FAIL', `zipalign -c -P 16 -v 4 failed (exit ${res.code ?? res.error ?? res.signal})`, {
        command,
        exit_code: res.code,
        stdout: clip(res.stdout, 1500),
        stderr: clip(res.stderr, 1500),
      });
    } else {
      record('releaseApkZipalign', 'PASS', 'zipalign -c -P 16 -v 4 verification successful', {
        command,
        exit_code: res.code,
        stdout: clip(res.stdout, 800),
      });
    }
  }

  // Badging
  const aapt2 = findAapt2();
  if (!aapt2) {
    record('releaseApkBadging', 'FAIL', `aapt2 not found under ${process.env.ANDROID_HOME || DEFAULT_ANDROID_HOME}/build-tools or PATH`);
  } else {
    const args = ['dump', 'badging', apk];
    const res = runCommand(aapt2, args, { timeoutMs: 60_000 });
    const command = formatCommand(aapt2, args);
    if (res.timedOut || res.code !== 0) {
      record('releaseApkBadging', 'FAIL', `aapt2 dump badging failed (exit ${res.code ?? res.error ?? res.signal})`, {
        command,
        exit_code: res.code,
        stderr: clip(res.stderr, 1500),
      });
    } else {
      const text = res.stdout;
      const pkg = /package: name='([^']+)'/.exec(text)?.[1] ?? null;
      const versionCode = /versionCode='(\d+)'/.exec(text)?.[1] ?? null;
      const versionName = /versionName='([^']+)'/.exec(text)?.[1] ?? null;
      const minSdk = /minSdkVersion:'(\d+)'/.exec(text)?.[1] ?? null;
      const targetSdk = /targetSdkVersion:'(\d+)'/.exec(text)?.[1] ?? null;
      const launchable = /launchable-activity: name='([^']+)'/.exec(text)?.[1] ?? null;
      const debuggable = /^application-debuggable\b/m.test(text);
      const permissions = [...text.matchAll(/^uses-permission(?:-sdk-\d+)?: name='([^']+)'\s*$/gm)].map((m) => m[1]).sort();
      const expectedPermissions = [...EXPECTED_RELEASE_PERMISSIONS].sort();
      const missingPermissions = expectedPermissions.filter((p) => !permissions.includes(p));
      const extraPermissions = permissions.filter((p) => !expectedPermissions.includes(p));
      const problems = [];
      if (pkg !== 'dev.rosebutton.apk') problems.push(`package=${pkg}`);
      if (minSdk !== '29') problems.push(`minSdk=${minSdk}`);
      if (targetSdk !== '36') problems.push(`targetSdk=${targetSdk}`);
      if (!(launchable === 'dev.rosebutton.apk.MainActivity' || launchable === 'dev.rosebutton.apk/.MainActivity')) problems.push(`launchable=${launchable}`);
      if (versionCode !== EXPECTED_RELEASE_VERSION_CODE) problems.push(`versionCode=${versionCode} (expected ${EXPECTED_RELEASE_VERSION_CODE})`);
      if (versionName !== EXPECTED_RELEASE_VERSION_NAME) problems.push(`versionName=${versionName} (expected ${EXPECTED_RELEASE_VERSION_NAME})`);
      if (debuggable) problems.push('application-debuggable present');
      if (missingPermissions.length > 0) problems.push(`missing permissions: ${missingPermissions.join(',')}`);
      if (extraPermissions.length > 0) problems.push(`unexpected permissions: ${extraPermissions.join(',')}`);
      const extra = { package: pkg, versionCode, versionName, minSdk, targetSdk, launchable, debuggable, permissions, aapt2 };
      if (problems.length > 0) {
        record('releaseApkBadging', 'FAIL', problems.join('; '), { command, ...extra, problems });
      } else {
        record('releaseApkBadging', 'PASS', `package=${pkg} ${versionName} (${versionCode}) minSdk=${minSdk} targetSdk=${targetSdk} launchable=${launchable} debuggable=false permissions=${permissions.join(',')}`, { command, ...extra });
      }
    }
  }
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
    schema: 'rosebutton.verify.host.v2',
    generated_at: new Date().toISOString(),
    root,
    ok,
    counts,
    checks,
    summary: summaryLines,
    artifacts: {
      image_verify: path.join(path.dirname(evidencePath), 'image-verify.json'),
      assets_verify: path.join(path.dirname(evidencePath), 'assets-verify.json'),
      xxt_browser_verify: path.join(path.dirname(evidencePath), 'xxt-browser-verify.json'),
      direction_media_verify: path.join(path.dirname(evidencePath), 'direction-media-verify.json'),
      release_apk: process.env.RBAPK_RELEASE_APK ? path.resolve(root, process.env.RBAPK_RELEASE_APK) : path.join(root, RELEASE_APK_REL),
    },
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
    checkSelfImproveTests();
    checkSelfImproveSelftest();
    checkProfileTool();
    checkSyncAssets();
    const gradleEntry = checkGradle();
    checkAndroidUnitTestResults(gradleEntry);
    const apkEntry = checkApkExists();
    checkApkBadging(apkEntry);
    checkFixturesFormat();
    checkFixtureParityCli();
    checkSpatialFixturesParity();
    checkCommandGrammarCli();
    checkImageVerify();
    checkAssetsVerify();
    checkXxtBrowserVerify();
    checkSpatialDirectionTests();
    checkDirectionMedia();
    checkReleaseApk();
  } catch (error) {
    record('verifyHostUnexpectedError', 'FAIL', `${error.stack || error.message}`);
  }
  writeEvidence();
}

main();
