#!/usr/bin/env node
// Sync the offline WebView assets into app/src/main/assets (CONTRACT.md §2).
//
// Sources (sibling checkouts, read-only; never written to):
//   - rosebutton       -> fresh production build in a scratch copy (sibling dist/ is stale)
//   - rosebuttonxxt    -> package snapshot + bundled Android page + sample PNG
//   - web/xxt-android.* and web/bridge/* -> WebView pages owned by this repository
//   - profiles/android.toml -> bundled single-source-of-truth shortcut profile
//
// Usage:
//   node tools/sync-assets.mjs           write app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,profiles}
//   node tools/sync-assets.mjs --check   build the expected tree and fail if assets differ
//
// Node 24 ESM, zero dependencies.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_ROOT = join(REPO_ROOT, "app", "src", "main", "assets");
const ROSEBUTTON_DIR = process.env.RB_ROSEBUTTON_DIR || "/home/vgpnk/Projects/rosebutton";
const XXT_DIR = process.env.RB_ROSEBUTTONXXT_DIR || "/home/vgpnk/Projects/rosebuttonxxt";
const SCRATCH_BASE = process.env.RBAPK_TMP || "/fast/scratch/rosebuttonapk/tmp";
const SCRATCH_DIR = join(SCRATCH_BASE, "web-assets");
const RUN_DIR = join(SCRATCH_DIR, `run-${process.pid}`);
const BUILD_DIR = join(RUN_DIR, "rosebutton-build");
const STAGE_DIR = join(RUN_DIR, "stage");

const MANAGED_DIRS = ["rosebutton", "rosebuttonxxt", "bridge", "profiles"];

function usage() {
  return [
    "Usage: node tools/sync-assets.mjs [--check]",
    "",
    "  (no flags)  rebuild/sync app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,profiles}",
    "  --check     fail (exit 1) if synced assets differ from sources/pages",
    "",
    "Environment: RB_ROSEBUTTON_DIR, RB_ROSEBUTTONXXT_DIR, RBAPK_TMP",
  ].join("\n");
}

function fail(message, code = 1) {
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(relative(base, full).split(sep).join("/"));
    else if (entry.isSymbolicLink()) throw new Error(`unexpected symlink in asset tree: ${full}`);
  }
  return out.sort();
}

