// node --test tools/selfimprove/test/engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as engine from "../../../web/self-improve/engine.mjs";
import * as color from "../../../app/src/main/assets/rosebuttonxxt/src/color/index.js";
import { decodePngBytes } from "../png.mjs";
import {
  createSlicePixelSampler,
  createBaselinePixelSampler,
  createCachedPixelSampler,
  samplePixel,
} from "../protocol.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const corpus = JSON.parse(fs.readFileSync(path.join(repoRoot, "tools", "selfimprove", "fixtures", "color-guard-corpus.json"), "utf8"));
const colorGolden = JSON.parse(fs.readFileSync(path.join(repoRoot, "tools", "selfimprove", "fixtures", "color-golden.json"), "utf8"));
const sampleGolden = JSON.parse(fs.readFileSync(path.join(repoRoot, "tools", "selfimprove", "fixtures", "sample-golden.json"), "utf8"));
const samplePng = path.join(repoRoot, "app", "src", "main", "assets", "rosebuttonxxt", "sample.png");

function samplePixelFixture() {
  const decoded = decodePngBytes(new Uint8Array(fs.readFileSync(samplePng)));
  assert.equal(decoded.width, sampleGolden.width);
  assert.equal(decoded.height, sampleGolden.height);
  return {
    width: decoded.width,
    height: decoded.height,
    encodedRgba: Buffer.from(decoded.rgba).toString("base64"),
    points: sampleGolden.points,
    invalid: sampleGolden.invalid,
  };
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

test("engine exposes exactly the four finalized exports and three strategy descriptors", () => {
  assert.deepEqual(Object.keys(engine).sort(), [
    "ENGINE_VERSION",
    "adversarialSelfTest",
    "listStrategies",
    "runSelfImprove",
  ]);
  assert.equal(engine.ENGINE_VERSION, "rosebutton.selfimprove.v1");
  const list = engine.listStrategies();
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((s) => [s.id, s.target]), [
    ["color-memo-v1", "color"],
    ["pixel-cache-v1", "pixel"],
    ["pixel-slice-v1", "pixel"],
  ]);
  for (const strategy of list) {
    assert.deepEqual(Object.keys(strategy).sort(), ["description", "id", "label", "target"]);
    assert.equal(typeof strategy.label, "string");
    assert.equal(typeof strategy.description, "string");
  }
  list[0].label = "mutated";
  assert.notEqual(engine.listStrategies()[0].label, "mutated");
});

