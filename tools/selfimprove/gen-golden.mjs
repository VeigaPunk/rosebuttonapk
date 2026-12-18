// Generates tools/selfimprove/fixtures/color-golden.json from the committed corpus and the
// unmodified rosebuttonxxt color core. Run: node tools/selfimprove/gen-golden.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runColorGuardPass,
  digestColorRecords,
  checkNotationCoverage,
  EXPECTED_NOTATIONS,
  canonicalJSON,
  sha256Hex,
} from "./protocol.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const corpusPath = path.join(here, "fixtures", "color-guard-corpus.json");
const goldenPath = path.join(here, "fixtures", "color-golden.json");
const colorPath = path.join(repoRoot, "app", "src", "main", "assets", "rosebuttonxxt", "src", "color", "index.js");

export async function computeCommittedGolden() {
  const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));
  const colorModule = await import(new URL(`file://${colorPath}`).href);
  const color = colorModule.default && colorModule.default.parseColor ? colorModule.default : colorModule;
  const pass = runColorGuardPass(color, corpus);
  if (pass.errors.length > 0) throw new Error(`baseline guard errors: ${pass.errors.slice(0, 5).join("; ")}`);
  const coverage = checkNotationCoverage(pass.records);
  if (!coverage.ok) {
    throw new Error(`notation coverage ${coverage.count}/${EXPECTED_NOTATIONS.length}: missing ${coverage.missing.join(",")} unexpected ${coverage.extra.join(",")}`);
  }
  const canonical = canonicalJSON(pass.records);
  const digest = digestColorRecords(pass.records);
  return {
    schema: "rosebutton.selfimprove.golden.v1",
    source: "app/src/main/assets/rosebuttonxxt/src/color/index.js",
    corpus: "tools/selfimprove/fixtures/color-guard-corpus.json",
    corpusSha256: sha256Hex(fs.readFileSync(corpusPath)),
    digest,
    canonicalBytes: Buffer.byteLength(canonical, "utf8"),
  };
}

async function main() {
  const check = process.argv.includes("--check");
  const golden = await computeCommittedGolden();
  if (check) {
    if (!fs.existsSync(goldenPath)) {
      console.error("color-golden.json is missing; run gen-golden.mjs");
      process.exit(1);
    }
    const existing = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
    if (existing.digest !== golden.digest || existing.corpusSha256 !== golden.corpusSha256) {
      console.error(`golden drift: committed=${existing.digest} computed=${golden.digest}`);
      process.exit(1);
    }
    console.log(`color golden matches: ${golden.digest}`);
    return;
  }
  fs.writeFileSync(goldenPath, `${JSON.stringify(golden, null, 2)}\n`);
  console.log(`wrote ${goldenPath}: ${golden.digest}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