function readTree(dir) {
  const files = new Map();
  for (const rel of walk(dir)) files.set(rel, readFileSync(join(dir, rel)));
  return files;
}

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: process.env });
  if (result.error) throw new Error(`${label} failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    throw new Error(`${label} exited ${result.status}${output ? `\n${output}` : ""}`);
  }
  return result;
}

function gitField(dir, args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim();
}

function packageVersion(dir, name) {
  try {
    return JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
}

function copyDirFiltered(src, dest, filter) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (!filter(from, entry)) continue;
    if (entry.isDirectory()) copyDirFiltered(from, to, filter);
    else if (entry.isFile()) cpSync(from, to);
    else if (entry.isSymbolicLink()) throw new Error(`unexpected symlink while copying: ${from}`);
  }
}

function copyFile(src, dest) {
  if (!existsSync(src)) throw new Error(`missing source file: ${src}`);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
}

function copyFreshRosebuttonDist(destDir) {
  if (!existsSync(join(ROSEBUTTON_DIR, "src"))) fail(`rosebutton source not found at ${ROSEBUTTON_DIR}`);
  for (const [pkg, rel] of [["vite", "vite/bin/vite.js"], ["typescript", "typescript/bin/tsc"]]) {
    if (!existsSync(join(ROSEBUTTON_DIR, "node_modules", rel))) {
      fail(`rosebutton build tool ${pkg} missing at ${ROSEBUTTON_DIR}/node_modules (run npm install there first)`);
    }
  }
  rmSync(BUILD_DIR, { recursive: true, force: true });
  mkdirSync(BUILD_DIR, { recursive: true });

  // Copy the source tree into scratch; never build inside or write to the sibling checkout.
  const skipTop = new Set(["node_modules", "dist", ".git", ".tower"]);
  for (const entry of readdirSync(ROSEBUTTON_DIR, { withFileTypes: true })) {
    if (skipTop.has(entry.name)) continue;
    cpSync(join(ROSEBUTTON_DIR, entry.name), join(BUILD_DIR, entry.name), { recursive: true });
  }
  // Shallow-link node_modules entries into a real scratch directory so Vite's temp config
  // directory (node_modules/.vite-temp) is written in scratch, not in the sibling repo.
  const srcNM = join(ROSEBUTTON_DIR, "node_modules");
  const dstNM = join(BUILD_DIR, "node_modules");
  mkdirSync(dstNM, { recursive: true });
  for (const entry of readdirSync(srcNM)) {
    if (entry === ".vite-temp" || entry === ".vite" || entry === ".vitest-cache") continue;
    symlinkSync(join(srcNM, entry), join(dstNM, entry));
  }

  const tscBin = join(dstNM, "typescript", "bin", "tsc");
  const viteBin = join(dstNM, "vite", "bin", "vite.js");
  run(process.execPath, [tscBin, "-p", "tsconfig.json", "--noEmit"], BUILD_DIR, "rosebutton typecheck");
  run(process.execPath, [viteBin, "build"], BUILD_DIR, "rosebutton vite build");

  const distDir = join(BUILD_DIR, "dist");
  if (!existsSync(join(distDir, "index.html"))) fail(`rosebutton build produced no dist/index.html in ${BUILD_DIR}`);
  copyDirFiltered(distDir, destDir, (from) => !from.endsWith(".map") && !basename(from).startsWith(".DS_Store"));

  const commit = gitField(ROSEBUTTON_DIR, ["rev-parse", "HEAD"]) || "unknown";
  const short = commit === "unknown" ? commit : commit.slice(0, 7);
  const date = gitField(ROSEBUTTON_DIR, ["show", "-s", "--format=%cI", "HEAD"]) || "unknown";
  const subject = gitField(ROSEBUTTON_DIR, ["show", "-s", "--format=%s", "HEAD"]) || "";
  const utcDate = date === "unknown" ? "unknown" : new Date(date).toISOString().slice(0, 10);
  const porcelain = gitField(ROSEBUTTON_DIR, ["status", "--porcelain"]);
  const treeState = porcelain === null ? "unknown" : porcelain === "" ? "clean" : "dirty (uncommitted changes present when synced)";
  const files = walk(destDir);
  const totalBytes = files.reduce((sum, rel) => sum + statSync(join(destDir, rel)).size, 0);
  const lines = [
    "# rosebutton build provenance",
    "",
    "This directory is a synced copy of a fresh production build of `rosebutton`; do not hand-edit.",
    "",
    `- Source repository: \`rosebutton\` (sibling checkout; commit recorded below)`,
    `- Source commit: \`${commit}\` (${short}${subject ? ` ${subject}` : ""})`,
    `- Source commit date: ${date}`,
    `- Source tree at sync: ${treeState}`,
    `- Build date (UTC): ${utcDate} (derived deterministically from the source commit date; each sync builds fresh in local scratch)`,
    "- Build command: `tsc -p tsconfig.json --noEmit && vite build`",
    `- Toolchain: Node ${process.version}, vite ${packageVersion(ROSEBUTTON_DIR, "vite")}, typescript ${packageVersion(ROSEBUTTON_DIR, "typescript")}`,
    "- Build method: fresh copy of the source tree built in temporary scratch under `$RBAPK_TMP/web-assets` without writing to the sibling checkout; the sibling `dist/` is not used because it predates the current source.",
    "- Excluded: `*.map` source maps (the JS keeps its sourceMappingURL comment; devtools simply misses the map).",
    "- Served by Android WebView at `https://appassets.androidplatform.net/rosebutton/index.html` (assets mapped 1:1 to `app/src/main/assets/<path>` via `shouldInterceptRequest`/`WebViewAssetLoader`; `file://` fails module/CSS/font CORS checks).",
    `- Bundle files: ${files.length}, ${totalBytes} bytes (excluding this PROVENANCE.md)`,
    "",
    "## Bundle files",
    "",
    "| file | bytes | sha256 |",
    "| --- | ---: | --- |",
  ];
  for (const rel of files) {
    const data = readFileSync(join(destDir, rel));
    lines.push(`| \`${rel}\` | ${data.length} | \`${sha256(data)}\` |`);
  }
  writeFileSync(join(destDir, "PROVENANCE.md"), `${lines.join("\n")}\n`);
}