test("real color core run keeps the guarded memo candidate and reports the exact shape", async () => {
  const result = await engine.runSelfImprove({ color });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.schema, "rosebutton.selfimprove.v1");
  assert.equal(result.rounds.length, 1);
  const round = result.rounds[0];
  assert.equal(round.round, 1);
  assert.equal(round.target, "color");
  assert.equal(round.candidate, "color-memo-v1");
  assert.equal(round.guard_pass, true);
  assert.deepEqual(round.guard_errors, []);
  assert.equal(round.kept, true);
  assert.equal(round.reason, "kept");
  assert.ok(round.candidate_ms < round.baseline_ms);
  assert.equal(round.best_ms, round.candidate_ms);
  assert.equal(typeof round.timestamp, "number");
  assert.ok(round.timestamp > 1_600_000_000_000);
  assert.equal(result.baseline.strategy, "baseline");
  assert.equal(result.baseline.target, "color");
  assert.equal(result.best.strategy, "color-memo-v1");
  assert.equal(result.summary.kept, 1);
  assert.equal(result.summary.rejected, 0);
  assert.equal(result.summary.guardFailures, 0);
  assert.equal(result.summary.baseline_ms, round.baseline_ms);
  assert.equal(result.summary.best_ms, round.candidate_ms);
  assert.ok(result.summary.speedup > 1);
  assert.equal(result.history.length, 1);
  assert.deepEqual(result.history[0], round);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("engine golden digest matches the committed host golden and rejects a wrong pinned digest", async () => {
  const good = await engine.runSelfImprove({
    color,
    fixtures: { color: { ...corpus, goldenSha256: colorGolden.digest } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(good.ok, true, JSON.stringify(good.error));
  assert.equal(good.rounds[0].guard_pass, true);
  assert.equal(good.rounds[0].kept, false);
  assert.equal(good.rounds[0].reason, "no_improvement");

  const bad = await engine.runSelfImprove({
    color,
    fixtures: { color: { ...corpus, goldenSha256: "0".repeat(64) } },
    iterations: 2,
    now: stepClock(),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "E_BASELINE_GUARD");
  assert.equal(bad.summary.speedup, null);
});

test("pixel target validates golden points and invalid coordinates and keeps cached and slice sampling", async () => {
  const fixture = samplePixelFixture();
  const result = await engine.runSelfImprove({ color, fixtures: { pixel: fixture } });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.rounds.length, 3);
  assert.deepEqual(result.rounds.map((round) => [round.round, round.target, round.candidate]), [
    [1, "color", "color-memo-v1"],
    [2, "pixel", "pixel-cache-v1"],
    [3, "pixel", "pixel-slice-v1"],
  ]);
  const cacheRound = result.rounds.find((round) => round.candidate === "pixel-cache-v1");
  const sliceRound = result.rounds.find((round) => round.candidate === "pixel-slice-v1");
  for (const round of [cacheRound, sliceRound]) {
    assert.equal(round.guard_pass, true);
    assert.deepEqual(round.guard_errors, []);
    assert.equal(round.kept, true);
    assert.equal(round.reason, "kept");
    assert.ok(round.candidate_ms < round.baseline_ms);
    assert.equal(round.best_ms, round.candidate_ms);
  }
  assert.ok(sliceRound.candidate_ms < cacheRound.candidate_ms);
  assert.equal(result.summary.kept, 3);
  assert.equal(result.summary.rejected, 0);
  assert.equal(result.summary.guardFailures, 0);
  assert.equal(result.history.length, 3);
});

test("pixel rounds select color, pixel-cache-v1 and pixel-slice-v1 without exceeding the cap", async () => {
  const fixture = samplePixelFixture();
  const one = await engine.runSelfImprove({ color, fixtures: { pixel: fixture }, rounds: 1, iterations: 2, now: stepClock() });
  assert.equal(one.ok, true, JSON.stringify(one.error));
  assert.deepEqual(one.rounds.map((round) => round.candidate), ["color-memo-v1"]);
  assert.equal(one.summary.kept, 0);
  assert.equal(one.summary.rejected, 1);

  const two = await engine.runSelfImprove({ color, fixtures: { pixel: fixture }, rounds: 2, iterations: 2, now: stepClock() });
  assert.equal(two.ok, true, JSON.stringify(two.error));
  assert.deepEqual(two.rounds.map((round) => [round.round, round.target, round.candidate]), [
    [1, "color", "color-memo-v1"],
    [2, "pixel", "pixel-cache-v1"],
  ]);
  assert.ok(two.rounds.every((round) => round.guard_pass && !round.kept && round.reason === "no_improvement"));
  assert.equal(two.history.length, 2);

  const three = await engine.runSelfImprove({ color, fixtures: { pixel: fixture }, rounds: 3, iterations: 2, now: stepClock() });
  assert.equal(three.ok, true, JSON.stringify(three.error));
  assert.deepEqual(three.rounds.map((round) => round.candidate), ["color-memo-v1", "pixel-cache-v1", "pixel-slice-v1"]);
  assert.ok(three.rounds.every((round) => round.guard_pass && !round.kept && round.reason === "no_improvement"));
  assert.equal(three.history.length, 3);
});

test("protocol slice sampler matches full decode for every residue, raw fixtures, invalid probes and mutation", () => {
  const fixture = samplePixelFixture();
  const slice = createSlicePixelSampler(fixture);
  const cached = createCachedPixelSampler(fixture);
  for (const point of fixture.points) {
    assert.deepEqual(slice.sample(point.x, point.y), cached.sample(point.x, point.y));
    assert.deepEqual(slice.sample(point.x, point.y).rgba, point.rgba);
  }
  for (const entry of fixture.invalid) {
    assert.deepEqual(slice.sample(entry.x, entry.y), cached.sample(entry.x, entry.y));
  }
  for (const probe of [NaN, Infinity, "0", undefined, null, -0, 0.5, 1000]) {
    assert.deepEqual(slice.sample(probe, 0), cached.sample(probe, 0));
    assert.deepEqual(slice.sample(0, probe), cached.sample(0, probe));
  }
  const mutated = slice.sample(fixture.points[0].x, fixture.points[0].y);
  mutated.rgba[0] = (mutated.rgba[0] + 1) % 256;
  mutated.rgba.push(99);
  assert.deepEqual(slice.sample(fixture.points[0].x, fixture.points[0].y).rgba, fixture.points[0].rgba);

  const sizes = [[1, 1], [2, 1], [2, 2], [3, 1], [5, 3], [7, 2], [199, 1]];
  for (const [width, height] of sizes) {
    const bytes = new Array(width * height * 4);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 37 + 11) & 255;
    const encoded = {
      width,
      height,
      encodedRgba: Buffer.from(bytes).toString("base64"),
    };
    const encodedBytes = Buffer.from(encoded.encodedRgba, "base64");
    const encodedSlice = createSlicePixelSampler(encoded);
    const rawSlice = createSlicePixelSampler({ width, height, rgba: bytes });
    const baseline = createBaselinePixelSampler(encoded);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const expected = samplePixel(encodedBytes, width, height, x, y);
        assert.deepEqual(encodedSlice.sample(x, y), baseline.sample(x, y));
        assert.deepEqual(encodedSlice.sample(x, y), expected);
        assert.deepEqual(rawSlice.sample(x, y), expected);
      }
    }
  }

  assert.throws(() => createSlicePixelSampler({ ...fixture, encodedRgba: fixture.encodedRgba.slice(0, -4) }));
  assert.throws(() => createSlicePixelSampler({ width: 2, height: 2, rgba: [1, 2, 3] }));
  assert.throws(() => createSlicePixelSampler({ width: 2, height: 2 }));
  const badChar = { width: 1, height: 1, encodedRgba: "!!!!!!!!" };
  assert.throws(() => createSlicePixelSampler(badChar).sample(0, 0), /base64/);
  const badPadding = { width: 1, height: 1, encodedRgba: "AAECAw=A" };
  assert.throws(() => createSlicePixelSampler(badPadding).sample(0, 0), /padding/);
});

test("pixel fixture tampering (wrong golden pixel, bad base64) fails closed", async () => {
  const fixture = samplePixelFixture();
  const wrongPoint = {
    ...fixture,
    points: fixture.points.map((point, index) => (index === 0 ? { ...point, rgba: [point.rgba[0] ^ 1, point.rgba[1], point.rgba[2], point.rgba[3]] } : point)),
  };
  const wrong = await engine.runSelfImprove({ color, fixtures: { pixel: wrongPoint }, now: stepClock() });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.code, "E_FIXTURE");

  const badBase64 = await engine.runSelfImprove({ color, fixtures: { pixel: { ...fixture, encodedRgba: "!!!!" } }, now: stepClock() });
  assert.equal(badBase64.ok, false);
  assert.equal(badBase64.error.code, "E_FIXTURE");

  const emptyInvalid = await engine.runSelfImprove({ color, fixtures: { pixel: { ...fixture, invalid: [] } }, now: stepClock() });
  assert.equal(emptyInvalid.ok, false);
  assert.equal(emptyInvalid.error.code, "E_FIXTURE");
});

