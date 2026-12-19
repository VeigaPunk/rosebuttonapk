// node --test tools/selfimprove/test/cover-palette.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as engine from "../../../web/self-improve/engine.mjs";
import * as color from "../../../app/src/main/assets/rosebuttonxxt/src/color/index.js";
import { decodePngBytes } from "../png.mjs";
import {
  canonicalJSON,
  sha256Hex,
  computeCoverGridBytes,
  computePaletteBytes,
} from "../protocol.mjs";
import {
  validateHistoryEntries,
  EXIT_OK,
  EXIT_USAGE,
} from "../run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolsDir = path.resolve(here, "..");
const repoRoot = path.resolve(toolsDir, "..", "..");
const runScript = path.join(toolsDir, "run.mjs");
const sampleGolden = JSON.parse(fs.readFileSync(path.join(toolsDir, "fixtures", "sample-golden.json"), "utf8"));
const samplePng = path.join(repoRoot, "app", "src", "main", "assets", "rosebuttonxxt", "sample.png");
const testBase = path.join(toolsDir, `.test-ext-${process.pid}`);
let counter = 0;

function tempOut(name) {
  counter += 1;
  const dir = path.join(testBase, `${name}-${counter}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stepClock() {
  let tick = 0;
  return () => {
    tick += 1;
    return tick;
  };
}

function sampleCoverFixture() {
  const decoded = decodePngBytes(new Uint8Array(fs.readFileSync(samplePng)));
  assert.equal(decoded.width, sampleGolden.width);
  assert.equal(decoded.height, sampleGolden.height);
  return {
    width: decoded.width,
    height: decoded.height,
    encodedRgba: Buffer.from(decoded.rgba).toString("base64"),
  };
}

function deterministicPaletteFixture() {
  const width = 8;
  const height = 8;
  const specs = [
    [[10, 20, 30, 255], 10],
    [[11, 20, 30, 255], 9],
    [[12, 20, 30, 255], 8],
    [[13, 20, 30, 255], 7],
    [[14, 20, 30, 255], 6],
    [[15, 20, 30, 255], 5],
    [[5, 0, 0, 255], 4],
    [[10, 0, 0, 255], 4],
    [[20, 0, 0, 255], 4],
    [[21, 0, 0, 255], 3],
    [[22, 0, 0, 255], 2],
    [[23, 0, 0, 255], 2],
  ];
  const rgba = new Array(width * height * 4);
  let index = 0;
  for (const [pixel, count] of specs) {
    for (let i = 0; i < count; i += 1) {
      rgba[index] = pixel[0]; rgba[index + 1] = pixel[1]; rgba[index + 2] = pixel[2]; rgba[index + 3] = pixel[3];
      index += 4;
    }
  }
  assert.equal(index, rgba.length);
  return { width, height, rgba };
}

const tinyColorFixtures = {
  color: { colors: ["#ff0000", "rgb(0 128 255)", "notacolor"], rgba8: [[255, 0, 0, 255]] },
};

test.after(() => {
  fs.rmSync(testBase, { recursive: true, force: true });
});

function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [runScript, ...args], {
    encoding: "utf8",
    timeout: options.timeout ?? 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return result;
}

test("extended strategy listing returns the base four by default and all six with extended", () => {
  const base = engine.listStrategies();
  assert.equal(base.length, 4);
  assert.deepEqual(base.map((s) => [s.id, s.target]), [
    ["color-memo-v1", "color"],
    ["pixel-cache-v1", "pixel"],
    ["pixel-slice-v1", "pixel"],
    ["pixel-sextet-v1", "pixel"],
  ]);
  const extended = engine.listStrategies({ extended: true });
  assert.equal(extended.length, 6);
  assert.deepEqual(extended.map((s) => [s.id, s.target]), [
    ["color-memo-v1", "color"],
    ["pixel-cache-v1", "pixel"],
    ["pixel-slice-v1", "pixel"],
    ["pixel-sextet-v1", "pixel"],
    ["cover-grid-v1", "cover"],
    ["palette-extract-v1", "palette"],
  ]);
  for (const strategy of extended) {
    assert.deepEqual(Object.keys(strategy).sort(), ["description", "id", "label", "target"]);
  }
  extended[4].label = "mutated";
  assert.notEqual(engine.listStrategies({ extended: true })[4].label, "mutated");
  assert.equal(engine.listStrategies({ extended: false }).length, 4);
});

test("cover and palette strategies are eligible only when their fixtures are supplied", async () => {
  const cover = sampleCoverFixture();
  const palette = sampleCoverFixture();

  const colorOnly = await engine.runSelfImprove({ color, fixtures: tinyColorFixtures, iterations: 2, now: stepClock() });
  assert.equal(colorOnly.ok, true, JSON.stringify(colorOnly.error));
  assert.deepEqual(colorOnly.rounds.map((r) => r.candidate), ["color-memo-v1"]);

  const coverOnly = await engine.runSelfImprove({
    color, fixtures: { ...tinyColorFixtures, cover }, iterations: 2, now: stepClock(),
  });
  assert.equal(coverOnly.ok, true, JSON.stringify(coverOnly.error));
  assert.deepEqual(coverOnly.rounds.map((r) => [r.target, r.candidate]), [
    ["color", "color-memo-v1"],
    ["cover", "cover-grid-v1"],
  ]);
  assert.equal(coverOnly.rounds[1].guard_pass, true);
  assert.equal(coverOnly.rounds[1].reason, "no_improvement");

  const paletteOnly = await engine.runSelfImprove({
    color, fixtures: { ...tinyColorFixtures, palette }, iterations: 2, now: stepClock(),
  });
  assert.equal(paletteOnly.ok, true, JSON.stringify(paletteOnly.error));
  assert.deepEqual(paletteOnly.rounds.map((r) => [r.target, r.candidate]), [
    ["color", "color-memo-v1"],
    ["palette", "palette-extract-v1"],
  ]);
  assert.equal(paletteOnly.rounds[1].guard_pass, true);

  const both = await engine.runSelfImprove({
    color, fixtures: { ...tinyColorFixtures, cover, palette }, rounds: 6, iterations: 2, now: stepClock(),
  });
  assert.equal(both.ok, true, JSON.stringify(both.error));
  assert.deepEqual(both.rounds.map((r) => r.candidate), ["color-memo-v1", "cover-grid-v1", "palette-extract-v1"]);

  const tooManyBase = await engine.runSelfImprove({ color, fixtures: tinyColorFixtures, rounds: 5 });
  assert.equal(tooManyBase.ok, false);
  assert.equal(tooManyBase.error.code, "E_ARGUMENT");
  const tooManyExtended = await engine.runSelfImprove({
    color, fixtures: { ...tinyColorFixtures, cover, palette }, rounds: 7,
  });
  assert.equal(tooManyExtended.ok, false);
  assert.equal(tooManyExtended.error.code, "E_ARGUMENT");
});

test("cover-grid-v1 output is deterministic 8x8 integer cell means matching the canonical digest", async () => {
  const width = 16, height = 8;
  const rgba = new Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 1) rgba[i] = (i * 17 + 3) & 255;
  const fixture = { width, height, rgba };
  const expectedGrid = computeCoverGridBytes(new Uint8Array(rgba), width, height);
  assert.equal(expectedGrid.length, 64);
  // Every 8x8 cell covers 2x1 pixels: the integer mean is floor((a + b) / 2).
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const cell = expectedGrid[row * 8 + col];
      assert.equal(cell.row, row);
      assert.equal(cell.col, col);
      const a = (row * width + col * 2) * 4;
      const b = a + 4;
      for (let channel = 0; channel < 4; channel += 1) {
        assert.equal(cell.rgba[channel], Math.floor((rgba[a + channel] + rgba[b + channel]) / 2));
      }
    }
  }
  const digest = sha256Hex(canonicalJSON(expectedGrid));
  const good = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: { ...fixture, goldenSha256: digest } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(good.ok, true, JSON.stringify(good.error));
  assert.equal(good.rounds[1].guard_pass, true);
  assert.equal(good.rounds[1].candidate, "cover-grid-v1");

  const wrongPin = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: { ...fixture, goldenSha256: "0".repeat(64) } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.error.code, "E_BASELINE_GUARD");

  const repeated = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: fixture },
    iterations: 2,
    now: stepClock(),
  });
  const repeatedAgain = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: fixture },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(repeated.rounds[1].guard_pass, true);
  assert.equal(repeatedAgain.rounds[1].guard_pass, true);
});

test("palette-extract-v1 extracts exact-byte top-8 with stable count/ascending-rgba tie-break", async () => {
  const fixture = deterministicPaletteFixture();
  const bytes = new Uint8Array(fixture.rgba);
  const expected = computePaletteBytes(bytes, fixture.width, fixture.height);
  assert.equal(expected.length, 8);
  assert.deepEqual(expected.map((entry) => entry.count), [10, 9, 8, 7, 6, 5, 4, 4]);
  // Count-4 tie breaks on ascending packed RGBA: [5,0,0,255] before [10,0,0,255].
  assert.deepEqual(expected[6].rgba, [5, 0, 0, 255]);
  assert.deepEqual(expected[7].rgba, [10, 0, 0, 255]);
  const digest = sha256Hex(canonicalJSON(expected));
  const good = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, palette: { ...fixture, goldenSha256: digest } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(good.ok, true, JSON.stringify(good.error));
  assert.equal(good.rounds[1].target, "palette");
  assert.equal(good.rounds[1].guard_pass, true);
  assert.equal(good.rounds[1].reason, "no_improvement");

  const wrongPin = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, palette: { ...fixture, goldenSha256: "f".repeat(64) } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.error.code, "E_BASELINE_GUARD");
});

test("memoized cover and palette candidates keep under a real clock and fail closed on malformed fixtures", async () => {
  const cover = sampleCoverFixture();
  const palette = sampleCoverFixture();
  const run = await engine.runSelfImprove({
    color,
    fixtures: { cover, palette },
    iterations: 16,
  });
  assert.equal(run.ok, true, JSON.stringify(run.error));
  assert.equal(run.rounds.length, 3);
  const coverRound = run.rounds.find((r) => r.target === "cover");
  const paletteRound = run.rounds.find((r) => r.target === "palette");
  assert.equal(coverRound.guard_pass, true);
  assert.equal(coverRound.kept, true);
  assert.equal(coverRound.reason, "kept");
  assert.ok(coverRound.candidate_ms < coverRound.baseline_ms);
  assert.equal(paletteRound.guard_pass, true);
  assert.equal(paletteRound.kept, true);
  assert.equal(paletteRound.reason, "kept");
  assert.ok(paletteRound.candidate_ms < paletteRound.baseline_ms);

  const badBase64 = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: { ...cover, encodedRgba: "AAAA" } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(badBase64.ok, false);
  assert.ok(["E_FIXTURE", "E_BASELINE_GUARD"].includes(badBase64.error.code));

  const wrongRawLength = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, palette: { width: 8, height: 8, rgba: [1, 2, 3] } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(wrongRawLength.ok, false);
  assert.equal(wrongRawLength.error.code, "E_FIXTURE");

  const tooSmallCover = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover: { width: 4, height: 4, rgba: new Array(64).fill(0) } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(tooSmallCover.ok, false);
  assert.equal(tooSmallCover.error.code, "E_FIXTURE");
});

test("adversarialSelfTest exercises cover and palette checks and rejects tampered candidates", async () => {
  const cover = sampleCoverFixture();
  const st = await engine.adversarialSelfTest({
    color,
    fixtures: { ...tinyColorFixtures, cover, palette: cover },
  });
  assert.equal(st.ok, true, JSON.stringify(st.checks.filter((c) => !c.ok)));
  const coverCheck = st.checks.find((c) => c.id === "cover_guard_and_bad_candidates");
  const paletteCheck = st.checks.find((c) => c.id === "palette_guard_and_bad_candidates");
  assert.ok(coverCheck && coverCheck.ok);
  assert.ok(paletteCheck && paletteCheck.ok);
  assert.doesNotMatch(coverCheck.detail, /skipped/);
  assert.doesNotMatch(paletteCheck.detail, /skipped/);
  const catalog = st.checks.find((c) => c.id === "strategy_catalog");
  assert.ok(catalog && catalog.ok);
  assert.match(catalog.detail, /two extended/);
});

test("history accepts cover and palette targets and stays bounded to 64 entries", async () => {
  const cover = sampleCoverFixture();
  const prior = [];
  for (let i = 0; i < 100; i += 1) {
    prior.push({
      round: i + 1,
      target: i % 2 === 0 ? "cover" : "palette",
      candidate: i % 2 === 0 ? "cover-grid-v1" : "palette-extract-v1",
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
  const result = await engine.runSelfImprove({
    color,
    fixtures: { ...tinyColorFixtures, cover },
    iterations: 2,
    now: stepClock(),
    history: prior,
  });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.history.length, 64);
  assert.equal(result.history[result.history.length - 1].target, "cover");
  assert.equal(result.history[result.history.length - 2].target, "color");

  const rejected = await engine.runSelfImprove({
    color,
    fixtures: tinyColorFixtures,
    iterations: 2,
    now: stepClock(),
    history: [{ ...prior[0], target: "spatial" }],
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, "E_HISTORY");

  const hostBounded = validateHistoryEntries(prior.map((entry, index) => ({ ...entry, round: index + 1 })));
  assert.equal(hostBounded.length, 64);
  assert.equal(hostBounded[0].round, 37);
  assert.throws(() => validateHistoryEntries([{ ...prior[0], target: "spatial" }]), /target invalid/);
});

test("host CLI --extended runs six strategies with cover and palette kept and bounded history", () => {
  const out = tempOut("extended");
  const run = runCli(["--out", out, "--extended", "--iterations", "16"]);
  assert.equal(run.status, EXIT_OK, run.stderr || run.stdout);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.extended, true);
  assert.equal(summary.rounds.length, 6);
  assert.deepEqual(summary.rounds.map((r) => r.candidate), [
    "color-memo-v1",
    "pixel-cache-v1",
    "pixel-slice-v1",
    "pixel-sextet-v1",
    "cover-grid-v1",
    "palette-extract-v1",
  ]);
  assert.equal(summary.strategies.length, 6);
  assert.equal(summary.summary.kept, 6);
  const coverRound = summary.rounds.find((r) => r.target === "cover");
  const paletteRound = summary.rounds.find((r) => r.target === "palette");
  assert.equal(coverRound.guard_pass, true);
  assert.equal(coverRound.kept, true);
  assert.ok(coverRound.candidate_ms < coverRound.baseline_ms);
  assert.equal(paletteRound.guard_pass, true);
  assert.equal(paletteRound.kept, true);
  assert.ok(paletteRound.candidate_ms < paletteRound.baseline_ms);
  assert.equal(summary.cover.kept, true);
  assert.equal(summary.palette.kept, true);
  assert.match(summary.fixtures.coverGoldenDigest, /^[0-9a-f]{64}$/);
  assert.match(summary.fixtures.paletteGoldenDigest, /^[0-9a-f]{64}$/);
  assert.equal(summary.history.length, 6);
  assert.deepEqual(summary.history.map((r) => r.target), [
    "color", "pixel", "pixel", "pixel", "cover", "palette",
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "history.json"), "utf8")), summary.history);

  const outFive = tempOut("extended-five");
  const five = runCli(["--out", outFive, "--extended", "--rounds", "5", "--iterations", "16"]);
  assert.equal(five.status, EXIT_OK, five.stderr || five.stdout);
  const summaryFive = JSON.parse(five.stdout);
  assert.equal(summaryFive.rounds.length, 5);
  assert.equal(summaryFive.palette, null);
  assert.equal(summaryFive.cover.kept, true);

  const outBad = tempOut("rounds-five-base");
  const bad = runCli(["--out", outBad, "--rounds", "5"]);
  assert.equal(bad.status, EXIT_USAGE);
  assert.equal(JSON.parse(bad.stderr).error.code, "E_ARGUMENT");
});