function copyXxtSnapshot(destDir) {
  if (!existsSync(join(XXT_DIR, "src"))) fail(`rosebuttonxxt source not found at ${XXT_DIR}`);
  const requiredXxt = [
    "manifest.json", "icons", "src/color", "src/font", "src/lib", "src/ui", "src/assets", "src/content",
    "src/panel.css", "src/panel.html", "src/panel.js", "src/background.js", "tools/e2e/fixtures/quad.png",
  ];
  for (const rel of requiredXxt) {
    if (!existsSync(join(XXT_DIR, rel))) fail(`rosebuttonxxt missing ${rel} at ${XXT_DIR}`);
  }
  mkdirSync(destDir, { recursive: true });

  copyFile(join(XXT_DIR, "manifest.json"), join(destDir, "manifest.json"));
  copyDirFiltered(join(XXT_DIR, "icons"), join(destDir, "icons"), () => true);
  for (const dir of ["color", "font", "lib", "ui", "assets"]) {
    copyDirFiltered(join(XXT_DIR, "src", dir), join(destDir, "src", dir), () => true);
  }
  for (const file of ["panel.css", "panel.html", "panel.js", "background.js"]) {
    copyFile(join(XXT_DIR, "src", file), join(destDir, "src", file));
  }
  copyDirFiltered(join(XXT_DIR, "src", "content"), join(destDir, "src", "content"), () => true);

  // Repository-owned Android page and bundled sample image.
  copyFile(join(REPO_ROOT, "web", "xxt-android.html"), join(destDir, "index.html"));
  copyFile(join(REPO_ROOT, "web", "xxt-android.js"), join(destDir, "xxt-android.js"));
  const sampleSrc = join(XXT_DIR, "tools", "e2e", "fixtures", "quad.png");
  copyFile(sampleSrc, join(destDir, "sample.png"));
  const sample = readFileSync(sampleSrc);

  const commit = gitField(XXT_DIR, ["rev-parse", "HEAD"]) || "unknown";
  const short = commit === "unknown" ? commit : commit.slice(0, 7);
  const date = gitField(XXT_DIR, ["show", "-s", "--format=%cI", "HEAD"]) || "unknown";

  const lines = [
    "# rosebuttonxxt asset provenance",
    "",
    "This directory is a synced snapshot of the `rosebuttonxxt` package plus the Android WebView page; do not hand-edit.",
    "",
    `- Source commit: \`${commit}\` (${short})`,
    `- Source commit date: ${date}`,
    "- Snapshot: `manifest.json`, `icons/`, `src/color/`, `src/font/`, `src/lib/`, `src/ui/`, `src/assets/`, `src/content/`, `src/panel.css`, `src/panel.html`, `src/panel.js`, `src/background.js` (tests and tools excluded).",
    "- Android page: `web/xxt-android.html` -> `index.html`, `web/xxt-android.js` -> `xxt-android.js` (repository-owned; uses the real ES modules under `./src/` with no `chrome.*` APIs).",
    `- Sample image: \`tools/e2e/fixtures/quad.png\` -> \`sample.png\` (${sample.length} bytes, sha256 \`${sha256(sample)}\`).`,
  ];
  writeFileSync(join(destDir, "PROVENANCE.md"), `${lines.join("\n")}\n`);
}