test("fake equal clock never keeps and merged history is bounded to 64", async () => {
  const prior = [];
  for (let i = 0; i < 80; i += 1) {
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
  const result = await engine.runSelfImprove({
    color,
    fixtures: tinyColorFixtures,
    iterations: 2,
    now: stepClock(),
    history: prior,
  });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.rounds[0].guard_pass, true);
  assert.equal(result.rounds[0].kept, false);
  assert.equal(result.rounds[0].reason, "no_improvement");
  assert.equal(result.summary.speedup, 1);
  assert.equal(result.history.length, 64);
  assert.equal(prior.length, 80);
  assert.equal(result.history[result.history.length - 1].round, 1);
  assert.equal(result.history[0].timestamp, prior[prior.length - 63].timestamp);
});

test("hazardous baseline output, bad clock and malformed history fail closed", async () => {
  function breakFirstParse(colorImpl, transform) {
    let hit = false;
    return {
      parseColor(text) {
        const parsed = colorImpl.parseColor(text);
        if (!hit && parsed.ok === true) {
          hit = true;
          return { ...parsed, color: transform(parsed.color) };
        }
        return parsed;
      },
      formatAll: colorImpl.formatAll,
      fromRgba8: colorImpl.fromRgba8,
    };
  }
  const nanBaseline = await engine.runSelfImprove({
    color: breakFirstParse(color, (c) => ({ ...c, coordinates: [NaN, c.coordinates[1], c.coordinates[2]] })),
    fixtures: tinyColorFixtures,
    now: stepClock(),
  });
  assert.equal(nanBaseline.ok, false);
  assert.equal(nanBaseline.error.code, "E_BASELINE_GUARD");

  const negZeroBaseline = await engine.runSelfImprove({
    color: breakFirstParse(color, (c) => ({ ...c, coordinates: [-0, c.coordinates[1], c.coordinates[2]] })),
    fixtures: tinyColorFixtures,
    now: stepClock(),
  });
  assert.equal(negZeroBaseline.ok, false);
  assert.equal(negZeroBaseline.error.code, "E_BASELINE_GUARD");

  for (const now of [() => NaN, () => Infinity, () => -0, () => 5]) {
    const result = await engine.runSelfImprove({
      color,
      fixtures: tinyColorFixtures,
      iterations: 2,
      now,
    });
    assert.equal(result.ok, false);
    assert.ok(result.error.code === "E_CLOCK" || result.error.code === "E_METRIC", result.error.code);
  }
  let backwards = 10;
  const backwardsResult = await engine.runSelfImprove({
    color,
    fixtures: tinyColorFixtures,
    iterations: 2,
    now: () => { backwards -= 1; return backwards; },
  });
  assert.equal(backwardsResult.ok, false);
  assert.equal(backwardsResult.error.code, "E_CLOCK");

  const badHistory = await engine.runSelfImprove({
    color,
    fixtures: tinyColorFixtures,
    now: stepClock(),
    history: [{ round: 1, target: "color", candidate: "x", baseline_ms: NaN, best_ms: 1, guard_pass: true, guard_errors: [], kept: false, reason: "x", timestamp: 1 }],
  });
  assert.equal(badHistory.ok, false);
  assert.equal(badHistory.error.code, "E_HISTORY");

  const badRounds = await engine.runSelfImprove({ color, fixtures: tinyColorFixtures, rounds: 4 });
  assert.equal(badRounds.ok, false);
  assert.equal(badRounds.error.code, "E_ARGUMENT");
  const badIterations = await engine.runSelfImprove({ color, fixtures: tinyColorFixtures, iterations: 0 });
  assert.equal(badIterations.ok, false);
  assert.equal(badIterations.error.code, "E_ARGUMENT");
});

