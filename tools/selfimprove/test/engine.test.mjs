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
  createSextetPixelSampler,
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

test("engine exposes exactly the four finalized exports and four strategy descriptors", () => {
  assert.deepEqual(Object.keys(engine).sort(), [
    "ENGINE_VERSION",
    "adversarialSelfTest",
    "listStrategies",
    "runSelfImprove",
  ]);
  assert.equal(engine.ENGINE_VERSION, "rosebutton.selfimprove.v1");
  const list = engine.listStrategies();
  assert.equal(list.length, 4);
  assert.deepEqual(list.map((s) => [s.id, s.target]), [
    ["color-memo-v1", "color"],
    ["pixel-cache-v1", "pixel"],
    ["pixel-slice-v1", "pixel"],
    ["pixel-sextet-v1", "pixel"],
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

test("pixel target validates golden points and invalid coordinates and keeps cached, slice and sextet sampling", async () => {
  const fixture = samplePixelFixture();
  const result = await engine.runSelfImprove({ color, fixtures: { pixel: fixture } });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.rounds.length, 4);
  assert.deepEqual(result.rounds.map((round) => [round.round, round.target, round.candidate]), [
    [1, "color", "color-memo-v1"],
    [2, "pixel", "pixel-cache-v1"],
    [3, "pixel", "pixel-slice-v1"],
    [4, "pixel", "pixel-sextet-v1"],
  ]);
  const cacheRound = result.rounds.find((round) => round.candidate === "pixel-cache-v1");
  const sliceRound = result.rounds.find((round) => round.candidate === "pixel-slice-v1");
  const sextetRound = result.rounds.find((round) => round.candidate === "pixel-sextet-v1");
  for (const round of [cacheRound, sliceRound, sextetRound]) {
    assert.equal(round.guard_pass, true);
    assert.deepEqual(round.guard_errors, []);
    assert.equal(round.kept, true);
    assert.equal(round.reason, "kept");
    assert.ok(round.candidate_ms < round.baseline_ms);
    assert.equal(round.best_ms, round.candidate_ms);
  }
  assert.ok(sliceRound.candidate_ms < cacheRound.candidate_ms);
  assert.equal(result.summary.kept, 4);
  assert.equal(result.summary.rejected, 0);
  assert.equal(result.summary.guardFailures, 0);
  assert.equal(result.history.length, 4);
});

test("pixel rounds select color, pixel-cache-v1, pixel-slice-v1 and pixel-sextet-v1 without exceeding the cap", async () => {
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

  const four = await engine.runSelfImprove({ color, fixtures: { pixel: fixture }, rounds: 4, iterations: 2, now: stepClock() });
  assert.equal(four.ok, true, JSON.stringify(four.error));
  assert.deepEqual(four.rounds.map((round) => round.candidate), [
    "color-memo-v1",
    "pixel-cache-v1",
    "pixel-slice-v1",
    "pixel-sextet-v1",
  ]);
  assert.ok(four.rounds.every((round) => round.guard_pass && !round.kept && round.reason === "no_improvement"));
  assert.equal(four.history.length, 4);

  const five = await engine.runSelfImprove({ color, fixtures: { pixel: fixture }, rounds: 5, iterations: 2, now: stepClock() });
  assert.equal(five.ok, false);
  assert.equal(five.error.code, "E_ARGUMENT");
});

test("protocol slice and sextet samplers match full decode for every residue, raw fixtures, invalid probes and mutation", () => {
  const fixture = samplePixelFixture();
  const slice = createSlicePixelSampler(fixture);
  const sextet = createSextetPixelSampler(fixture);
  const cached = createCachedPixelSampler(fixture);
  for (const point of fixture.points) {
    assert.deepEqual(slice.sample(point.x, point.y), cached.sample(point.x, point.y));
    assert.deepEqual(slice.sample(point.x, point.y).rgba, point.rgba);
    assert.deepEqual(sextet.sample(point.x, point.y), cached.sample(point.x, point.y));
    assert.deepEqual(sextet.sample(point.x, point.y).rgba, point.rgba);
  }
  for (const entry of fixture.invalid) {
    assert.deepEqual(slice.sample(entry.x, entry.y), cached.sample(entry.x, entry.y));
    assert.deepEqual(sextet.sample(entry.x, entry.y), cached.sample(entry.x, entry.y));
  }
  for (const probe of [NaN, Infinity, "0", undefined, null, -0, 0.5, 1000]) {
    assert.deepEqual(slice.sample(probe, 0), cached.sample(probe, 0));
    assert.deepEqual(sextet.sample(probe, 0), cached.sample(probe, 0));
    assert.deepEqual(slice.sample(0, probe), cached.sample(0, probe));
    assert.deepEqual(sextet.sample(0, probe), cached.sample(0, probe));
  }
  for (const sampler of [slice, sextet]) {
    const mutated = sampler.sample(fixture.points[0].x, fixture.points[0].y);
    mutated.rgba[0] = (mutated.rgba[0] + 1) % 256;
    mutated.rgba.push(99);
    mutated.x = 12345;
    assert.deepEqual(sampler.sample(fixture.points[0].x, fixture.points[0].y).rgba, fixture.points[0].rgba);
    assert.equal(sampler.sample(fixture.points[0].x, fixture.points[0].y).x, fixture.points[0].x);
  }

  const sizes = [[1, 1], [2, 1], [2, 2], [3, 1], [5, 3], [7, 2], [17, 3], [199, 1]];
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
    const encodedSextet = createSextetPixelSampler(encoded);
    const rawSextet = createSextetPixelSampler({ width, height, rgba: bytes });
    const baseline = createBaselinePixelSampler(encoded);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const expected = samplePixel(encodedBytes, width, height, x, y);
        assert.deepEqual(encodedSlice.sample(x, y), baseline.sample(x, y));
        assert.deepEqual(encodedSlice.sample(x, y), expected);
        assert.deepEqual(rawSlice.sample(x, y), expected);
        assert.deepEqual(encodedSextet.sample(x, y), expected);
        assert.deepEqual(rawSextet.sample(x, y), expected);
      }
    }
    // Second full sweep exercises ring hits and eviction after a wrap-around.
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const expected = samplePixel(encodedBytes, width, height, x, y);
        assert.deepEqual(encodedSextet.sample(x, y), expected);
        assert.deepEqual(rawSextet.sample(x, y), expected);
      }
    }
  }

  for (const make of [
    () => createSlicePixelSampler({ ...fixture, encodedRgba: fixture.encodedRgba.slice(0, -4) }),
    () => createSextetPixelSampler({ ...fixture, encodedRgba: fixture.encodedRgba.slice(0, -4) }),
  ]) {
    assert.throws(make);
  }
  for (const make of [
    (fixture) => createSlicePixelSampler(fixture),
    (fixture) => createSextetPixelSampler(fixture),
  ]) {
    assert.throws(() => make({ width: 2, height: 2, rgba: [1, 2, 3] }));
    assert.throws(() => make({ width: 2, height: 2 }));
    const badChar = { width: 1, height: 1, encodedRgba: "!!!!!!!!" };
    assert.throws(() => make(badChar).sample(0, 0), /base64/);
    const badPadding = { width: 1, height: 1, encodedRgba: "AAECAw=A" };
    assert.throws(() => make(badPadding).sample(0, 0), /padding/);
    const badMidPadding = { width: 2, height: 1, encodedRgba: "AA=A" + "AAAAAAAA" };
    assert.throws(() => make(badMidPadding).sample(0, 0), /padding/);
  }

  const collisionFixtures = (() => {
    const seen = new Map();
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        const slot = ((x * 31) ^ (y * 17)) & 1023;
        if (seen.has(slot)) return [seen.get(slot), { x, y }];
        seen.set(slot, { x, y });
      }
    }
    throw new Error("no hash collision pair found");
  })();
  const collisionBytes = new Array(64 * 32 * 4);
  for (let i = 0; i < collisionBytes.length; i += 1) collisionBytes[i] = (i * 53 + 7) & 255;
  const collisionEncoded = { width: 64, height: 32, encodedRgba: Buffer.from(collisionBytes).toString("base64") };
  const collisionSextet = createSextetPixelSampler(collisionEncoded);
  const collisionBaseline = createBaselinePixelSampler(collisionEncoded);
  for (let pass = 0; pass < 3; pass += 1) {
    for (const point of collisionFixtures) {
      assert.deepEqual(collisionSextet.sample(point.x, point.y), collisionBaseline.sample(point.x, point.y));
    }
  }
  const whiteRaw = { width: 1, height: 1, rgba: [255, 255, 255, 255] };
  const whiteSextet = createSextetPixelSampler(whiteRaw);
  const whiteSlice = createSlicePixelSampler(whiteRaw);
  assert.deepEqual(whiteSextet.sample(0, 0), whiteSlice.sample(0, 0));
  assert.deepEqual(whiteSextet.sample(0, 0), whiteSlice.sample(0, 0));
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

  const badRounds = await engine.runSelfImprove({ color, fixtures: tinyColorFixtures, rounds: 5 });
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
  assert.match(pixelCheck.detail, /sextet/);
  const badPixelCheck = withPixel.checks.find((c) => c.id === "pixel_bad_candidate_rejected");
  assert.ok(badPixelCheck && !/skipped/.test(badPixelCheck.detail));
  assert.match(badPixelCheck.detail, /rejected/);

  const withoutPixel = await engine.adversarialSelfTest({ color });
  assert.equal(withoutPixel.ok, true, JSON.stringify(withoutPixel.checks.filter((c) => !c.ok)));
  const skippedPixelCheck = withoutPixel.checks.find((c) => c.id === "pixel_guard_and_invalid_coordinates");
  assert.equal(skippedPixelCheck.ok, true);
  assert.match(skippedPixelCheck.detail, /skipped/);
  const skippedBadPixelCheck = withoutPixel.checks.find((c) => c.id === "pixel_bad_candidate_rejected");
  assert.equal(skippedBadPixelCheck.ok, true);
  assert.match(skippedBadPixelCheck.detail, /skipped/);
});