function copyBridgePage(destDir) {
  const srcDir = join(REPO_ROOT, "web", "bridge");
  for (const required of ["index.html", "bridge.js"]) {
    if (!existsSync(join(srcDir, required))) throw new Error(`missing web/bridge/${required}`);
  }
  copyDirFiltered(srcDir, destDir, () => true);
}

function copyProfileAsset(destDir) {
  copyFile(join(REPO_ROOT, "profiles", "android.toml"), join(destDir, "android.toml"));
}

function buildStage() {
  rmSync(STAGE_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_DIR, { recursive: true });
  copyFreshRosebuttonDist(join(STAGE_DIR, "rosebutton"));
  copyXxtSnapshot(join(STAGE_DIR, "rosebuttonxxt"));
  copyBridgePage(join(STAGE_DIR, "bridge"));
  copyProfileAsset(join(STAGE_DIR, "profiles"));
}

function treeStats(files) {
  let bytes = 0;
  for (const data of files.values()) bytes += data.length;
  return { count: files.size, bytes };
}

function compareTrees(expectedDir, actualDir) {
  const expected = readTree(expectedDir);
  const actual = existsSync(actualDir) ? readTree(actualDir) : new Map();
  const diffs = [];
  for (const [rel, data] of expected) {
    const other = actual.get(rel);
    if (!other) diffs.push(`missing: ${rel}`);
    else if (!data.equals(other)) diffs.push(`changed: ${rel}`);
  }
  for (const rel of actual.keys()) {
    if (!expected.has(rel)) diffs.push(`extra: ${rel}`);
  }
  return diffs;
}

function main() {
  const args = process.argv.slice(2);
  let check = false;
  for (const arg of args) {
    if (arg === "--check") check = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      return;
    } else fail(`unknown argument: ${arg}\n${usage()}`, 2);
  }

  try {
    mkdirSync(RUN_DIR, { recursive: true });
    buildStage();

    if (check) {
      let failed = false;
      let totalFiles = 0;
      let totalBytes = 0;
      for (const dir of MANAGED_DIRS) {
        const diffs = compareTrees(join(STAGE_DIR, dir), join(ASSETS_ROOT, dir));
        const stats = treeStats(readTree(join(STAGE_DIR, dir)));
        totalFiles += stats.count;
        totalBytes += stats.bytes;
        if (diffs.length > 0) {
          failed = true;
          console.error(`drift in app/src/main/assets/${dir} (${diffs.length}):`);
          for (const line of diffs.slice(0, 40)) console.error(`  ${line}`);
          if (diffs.length > 40) console.error(`  ... ${diffs.length - 40} more`);
        }
      }
      if (failed) {
        console.error(`sync-assets --check: FAILED (run: node tools/sync-assets.mjs)`);
        process.exitCode = 1;
        return;
      }
      console.log(`sync-assets --check: clean (${totalFiles} files, ${totalBytes} bytes across ${MANAGED_DIRS.join(", ")})`);
      return;
    }

    let totalFiles = 0;
    let totalBytes = 0;
    for (const dir of MANAGED_DIRS) {
      const dest = join(ASSETS_ROOT, dir);
      rmSync(dest, { recursive: true, force: true });
      cpSync(join(STAGE_DIR, dir), dest, { recursive: true });
      const stats = treeStats(readTree(dest));
      totalFiles += stats.count;
      totalBytes += stats.bytes;
      console.log(`synced app/src/main/assets/${dir}: ${stats.count} files, ${stats.bytes} bytes`);
    }
    console.log(`sync-assets: written ${totalFiles} files, ${totalBytes} bytes`);
  } catch (error) {
    console.error(`sync-assets: ${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    rmSync(RUN_DIR, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`sync-assets: ${error && error.message ? error.message : String(error)}`);
  process.exitCode = (error && error.exitCode) || 1;
}
