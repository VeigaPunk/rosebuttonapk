// node --test tools/selfimprove/test/run.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  EXIT_GUARD,
  EXIT_ISOLATION,
  EXIT_OK,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  DriverError,
  median,
  resolveIsolation,
  validateDuration,
  validateHistoryEntries,
  validateMetric,
} from "../run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolsDir = path.resolve(here, "..");
const runScript = path.join(toolsDir, "run.mjs");
const genGoldenScript = path.join(toolsDir, "gen-golden.mjs");
const candidates = path.join(toolsDir, "candidates");
const testBase = path.join(toolsDir, `.test-out-${process.pid}`);
let counter = 0;

function tempOut(name) {
  counter += 1;
  const dir = path.join(testBase, `${name}-${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test.after(() => {
  fs.rmSync(testBase, { recursive: true, force: true });
});

function runCli(args, options = {}) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [runScript, ...args], {
    encoding: "utf8",
    timeout: options.timeout ?? 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { ...result, elapsedMs: Date.now() - started };
}

test("CLI clean run keeps all four candidates, prints JSON and writes summary/history", () => {
  const out = tempOut("clean");
  const run = runCli(["--out", out, "--iterations", "24"]);
  assert.equal(run.status, EXIT_OK, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.schema, "rosebutton.selfimprove.v1");
  assert.ok(summary.isolation === "bwrap" || summary.isolation === "child-process");
  assert.equal(summary.rounds.length, 4);
  assert.deepEqual(summary.rounds.map((r) => [r.round, r.target, r.candidate]), [
    [1, "color", "color-memo-v1"],
    [2, "pixel", "pixel-cache-v1"],
    [3, "pixel", "pixel-slice-v1"],
    [4, "pixel", "pixel-sextet-v1"],
  ]);
  assert.equal(summary.strategies.length, 4);
  const colorRound = summary.rounds.find((r) => r.target === "color");
  const cacheRound = summary.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-cache-v1");
  const sliceRound = summary.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-slice-v1");
  const sextetRound = summary.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-sextet-v1");
  assert.equal(colorRound.guard_pass, true);
  assert.equal(colorRound.kept, true);
  assert.equal(colorRound.reason, "kept");
  assert.ok(colorRound.candidate_ms < colorRound.baseline_ms);
  assert.equal(summary.best.strategy, "color-memo-v1");
  assert.equal(summary.summary.kept, 4);
  assert.equal(summary.summary.rejected, 0);
  assert.equal(summary.summary.guardFailures, 0);
  assert.ok(summary.summary.speedup > 1);
  assert.match(summary.candidate.sha256, /^[0-9a-f]{64}$/);
  assert.match(summary.artifact.engine_sha256, /^[0-9a-f]{64}$/);
  assert.match(summary.artifact.color_core_sha256, /^[0-9a-f]{64}$/);
  assert.equal(summary.artifact.candidate_sha256, summary.candidate.sha256);
  assert.equal(summary.artifact.node_version, process.version);
  if (summary.isolation === "bwrap") assert.equal(typeof summary.artifact.bwrap_version, "string");
  assert.equal(cacheRound.guard_pass, true);
  assert.equal(cacheRound.kept, true);
  assert.ok(cacheRound.candidate_ms < cacheRound.baseline_ms);
  assert.equal(sliceRound.guard_pass, true);
  assert.equal(sliceRound.kept, true);
  assert.ok(sliceRound.candidate_ms < sliceRound.baseline_ms);
  assert.ok(sliceRound.candidate_ms < cacheRound.candidate_ms);
  assert.equal(sextetRound.guard_pass, true);
  assert.equal(sextetRound.kept, true);
  assert.ok(sextetRound.candidate_ms < sextetRound.baseline_ms);
  assert.equal(summary.pixel.kept, true);
  assert.equal(summary.pixel.candidate_ms, cacheRound.candidate_ms);
  assert.equal(summary.pixelSlice.kept, true);
  assert.equal(summary.pixelSlice.candidate_ms, sliceRound.candidate_ms);
  assert.equal(summary.pixelSextet.kept, true);
  assert.equal(summary.pixelSextet.candidate_ms, sextetRound.candidate_ms);
  assert.deepEqual(fs.readdirSync(out).sort(), ["history.json", "summary.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "summary.json"), "utf8")), summary);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8")), summary.history);
  assert.equal(summary.history.length, 4);
});

test("CLI --rounds 2 stays backward compatible (color + pixel-cache-v1, no pixelSlice)", () => {
  const out = tempOut("rounds2");
  const run = runCli(["--out", out, "--rounds", "2", "--iterations", "24"]);
  assert.equal(run.status, EXIT_OK, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.rounds.length, 2);
  assert.deepEqual(summary.rounds.map((r) => r.candidate), ["color-memo-v1", "pixel-cache-v1"]);
  assert.equal(summary.summary.kept, 2);
  assert.equal(summary.pixel.kept, true);
  assert.equal(summary.pixelSlice, null);
  assert.equal(summary.pixelSextet, null);
  assert.equal(summary.history.length, 2);
});

test("CLI --rounds 3 stops at pixel-slice-v1 (color + cache + slice, no pixelSextet)", () => {
  const out = tempOut("rounds3");
  const run = runCli(["--out", out, "--rounds", "3", "--iterations", "24"]);
  assert.equal(run.status, EXIT_OK, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.rounds.length, 3);
  assert.deepEqual(summary.rounds.map((r) => r.candidate), ["color-memo-v1", "pixel-cache-v1", "pixel-slice-v1"]);
  assert.equal(summary.pixelSlice.kept, true);
  assert.equal(summary.pixelSextet, null);
  assert.equal(summary.history.length, 3);
});

test("CLI bad-guard candidate fails nonzero and records a rejected color round while pixel rounds keep", () => {
  const out = tempOut("bad-guard");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "bad-guard.mjs"), "--iterations", "4"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_GUARD");
  assert.equal(summary.rounds.length, 4);
  const round = summary.rounds.find((r) => r.target === "color");
  assert.equal(round.guard_pass, false);
  assert.equal(round.kept, false);
  assert.equal(round.reason, "guard_failed");
  assert.ok(round.guard_errors.length > 0);
  assert.ok(round.guard_errors.some((e) => /guard digest mismatch|mutation-safety digest mismatch/.test(e)));
  const pixelRounds = summary.rounds.filter((r) => r.target === "pixel");
  assert.deepEqual(pixelRounds.map((r) => r.candidate), ["pixel-cache-v1", "pixel-slice-v1", "pixel-sextet-v1"]);
  assert.ok(pixelRounds.every((r) => r.guard_pass === true && r.kept === true));
  assert.equal(summary.pixel.kept, true);
  assert.equal(summary.pixelSlice.kept, true);
  assert.equal(summary.pixelSextet.kept, true);
  assert.equal(summary.summary.kept, 3);
  assert.equal(summary.summary.rejected, 1);
  assert.equal(summary.summary.guardFailures, 1);
  assert.equal(summary.best.strategy, "baseline");
  assert.equal(summary.best.ms, summary.baseline.ms);
  const written = JSON.parse(fs.readFileSync(path.join(out, "summary.json"), "utf8"));
  assert.equal(written.error.code, "E_GUARD");
  const history = JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8"));
  assert.equal(history.length, summary.rounds.length);
});

test("CLI bad-cache candidate is rejected by mutation guard while both pixel rounds keep", () => {
  const out = tempOut("bad-cache");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "bad-cache.mjs"), "--iterations", "4"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_GUARD");
  assert.equal(summary.rounds.length, 4);
  const colorRound = summary.rounds.find((r) => r.target === "color");
  assert.equal(colorRound.guard_pass, false);
  assert.equal(colorRound.kept, false);
  assert.equal(colorRound.reason, "guard_failed");
  assert.ok(colorRound.guard_errors.some((e) => /mutation|formatAll/i.test(e)));
  const pixelRounds = summary.rounds.filter((r) => r.target === "pixel");
  assert.deepEqual(pixelRounds.map((r) => r.candidate), ["pixel-cache-v1", "pixel-slice-v1", "pixel-sextet-v1"]);
  assert.ok(pixelRounds.every((r) => r.guard_pass === true && r.kept === true));
  assert.equal(summary.pixelSextet.kept, true);
  assert.equal(summary.summary.kept, 3);
  assert.equal(summary.summary.rejected, 1);
  assert.equal(summary.summary.guardFailures, 1);
  assert.equal(summary.best.strategy, "baseline");
});

test("CLI stray stdout spoof fails closed as tamper", () => {
  const out = tempOut("spoof");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "spoof-stdout.mjs"), "--iterations", "4"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_TAMPER");
  assert.match(summary.error.message, /stray|protocol/i);
});

test("CLI hanging candidate is killed at timeout with exit 2", () => {
  const out = tempOut("hang");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "hang.mjs"), "--iterations", "4", "--timeout", "200"]);
  assert.equal(run.status, EXIT_TIMEOUT, run.stderr);
  assert.ok(run.elapsedMs < 5000, `elapsed ${run.elapsedMs}ms`);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_TIMEOUT");
  assert.deepEqual(fs.readdirSync(out).filter((name) => name.startsWith(".work-")), []);
  assert.ok(fs.existsSync(path.join(out, "summary.json")));
});

test("CLI added-property and unlisted builtin tampering rejected", () => {
  for (const name of ["tamper-add-prop.mjs", "tamper-unlisted.mjs"]) {
    const out = tempOut(name.replace(".mjs", ""));
    const run = runCli(["--out", out, "--candidate", path.join(candidates, name), "--iterations", "4"]);
    assert.equal(run.status, EXIT_GUARD, run.stderr);
    const summary = JSON.parse(run.stdout);
    assert.equal(summary.ok, false);
    assert.equal(summary.error.code, "E_TAMPER");
    assert.match(summary.error.message, /primitive/i);
  }
});

test("CLI --require-isolation without bwrap exits 3", () => {
  const out = tempOut("isolation");
  const run = runCli(["--out", out, "--no-bwrap", "--require-isolation", "--iterations", "4"]);
  assert.equal(run.status, EXIT_ISOLATION, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_ISOLATION");
});

test("CLI usage and fixture errors exit 4", () => {
  const out = tempOut("usage");
  const badIterations = runCli(["--out", out, "--iterations", "0"]);
  assert.equal(badIterations.status, EXIT_USAGE);
  assert.equal(JSON.parse(badIterations.stderr).error.code, "E_ARGUMENT");

  const badRounds = runCli(["--out", out, "--rounds", "5"]);
  assert.equal(badRounds.status, EXIT_USAGE);
  assert.equal(JSON.parse(badRounds.stderr).error.code, "E_ARGUMENT");

  const missingCandidate = runCli(["--out", tempOut("missing"), "--candidate", path.join(candidates, "does-not-exist.mjs")]);
  assert.equal(missingCandidate.status, EXIT_USAGE, missingCandidate.stderr);
  assert.equal(JSON.parse(missingCandidate.stdout).error.code, "E_FIXTURE");

  const fileAsOut = path.join(tempOut("out-file-parent"), "not-a-directory");
  fs.writeFileSync(fileAsOut, "x");
  const badOut = runCli(["--out", fileAsOut, "--iterations", "4"]);
  assert.equal(badOut.status, EXIT_USAGE);
  assert.equal(JSON.parse(badOut.stdout).error.code, "E_IO");
});

test("CLI corrupt history fails closed without overwriting history.json", () => {
  const out = tempOut("corrupt-history");
  fs.writeFileSync(path.join(out, "history.json"), "{\"corrupt\":true}\n");
  const run = runCli(["--out", out, "--iterations", "4", "--no-pixel"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_HISTORY");
  assert.equal(fs.readFileSync(path.join(out, "history.json"), "utf8"), "{\"corrupt\":true}\n");
  assert.ok(fs.existsSync(path.join(out, "summary.json")));
});

test("CLI --selftest runs all host and engine adversarial checks", () => {
  const out = tempOut("selftest");
  const run = runCli(["--selftest", "--out", out], { timeout: 60000 });
  assert.equal(run.status, EXIT_OK, `${run.stderr}\n${run.stdout}`);
  const selftest = JSON.parse(run.stdout);
  assert.equal(selftest.ok, true);
  assert.equal(selftest.exitCode, EXIT_OK);
  assert.ok(selftest.isolation === "bwrap" || selftest.isolation === "child-process");
  assert.ok(selftest.checks.length >= 12);
  for (const check of selftest.checks) assert.equal(check.ok, true, `${check.id}: ${check.detail}`);
  const cleanCheck = selftest.checks.find((check) => check.id === "clean_good_candidate_keeps");
  assert.ok(cleanCheck);
  assert.match(cleanCheck.detail, /slice/);
  assert.match(cleanCheck.detail, /sextet/);
  const resolved = resolveIsolation({});
  assert.equal(selftest.isolation, resolved.mode);
  assert.equal(selftest.isolation_required, false);
  if (resolved.mode === "bwrap") assert.equal(typeof selftest.bwrap_version, "string");
  else assert.equal(selftest.bwrap_version, null);
  const isolationCheck = selftest.checks.find((check) => check.id === "isolation_mode_reported");
  assert.ok(isolationCheck);
  assert.equal(isolationCheck.ok, true, isolationCheck.detail);
  assert.match(isolationCheck.detail, new RegExp(`isolation=${resolved.mode}`));
  assert.ok(fs.existsSync(path.join(out, "selftest.json")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "selftest.json"), "utf8")), selftest);
});

test("unit metric validators and history bounds fail closed on hazards", () => {
  for (const value of [NaN, Infinity, -Infinity, -0, 0, -1]) {
    assert.throws(() => validateMetric("m", value), (error) => error instanceof DriverError && error.code === "E_METRIC");
    assert.throws(() => validateDuration(value, "d"), (error) => error instanceof DriverError && error.code === "E_METRIC");
  }
  assert.equal(validateMetric("m", 1.5), 1.5);
  assert.equal(median([1, 3, 2]), 2);
  assert.throws(() => median([]), (error) => error instanceof DriverError);
  assert.throws(() => median([1, NaN]), (error) => error instanceof DriverError);
  assert.throws(() => median([-1, 2]), (error) => error instanceof DriverError);

  const entries = [];
  for (let i = 0; i < 100; i += 1) {
    entries.push({
      round: i + 1,
      target: "color",
      candidate: "color-memo-v1",
      baseline_ms: 2,
      best_ms: 2,
      candidate_ms: 2,
      guard_pass: true,
      guard_errors: [],
      kept: false,
      reason: "no_improvement",
      timestamp: 1_700_000_000_000 + i,
    });
  }
  const bounded = validateHistoryEntries(entries);
  assert.equal(bounded.length, 64);
  assert.equal(bounded[0].round, 37);
  assert.throws(
    () => validateHistoryEntries([{ ...entries[0], baseline_ms: -0 }]),
    (error) => error instanceof DriverError && error.code === "E_HISTORY",
  );
  assert.throws(
    () => validateHistoryEntries({ not: "array" }),
    (error) => error instanceof DriverError && error.code === "E_HISTORY",
  );
});

test("gen-golden --check confirms committed color golden matches the color core", () => {
  const run = spawnSync(process.execPath, [genGoldenScript, "--check"], { encoding: "utf8", timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /color golden matches: [0-9a-f]{64}/);
});