test("adversarialSelfTest passes with and without a pixel fixture and reports checks", async () => {
  const withPixel = await engine.adversarialSelfTest({
    color,
    fixtures: { color: { ...corpus, goldenSha256: colorGolden.digest }, pixel: samplePixelFixture() },
  });
  assert.equal(withPixel.ok, true, JSON.stringify(withPixel.checks.filter((c) => !c.ok)));
  assert.ok(withPixel.checks.length >= 16);
  for (const check of withPixel.checks) {
    assert.equal(check.ok, true, `${check.id}: ${check.detail}`);
    assert.equal(typeof check.id, "string");
    assert.equal(typeof check.detail, "string");
  }
  const pixelCheck = withPixel.checks.find((c) => c.id === "pixel_guard_and_invalid_coordinates");
  assert.ok(pixelCheck && !/skipped/.test(pixelCheck.detail));
  assert.match(pixelCheck.detail, /slice/);

  const withoutPixel = await engine.adversarialSelfTest({ color });
  assert.equal(withoutPixel.ok, true, JSON.stringify(withoutPixel.checks.filter((c) => !c.ok)));
  const skippedPixelCheck = withoutPixel.checks.find((c) => c.id === "pixel_guard_and_invalid_coordinates");
  assert.equal(skippedPixelCheck.ok, true);
  assert.match(skippedPixelCheck.detail, /skipped/);
});
