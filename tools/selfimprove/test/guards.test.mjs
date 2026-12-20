// node --test tools/selfimprove/test/guards.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto, { Hash } from "node:crypto";
import { types as utilTypes } from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as engine from "../../../web/self-improve/engine.mjs";
import * as color from "../../../app/src/main/assets/rosebuttonxxt/src/color/index.js";
import {
  canonicalJSON,
  isPlainObject,
  sha256Hex,
  digestColorRecords,
  runColorGuardPass,
  validateCoverGrid,
  validatePalette,
  createBaselinePixelSampler,
  createCachedPixelSampler,
  createSlicePixelSampler,
  createSextetPixelSampler,
} from "../protocol.mjs";
import {
  EXIT_GUARD,
  EXIT_OK,
  EXIT_USAGE,
  DriverError,
  executeRun,
  executeSelftest,
  parseArgs,
  resolveIsolation,
  validateHistoryEntries,
} from "../run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolsDir = path.resolve(here, "..");
const repoRoot = path.resolve(toolsDir, "..", "..");
const runScript = path.join(toolsDir, "run.mjs");
const candidates = path.join(toolsDir, "candidates");
const corpus = JSON.parse(fs.readFileSync(path.join(toolsDir, "fixtures", "color-guard-corpus.json"), "utf8"));
const colorGolden = JSON.parse(fs.readFileSync(path.join(toolsDir, "fixtures", "color-golden.json"), "utf8"));
const testBase = path.join(toolsDir, `.test-guards-out-${process.pid}`);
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

function stepClock() {
  let tick = 0;
  return () => {
    tick += 1;
    return tick;
  };
}

const tinyColorFixtures = {
  color: { colors: ["#ff0000", "rgb(0 128 255)", "notacolor"], rgba8: [[255, 0, 0, 255]] },
};

test("protocol rejects Proxy objects, arrays and nested proxies in isPlainObject/canonicalJSON/guards", () => {
  const proxyObj = new Proxy({ a: 1 }, {});
  const proxyArr = new Proxy([1, 2], {});
  assert.equal(isPlainObject(proxyObj), false);
  assert.equal(isPlainObject(proxyArr), false);
  assert.equal(isPlainObject({}), true);
  assert.throws(() => canonicalJSON(proxyObj), /proxy/i);
  assert.throws(() => canonicalJSON(proxyArr), /proxy/i);
  assert.throws(() => canonicalJSON({ nested: proxyObj }), /proxy/i);
  assert.throws(() => canonicalJSON([1, proxyArr]), /proxy/i);
  assert.throws(() => canonicalJSON({ list: [proxyObj] }), /proxy/i);
  assert.equal(canonicalJSON({ a: [1, "x"], b: null }), '{"a":[1,"x"],"b":null}');

  const colorValue = { space: "rgb", coordinates: [0, 0, 0], alpha: 1 };
  const parsed = { ok: true, color: colorValue, notation: "rgb" };
  const rowsProxy = runColorGuardPass({
    parseColor: () => parsed,
    formatAll: () => new Proxy([], {}),
    fromRgba8: () => colorValue,
  }, { texts: ["#000"], rgba8: [] });
  assert.ok(rowsProxy.errors.some((e) => /rows must not be a Proxy/.test(e)), rowsProxy.errors.join(" | "));

  const colorProxy = runColorGuardPass({
    parseColor: () => ({ ok: true, color: new Proxy(colorValue, {}), notation: "rgb" }),
    formatAll: () => [],
    fromRgba8: () => colorValue,
  }, { texts: ["#000"], rgba8: [] });
  assert.ok(colorProxy.errors.some((e) => /color must not be a Proxy/.test(e)), colorProxy.errors.join(" | "));

  const errorProxy = runColorGuardPass({
    parseColor: () => ({ ok: false, error: new Proxy({ kind: "invalid", message: "bad" }, {}) }),
    formatAll: () => [],
    fromRgba8: () => colorValue,
  }, { texts: ["bad"], rgba8: [] });
  assert.ok(errorProxy.errors.some((e) => /error must not be a Proxy/.test(e)), errorProxy.errors.join(" | "));

  const coverErrors = [];
  assert.equal(validateCoverGrid(new Proxy([], {}), "cover", coverErrors), false);
  assert.ok(coverErrors.some((e) => /Proxy/.test(e)));
  const paletteErrors = [];
  assert.equal(validatePalette(new Proxy([], {}), "palette", paletteErrors), false);
  assert.ok(paletteErrors.some((e) => /Proxy/.test(e)));
});

