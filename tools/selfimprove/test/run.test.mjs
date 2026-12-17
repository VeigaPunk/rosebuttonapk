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

test("CLI clean run keeps both candidates, prints JSON and writes summary/history", () => {
  const out = tempOut("clean");
  const run = runCli(["--out", out, "--iterations", "16"]);
  assert.equal(run.status, EXIT_OK, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.schema, "rosebutton.selfimprove.v1");
  assert.ok(summary.isolation === "bwrap" || summary.isolation === "child-process");
  assert.equal(summary.rounds.length, 2);
  const colorRound = summary.rounds.find((r) => r.target === "color");
  const pixelRound = summary.rounds.find((r) => r.target === "pixel");
  assert.equal(colorRound.guard_pass, true);
  assert.equal(colorRound.kept, true);
  assert.equal(colorRound.reason, "kept");
  assert.ok(colorRound.candidate_ms < colorRound.baseline_ms);
  assert.equal(summary.best.strategy, "color-memo-v1");
  assert.equal(summary.summary.kept, 2);
  assert.ok(summary.summary.speedup > 1);
  assert.equal(pixelRound.guard_pass, true);
  assert.equal(pixelRound.kept, true);
  assert.ok(pixelRound.candidate_ms < pixelRound.baseline_ms);
  assert.deepEqual(fs.readdirSync(out).sort(), ["history.json", "summary.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "summary.json"), "utf8")), summary);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8")), summary.history);
  assert.equal(summary.history.length, 2);
});

test("CLI bad-guard candidate fails nonzero and records a rejected round", () => {
  const out = tempOut("bad-guard");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "bad-guard.mjs"), "--iterations", "4"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_GUARD");
  const round = summary.rounds.find((r) => r.target === "color");
  assert.equal(round.guard_pass, false);
  assert.equal(round.kept, false);
  assert.equal(round.reason, "guard_failed");
  assert.ok(round.guard_errors.length > 0);
  assert.equal(summary.best.strategy, "baseline");
  assert.equal(summary.best.ms, summary.baseline.ms);
  assert.ok(summary.summary.guardFailures >= 1);
  const written = JSON.parse(fs.readFileSync(path.join(out, "summary.json"), "utf8"));
  assert.equal(written.error.code, "E_GUARD");
  const history = JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8"));
  assert.equal(history.length, summary.rounds.length);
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
  assert.ok(selftest.checks.length >= 12);
  for (const check of selftest.checks) assert.equal(check.ok, true, `${check.id}: ${check.detail}`);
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
