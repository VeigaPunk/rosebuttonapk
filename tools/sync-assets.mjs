#!/usr/bin/env node
// Sync the offline WebView assets into app/src/main/assets (CONTRACT.md §2).
//
// Sources (sibling checkouts, read-only; never written to):
//   - rosebutton       -> fresh production build in a scratch copy (sibling dist/ is stale)
//   - rosebuttonxxt    -> package snapshot + bundled Android page + sample PNG
//   - web/xxt-android.* and web/bridge/*, web/studio/** -> WebView pages owned by this repository
//   - web/self-improve/** -> optional recursively self-improving engine module (skipped when absent)
//   - profiles/android.toml -> bundled single-source-of-truth shortcut profile
//
// Usage:
//   node tools/sync-assets.mjs           write app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,studio,profiles}[,self-improve]
//   node tools/sync-assets.mjs --write   explicit write mode (same as no flags)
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

const BASE_MANAGED_DIRS = ["rosebutton", "rosebuttonxxt", "bridge", "studio", "profiles"];
const OPTIONAL_MANAGED_DIRS = ["self-improve"];

function usage() {
  return [
    "Usage: node tools/sync-assets.mjs [--write | --check]",
    "",
    "  (no flags)  rebuild/sync app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,studio,profiles} (+ self-improve when web/self-improve exists)",
    "  --write     explicit write mode (same as no flags)",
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
  // Copy only the modules reachable from the Android page (color/font core, renderer DOM
  // helpers, shared fonts, panel.css, favicon and sample.png). Extension-only files
  // (manifest, panel/background/content scripts, browser-api, lib/pixel.js which only
  // background.js imports, icons other than 32px) are deliberately excluded so the APK
  // carries no dead extension assets.
  const requiredXxt = [
    "icons/icon32.png", "src/color", "src/font", "src/ui/render.js",
    "src/ui/dom.js", "src/assets", "src/panel.css", "tools/e2e/fixtures/quad.png",
  ];
  for (const rel of requiredXxt) {
    if (!existsSync(join(XXT_DIR, rel))) fail(`rosebuttonxxt missing ${rel} at ${XXT_DIR}`);
  }
  mkdirSync(destDir, { recursive: true });

  copyFile(join(XXT_DIR, "icons", "icon32.png"), join(destDir, "icons", "icon32.png"));
  for (const dir of ["color", "font", "assets"]) {
    copyDirFiltered(join(XXT_DIR, "src", dir), join(destDir, "src", dir), () => true);
  }
  for (const file of ["ui/render.js", "ui/dom.js", "panel.css"]) {
    copyFile(join(XXT_DIR, "src", file), join(destDir, "src", file));
  }

  // Repository-owned Android page and bundled sample image.
  copyFile(join(REPO_ROOT, "web", "xxt-android.html"), join(destDir, "index.html"));
  copyFile(join(REPO_ROOT, "web", "xxt-android.js"), join(destDir, "xxt-android.js"));
  copyFile(join(REPO_ROOT, "web", "xxt-png.mjs"), join(destDir, "xxt-png.mjs"));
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
    "- Snapshot (Android-reachable whitelist): `icons/icon32.png`, `src/color/`, `src/font/`, `src/ui/render.js`, `src/ui/dom.js`, `src/assets/`, `src/panel.css` (extension-only files, tests and tools excluded).",
    "- Android page: `web/xxt-android.html` -> `index.html`, `web/xxt-android.js` -> `xxt-android.js`, `web/xxt-png.mjs` -> `xxt-png.mjs` (repository-owned; uses the real ES modules under `./src/` with no `chrome.*` APIs).",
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

function copyOwnedPage(srcRel, destDir, requiredFiles) {
  const srcDir = join(REPO_ROOT, srcRel);
  for (const required of requiredFiles) {
    if (!existsSync(join(srcDir, required))) throw new Error(`missing ${srcRel}/${required}`);
  }
  copyDirFiltered(srcDir, destDir, (from) => !from.endsWith(".map") && !basename(from).startsWith(".DS_Store"));
}

function copyStudioPage(destDir) {
  copyOwnedPage("web/studio", destDir, ["index.html", "studio.js", "studio.css", "models.json", "inspector.js"]);
  // CSP connect-src 'none' blocks fetch() and JSON module imports in WebView, so expose the
  // bundled compact catalog as a static ES module generated deterministically from models.json.
  const models = JSON.parse(readFileSync(join(destDir, "models.json"), "utf8"));
  const moduleText = [
    "// Generated from models.json by tools/sync-assets.mjs; do not hand-edit.",
    `export default ${JSON.stringify(models)};`,
    "",
  ].join("\n");
  writeFileSync(join(destDir, "models-data.js"), moduleText);
}

function copyOptionalSelfImprove(destDir) {
  const srcDir = join(REPO_ROOT, "web", "self-improve");
  if (!existsSync(srcDir)) return false;
  if (!existsSync(join(srcDir, "engine.mjs"))) {
    throw new Error("web/self-improve exists but engine.mjs is missing");
  }
  // Ship only the self-contained browser engine module; host tests/README stay out of the APK.
  copyFile(join(srcDir, "engine.mjs"), join(destDir, "engine.mjs"));
  return true;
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
  copyStudioPage(join(STAGE_DIR, "studio"));
  copyOptionalSelfImprove(join(STAGE_DIR, "self-improve"));
  copyProfileAsset(join(STAGE_DIR, "profiles"));
}

function activeManagedDirs() {
  return [
    ...BASE_MANAGED_DIRS,
    ...OPTIONAL_MANAGED_DIRS.filter((dir) => existsSync(join(STAGE_DIR, dir))),
  ];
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
  let write = false;
  for (const arg of args) {
    if (arg === "--check") check = true;
    else if (arg === "--write") write = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      return;
    } else fail(`unknown argument: ${arg}\n${usage()}`, 2);
  }
  if (check && write) fail("--write and --check are mutually exclusive\n" + usage(), 2);

  try {
    mkdirSync(RUN_DIR, { recursive: true });
    buildStage();

    const dirs = activeManagedDirs();
    if (check) {
      let failed = false;
      let totalFiles = 0;
      let totalBytes = 0;
      for (const dir of dirs) {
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
      for (const dir of OPTIONAL_MANAGED_DIRS) {
        if (dirs.includes(dir)) continue;
        if (existsSync(join(ASSETS_ROOT, dir))) {
          failed = true;
          console.error(`drift in app/src/main/assets/${dir}: present without web/${dir} source`);
        }
      }
      if (failed) {
        console.error(`sync-assets --check: FAILED (run: node tools/sync-assets.mjs)`);
        process.exitCode = 1;
        return;
      }
      const skipped = OPTIONAL_MANAGED_DIRS.filter((dir) => !dirs.includes(dir));
      const skipNote = skipped.length ? ` (skipped absent optional: ${skipped.join(", ")})` : "";
      console.log(`sync-assets --check: clean (${totalFiles} files, ${totalBytes} bytes across ${dirs.join(", ")}${skipNote})`);
      return;
    }

    let totalFiles = 0;
    let totalBytes = 0;
    for (const dir of dirs) {
      const dest = join(ASSETS_ROOT, dir);
      rmSync(dest, { recursive: true, force: true });
      cpSync(join(STAGE_DIR, dir), dest, { recursive: true });
      const stats = treeStats(readTree(dest));
      totalFiles += stats.count;
      totalBytes += stats.bytes;
      console.log(`synced app/src/main/assets/${dir}: ${stats.count} files, ${stats.bytes} bytes`);
    }
    for (const dir of OPTIONAL_MANAGED_DIRS) {
      if (dirs.includes(dir)) continue;
      rmSync(join(ASSETS_ROOT, dir), { recursive: true, force: true });
      console.log(`skipped optional app/src/main/assets/${dir}: web/${dir} source absent`);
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