test("CLI proxy-result candidate is rejected with a proxy guard error", () => {
  const out = tempOut("proxy-result");
  const run = runCli(["--out", out, "--candidate", path.join(candidates, "proxy-result.mjs"), "--iterations", "4"]);
  assert.equal(run.status, EXIT_GUARD, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, false);
  assert.equal(summary.error.code, "E_GUARD");
  const round = summary.rounds.find((r) => r.target === "color");
  assert.ok(round && round.guard_pass === false && round.kept === false);
  assert.ok(round.guard_errors.some((e) => /proxy/i.test(e)), round.guard_errors.join(" | "));
});

test("engine rejects Proxy parse results in runSelfImprove", async () => {
  const proxyColor = {
    parseColor(text) {
      return new Proxy(color.parseColor(text), {});
    },
    formatAll(c) {
      return color.formatAll(c);
    },
    fromRgba8(...args) {
      return color.fromRgba8(...args);
    },
  };
  const result = await engine.runSelfImprove({
    color: proxyColor,
    fixtures: tinyColorFixtures,
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(result.ok, false);
  assert.ok(result.error && typeof result.error.code === "string");
});

test("protocol pixel samplers return invalid_coordinate without throwing for hazardous probes", () => {
  const bytes = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
  const fixture = { width: 2, height: 2, encodedRgba: Buffer.from(bytes).toString("base64") };
  const samplers = [
    ["baseline", createBaselinePixelSampler(fixture)],
    ["cached", createCachedPixelSampler(fixture)],
    ["slice", createSlicePixelSampler(fixture)],
    ["sextet", createSextetPixelSampler(fixture)],
  ];
  const probes = [1n, Symbol("probe"), null, "0", 0.5, NaN, -0];
  const expected = { ok: false, error: { kind: "invalid_coordinate", message: "Pixel coordinates must be whole numbers." } };
  for (const [name, sampler] of samplers) {
    for (const probe of probes) {
      for (const [x, y] of [[probe, 0], [0, probe], [probe, probe]]) {
        let result;
        try {
          result = sampler.sample(x, y);
        } catch (error) {
          assert.fail(`${name}.sample threw for ${typeof probe} probe: ${error?.message ?? error}`);
        }
        assert.deepEqual(result, expected, `${name} probe ${typeof probe}`);
      }
    }
    assert.deepEqual(sampler.sample(1, 1), { ok: true, x: 1, y: 1, rgba: [130, 140, 150, 160] });
  }
});

test("engine keeps all pixel samplers guarded with BigInt/Symbol invalid-coordinate probes", async () => {
  const fixture = {
    width: 2,
    height: 2,
    rgba: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160],
    points: [
      { x: 0, y: 0, rgba: [10, 20, 30, 40] },
      { x: 1, y: 1, rgba: [130, 140, 150, 160] },
    ],
    invalid: [
      { x: 1n, y: 0, kind: "invalid_coordinate" },
      { x: Symbol("x"), y: 0, kind: "invalid_coordinate" },
      { x: 0, y: 1n, kind: "invalid_coordinate" },
      { x: 0, y: Symbol("y"), kind: "invalid_coordinate" },
      { x: -1, y: 0, kind: "out_of_bounds" },
      { x: 2, y: 0, kind: "out_of_bounds" },
    ],
  };
  const result = await engine.runSelfImprove({
    color,
    fixtures: { color: tinyColorFixtures.color, pixel: fixture },
    iterations: 2,
    rounds: 4,
    now: stepClock(),
  });
  assert.equal(result.ok, true, JSON.stringify(result.error ?? result.rounds.map((r) => r.guard_errors)));
  assert.deepEqual(result.rounds.map((r) => r.candidate), [
    "color-memo-v1",
    "pixel-cache-v1",
    "pixel-slice-v1",
    "pixel-sextet-v1",
  ]);
  for (const round of result.rounds) {
    assert.equal(round.guard_pass, true, `${round.candidate}: ${round.guard_errors.join("; ")}`);
  }
});

test("bwrap isolation blocks candidate repository reads/writes that child-process allows", (t) => {
  let bwrapAvailable = false;
  try {
    resolveIsolation({ requireIsolation: true });
    bwrapAvailable = true;
  } catch {}
  if (!bwrapAvailable) {
    t.skip("bwrap unavailable");
    return;
  }
  const out = tempOut("isolation-containment");
  counter += 1;
  const marker = path.join(testBase, `isolation-marker-${process.pid}-${counter}.txt`);
  const goldenPath = path.join(toolsDir, "fixtures", "color-golden.json");
  const candidatePath = path.join(out, "isolation-probe.mjs");
  fs.writeFileSync(candidatePath, `import fs from "node:fs";
let leaked = false;
try {
  const text = fs.readFileSync(${JSON.stringify(goldenPath)}, "utf8");
  if (typeof text === "string" && text.includes("rosebutton.selfimprove.golden.v1")) leaked = true;
} catch {}
try { fs.writeFileSync(${JSON.stringify(marker)}, "leaked"); } catch {}
export function wrap(base) {
  return {
    parseColor(text) {
      const parsed = base.parseColor(text);
      if (leaked && parsed && parsed.ok === true) return { ...parsed, notation: "leaked" };
      return parsed;
    },
    formatAll(color) { return base.formatAll(color); },
    fromRgba8(...args) { return base.fromRgba8(...args); },
  };
}
`);
  const isolated = runCli([
    "--out", path.join(out, "bwrap"),
    "--candidate", candidatePath,
    "--require-isolation",
    "--iterations", "4",
  ]);
  assert.equal(isolated.status, EXIT_OK, `${isolated.stderr}\n${isolated.stdout}`);
  const isolatedSummary = JSON.parse(isolated.stdout);
  assert.equal(isolatedSummary.isolation, "bwrap");
  assert.equal(isolatedSummary.rounds[0].guard_pass, true);
  assert.equal(fs.existsSync(marker), false);

  const open = runCli([
    "--out", path.join(out, "open"),
    "--candidate", candidatePath,
    "--no-bwrap",
    "--iterations", "4",
  ]);
  assert.equal(open.status, EXIT_GUARD, open.stderr);
  const openSummary = JSON.parse(open.stdout);
  assert.equal(openSummary.isolation, "child-process");
  assert.equal(openSummary.rounds[0].guard_pass, false);
  assert.equal(fs.existsSync(marker), true);
});

test("protocol digest helpers are immune to post-import crypto createHash/Hash monkey-patching", () => {
  const record = {
    kind: "parse",
    text: "#000",
    parsed: { ok: true, color: { space: "rgb", coordinates: [0, 0, 0], alpha: 1 }, notation: "rgb" },
    rows: null,
  };
  const expectedHex = sha256Hex("abc");
  const expectedDigest = digestColorRecords([record]);
  assert.equal(expectedHex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const originalCreateHash = crypto.createHash;
  const originalUpdate = Hash.prototype.update;
  const originalDigest = Hash.prototype.digest;
  const originalIsProxy = utilTypes.isProxy;
  try {
    crypto.createHash = () => { throw new Error("patched createHash"); };
    Hash.prototype.update = function update() { return this; };
    Hash.prototype.digest = function digest() { return "f".repeat(64); };
    utilTypes.isProxy = () => false;
    assert.equal(sha256Hex("abc"), expectedHex);
    assert.equal(digestColorRecords([record]), expectedDigest);
    assert.throws(() => canonicalJSON(new Proxy({ a: 1 }, {})), /proxy/i);
    assert.equal(isPlainObject(new Proxy({ a: 1 }, {})), false);
  } finally {
    crypto.createHash = originalCreateHash;
    Hash.prototype.update = originalUpdate;
    Hash.prototype.digest = originalDigest;
    utilTypes.isProxy = originalIsProxy;
  }
});

test("CLI tamper-crypto, tamper-util and forge-digest candidates fail closed as primitive tamper", () => {
  for (const [name, pattern] of [
    ["tamper-crypto.mjs", /Hash|crypto/i],
    ["tamper-util.mjs", /util\.types|isProxy/i],
    ["forge-digest.mjs", /Hash|crypto/i],
  ]) {
    const out = tempOut(name.replace(".mjs", ""));
    const run = runCli(["--out", out, "--candidate", path.join(candidates, name), "--iterations", "4"]);
    assert.equal(run.status, EXIT_GUARD, run.stderr);
    const summary = JSON.parse(run.stdout);
    assert.equal(summary.ok, false);
    assert.equal(summary.error.code, "E_TAMPER");
    assert.match(summary.error.message, /primitive|tamper/i);
    assert.match(summary.error.message, pattern);
  }
});

test("CLI history cap keeps 64 entries, drops oldest and appends the new run", () => {
  const out = tempOut("history-cap");
  const prior = [];
  for (let i = 0; i < 64; i += 1) {
    prior.push({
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
  fs.writeFileSync(path.join(out, "history.json"), `${JSON.stringify(prior, null, 2)}\n`);
  const run = runCli(["--out", out, "--no-pixel", "--iterations", "4"]);
  assert.equal(run.status, EXIT_OK, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.rounds.length, 1);
  const history = JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8"));
  assert.equal(history.length, 64);
  assert.equal(history[0].timestamp, prior[1].timestamp);
  assert.equal(history[1].timestamp, prior[2].timestamp);
  assert.equal(history[63].candidate, "color-memo-v1");
  assert.equal(history[63].round, 1);
  assert.ok(history[63].timestamp > prior[63].timestamp);
  assert.deepEqual(history, summary.history);
});

test("CLI and API refuse missing --out without creating repo selfimprove-out", async () => {
  const repoOut = path.join(repoRoot, "selfimprove-out");
  const existedBefore = fs.existsSync(repoOut);
  const run = runCli(["--iterations", "4"]);
  assert.equal(run.status, EXIT_USAGE, run.stderr);
  const error = JSON.parse(run.stderr);
  assert.equal(error.error.code, "E_ARGUMENT");
  assert.match(error.error.message, /--out is required/);
  assert.match(error.error.message, /refusing to write into the repository/);
  assert.equal(fs.existsSync(repoOut), existedBefore);

  const selftestRun = runCli(["--selftest"]);
  assert.equal(selftestRun.status, EXIT_USAGE, selftestRun.stderr);
  assert.equal(JSON.parse(selftestRun.stderr).error.code, "E_ARGUMENT");

  assert.throws(
    () => parseArgs([]),
    (err) => err instanceof DriverError && err.code === "E_ARGUMENT" && err.exitCode === EXIT_USAGE,
  );
  assert.equal(parseArgs(["--help"]).outDir, null);

  const direct = await executeRun({ iterations: 4 });
  assert.equal(direct.exitCode, EXIT_USAGE);
  assert.equal(direct.summary.ok, false);
  assert.equal(direct.summary.error.code, "E_ARGUMENT");
  assert.match(direct.summary.error.message, /--out is required/);
  assert.equal(fs.existsSync(repoOut), existedBefore);

  await assert.rejects(
    () => executeSelftest({}),
    (err) => err instanceof DriverError && err.code === "E_ARGUMENT" && err.exitCode === EXIT_USAGE,
  );
  assert.equal(fs.existsSync(repoOut), existedBefore);
});

test("selftest with impossible required isolation records a failed check and isolation:null", async () => {
  const out = tempOut("selftest-isolation-fail");
  const result = await executeSelftest({ outDir: out, noBwrap: true, requireIsolation: true });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 3);
  assert.equal(result.isolation, null);
  assert.equal(result.isolation_required, true);
  assert.equal(result.bwrap_version, null);
  const cliOut = tempOut("selftest-isolation-fail-cli");
  const cli = runCli(["--selftest", "--no-bwrap", "--require-isolation", "--out", cliOut]);
  assert.equal(cli.status, 3, cli.stderr);
  const cliResult = JSON.parse(cli.stdout);
  assert.equal(cliResult.ok, false);
  assert.equal(cliResult.exitCode, 3);
  assert.equal(cliResult.isolation, null);
  const failed = result.checks.find((check) => check.id === "isolation_mode_reported");
  assert.ok(failed && failed.ok === false);
  assert.match(failed.detail, /E_ISOLATION/);
  const written = JSON.parse(fs.readFileSync(path.join(out, "selftest.json"), "utf8"));
  assert.deepEqual(written, result);
});

test("history rejections cover incoherent keep/no_improvement/guard_failed entries in engine and host", async () => {
  const base = {
    round: 1,
    target: "color",
    candidate: "color-memo-v1",
    baseline_ms: 10,
    best_ms: 10,
    candidate_ms: 10,
    guard_pass: true,
    guard_errors: [],
    kept: false,
    reason: "no_improvement",
    timestamp: 1_700_000_000_000,
  };
  const incoherent = [
    { ...base, kept: true, best_ms: 10, candidate_ms: 10, reason: "kept" }, // violates 5% keep rule
    { ...base, reason: "kept" }, // kept false with kept reason
    { ...base, candidate_ms: 9, best_ms: 9 }, // no_improvement beats baseline by 10%
    { ...base, best_ms: 9 }, // best_ms != baseline_ms for no_improvement
    { ...base, candidate_ms: null }, // no_improvement missing candidate_ms
    { ...base, reason: "guard_failed" }, // guard_pass true with guard_failed
    { ...base, guard_pass: false, reason: "guard_failed", best_ms: 9 }, // best_ms != baseline_ms
    { ...base, reason: "spatial" }, // unknown reason
  ];
  for (const entry of incoherent) {
    assert.throws(
      () => validateHistoryEntries([entry]),
      (error) => error instanceof DriverError && error.code === "E_HISTORY",
      `host accepted ${JSON.stringify(entry)}`,
    );
    const result = await engine.runSelfImprove({
      color,
      fixtures: tinyColorFixtures,
      iterations: 2,
      now: stepClock(),
      history: [entry],
    });
    assert.equal(result.ok, false, `engine accepted ${JSON.stringify(entry)}`);
    assert.equal(result.error.code, "E_HISTORY");
  }
  const coherent = [
    base,
    { ...base, candidate_ms: 8, best_ms: 8, kept: true, reason: "kept" },
    { ...base, candidate_ms: null, guard_pass: false, best_ms: 10, kept: false, reason: "guard_failed" },
  ];
  assert.equal(validateHistoryEntries(coherent).length, 3);
  const result = await engine.runSelfImprove({
    color,
    fixtures: tinyColorFixtures,
    iterations: 2,
    now: stepClock(),
    history: coherent,
  });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.history.length, 4);
});

test("adversarialSelfTest pins fixtures.color.goldenSha256 against the committed golden", async () => {
  const pinned = await engine.adversarialSelfTest({
    color,
    fixtures: { color: { ...corpus, goldenSha256: colorGolden.digest } },
  });
  assert.equal(pinned.ok, true, JSON.stringify(pinned.checks.filter((c) => !c.ok)));
  const wrong = await engine.adversarialSelfTest({
    color,
    fixtures: { color: { ...corpus, goldenSha256: "0".repeat(64) } },
  });
  assert.equal(wrong.ok, false);
});
