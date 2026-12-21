#!/usr/bin/env node
// Sync the offline WebView assets into app/src/main/assets (CONTRACT.md §2).
//
// Sources (sibling checkouts, read-only; never written to):
//   - rosebutton       -> fresh production build in a scratch copy (sibling dist/ is stale)
//   - rosebuttonxxt    -> package snapshot + bundled Android page + sample PNG
//   - web/xxt-android.* and web/bridge/*, web/studio/**, web/direction/** -> WebView pages owned by this repository
//   - web/self-improve/** -> optional recursively self-improving engine module (skipped when absent)
//   - profiles/android.toml -> bundled single-source-of-truth shortcut profile
//
// The three shared JetBrains Mono text weights are subset deterministically at sync time
// (python3 + fontTools) to ASCII, Latin-1, General Punctuation, Arrows, Mathematical Operators,
// Box Drawing, Geometric Shapes and the characters used by the synced bundle, keeping hinting
// and the OFL name records. Trailing sourceMappingURL comments are stripped from synced
// JS/MJS/CSS; CSS comments (except /*!) are stripped outside strings and url() tokens; ordinary
// HTML comments are stripped outside raw-text elements (conditional comments preserved).
// Non-rosebutton .js/.mjs assets are minified per file with rolldown from rosebutton's
// node_modules (treeshake disabled, relative imports kept external); the rosebutton Vite
// bundle is already minified.
//
// Usage:
//   node tools/sync-assets.mjs           write app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,studio,direction,profiles}[,self-improve]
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
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_ROOT = join(REPO_ROOT, "app", "src", "main", "assets");
const ROSEBUTTON_DIR = process.env.RB_ROSEBUTTON_DIR || "/home/vgpnk/Projects/rosebutton";
const XXT_DIR = process.env.RB_ROSEBUTTONXXT_DIR || "/home/vgpnk/Projects/rosebuttonxxt";
const SCRATCH_BASE = process.env.RBAPK_TMP || "/fast/scratch/rbx-r4/tmp";
const SCRATCH_DIR = join(SCRATCH_BASE, "web-assets");
const RUN_DIR = join(SCRATCH_DIR, `run-${process.pid}`);
const BUILD_DIR = join(RUN_DIR, "rosebutton-build");
const STAGE_DIR = join(RUN_DIR, "stage");

const BASE_MANAGED_DIRS = ["rosebutton", "rosebuttonxxt", "bridge", "studio", "direction", "profiles"];
const OPTIONAL_MANAGED_DIRS = ["self-improve"];
const SHARED_FONT_WEIGHTS = ["Regular", "SemiBold", "Bold"];
const FONT_SUBSET_RANGES = [
  [0x20, 0x7e], // printable ASCII
  [0xa0, 0xff], // Latin-1 Supplement
  [0x2000, 0x206f], // General Punctuation
  [0x2190, 0x21ff], // Arrows
  [0x2200, 0x22ff], // Mathematical Operators
  [0x2500, 0x257f], // Box Drawing
  [0x25a0, 0x25ff], // Geometric Shapes
];
const FONT_SUBSET_SAMPLE = "rosebuttonxxt — All 43 color notations #ff5c8a → ← ↑ ↓ … ± ≤ ≥ × ° é ñ ü ● ○ △ □ ─│┌┐└┘";
const TEXT_ASSET_EXTENSIONS = new Set([
  ".html", ".htm", ".js", ".mjs", ".css", ".json", ".toml", ".txt", ".md", ".svg", ".webmanifest",
]);
const SCRIPT_ASSET_EXTENSIONS = new Set([".js", ".mjs"]);
const MINIFIED_MANAGED_DIRS = ["rosebuttonxxt", "bridge", "studio", "direction", "self-improve"];
// tools/selfimprove selftest tampers the literal `text: written` line in the bundled color
// core index.js to prove golden rejection; keep that single module readable and minify the
// rest of the module graph (semantics and golden digest are unchanged).
const MINIFY_EXEMPT = new Set(["rosebuttonxxt/src/color/index.js"]);
let rolldownLoader = null;
const FONT_SUBSET_PYTHON = String.raw`
import json
import os
import sys

from fontTools import version as fonttools_version
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

spec_path = sys.argv[1]
with open(spec_path, "r", encoding="utf-8") as handle:
    spec = json.load(handle)

ranges = spec["ranges"]
bundle = set(spec["bundle"])
sample = [ord(ch) for ch in spec.get("sample", "")]
report = {"version": fonttools_version, "fonts": []}

for item in spec["fonts"]:
    path = item["path"]
    before = os.path.getsize(path)
    font = TTFont(path, recalcTimestamp=False, recalcBBoxes=True)
    original = set((font.getBestCmap() or {}).keys())
    wanted = set(cp for cp in bundle if cp in original)
    for low, high in ranges:
        wanted.update(cp for cp in range(low, high + 1) if cp in original)
    options = Options()
    options.hinting = True
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.notdef_outline = True
    options.recommended_glyphs = True
    options.layout_features = ["*"]
    subsetter = Subsetter(options=options)
    subsetter.populate(unicodes=sorted(wanted))
    subsetter.subset(font)
    font.flavor = "woff2"
    temp_path = path + ".subset"
    font.save(temp_path)
    check = TTFont(temp_path, recalcTimestamp=False)
    cmap = set((check.getBestCmap() or {}).keys())
    missing = sorted(cp for cp in wanted if cp not in cmap)
    if missing:
        raise SystemExit("font subset missing requested codepoints: %s" % missing[:10])
    sample_missing = sorted(cp for cp in sample if cp in original and cp not in cmap)
    if sample_missing:
        raise SystemExit("font subset missing sample codepoints: %s" % sample_missing)
    names = {record.nameID for record in check["name"].names}
    if 13 not in names or 14 not in names:
        raise SystemExit("font subset lost OFL name records")
    os.replace(temp_path, path)
    report["fonts"].append({
        "weight": item["weight"],
        "bytes_before": before,
        "bytes_after": os.path.getsize(path),
        "glyphs": len(check.getGlyphOrder()),
        "codepoints": len(cmap),
    })

print(json.dumps(report, sort_keys=True))
`;
const ROSE_PWA_PRUNED = [
  "favicon.svg",
  "manifest.webmanifest",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

function usage() {
  return [
    "Usage: node tools/sync-assets.mjs [--write | --check]",
    "",
    "  (no flags)  rebuild/sync app/src/main/assets/{rosebutton,rosebuttonxxt,bridge,studio,direction,profiles} (+ self-improve when web/self-improve exists)",
    "  --write     explicit write mode (same as no flags)",
    "  --check     fail (exit 1) if synced assets differ from sources/pages",
    "",
    "Requires python3 with fontTools (deterministic text-font subsetting) and rosebutton's node_modules (vite, typescript, rolldown).",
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

function pruneEmptyDirs(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmptyDirs(join(dir, entry.name));
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
}

// Drop inert <link> tags for PWA shell assets from a Vite-built index.html: WebView tabs use
// native UI and launcher icons come from res/mipmap, so favicons/manifests do nothing there.
function stripInertHeadLinks(html, relNames) {
  const wanted = new Set(relNames);
  return html.replace(/^[ \t]*<link\b[^>]*>[ \t]*\r?\n?/gim, (tag) => {
    const match = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(tag);
    if (!match) return tag;
    const tokens = (match[1] ?? match[2] ?? match[3] ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return tokens.some((token) => wanted.has(token)) ? "" : tag;
  });
}

// Drop trailing sourceMappingURL comments from JS/MJS (and CSS uses the comment scanner below),
// since *.map files are never copied into the APK.
function stripTrailingSourceMappingUrl(text) {
  const match = /(?:^|\r?\n)[ \t]*(?:\/\/[#@][ \t]*sourceMappingURL=[^\r\n]*|\/\*[#@][ \t]*sourceMappingURL=(?:(?!\*\/)[^\r\n])*\*\/)[ \t]*(?:\r?\n)?[ \t]*$/.exec(text);
  return match ? text.slice(0, match.index) : text;
}

function isCssNameChar(ch) {
  if (!ch) return false;
  const code = ch.codePointAt(0);
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || ch === "_" || ch === "-" || ch === "\\" || code >= 0x80;
}

// Removing a CSS comment is equivalent only when the surrounding characters cannot merge into
// one token without it; otherwise keep the comment (comments emit no whitespace token, so a
// space is not always behavior-identical either).
function cssCommentDeletionMerges(prev, next) {
  if (!prev || !next || /\s/.test(prev) || /\s/.test(next)) return false;
  const prevName = isCssNameChar(prev);
  const nextName = isCssNameChar(next);
  if (prevName && (nextName || next === "(" || next === "%")) return true;
  if ((prev === "#" || prev === "@") && nextName) return true;
  if (prev === "\\" || next === "\\") return true;
  if (prev === "/" && next === "*") return true;
  if (prev === "<" && next === "!") return true;
  if (prev === "-" && next === ">") return true;
  if (/[0-9.]/.test(prev) && /[0-9.]/.test(next)) return true;
  if ((prev === "+" || prev === "-") && /[0-9.]/.test(next)) return true;
  // CSS comparison/column operators: keep the separator when removing the comment would
  // merge two tokens into |=, ~=, ^=, $=, or ||.
  if ((prev === "|" || prev === "~" || prev === "^" || prev === "$" || prev === "*") && next === "=") return true;
  if (prev === "|" && next === "|") return true;
  return false;
}

// Strip ordinary CSS comments outside strings and url(...) tokens; keep /*! comments and any
// comment whose deletion could merge adjacent tokens.
function stripCssComments(css) {
  let out = "";
  let i = 0;
  const appendNormal = (ch) => {
    if (ch === "\n" || ch === "\r") {
      let end = out.length;
      while (end > 0 && (out[end - 1] === " " || out[end - 1] === "\t")) end--;
      // Preserve trailing whitespace after an escape backslash so it cannot become a line continuation.
      if (end > 0 && out[end - 1] === "\\") end = out.length;
      out = `${out.slice(0, end)}${ch}`;
    } else {
      out += ch;
    }
  };
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < css.length) {
        const c = css[i];
        out += c;
        i++;
        if (c === "\\") {
          if (i < css.length) { out += css[i]; i++; }
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if ((ch === "u" || ch === "U") && css.slice(i, i + 4).toLowerCase() === "url(" && !isCssNameChar(out[out.length - 1])) {
      out += css.slice(i, i + 4);
      i += 4;
      let quote = null;
      while (i < css.length) {
        const c = css[i];
        out += c;
        i++;
        if (quote) {
          if (c === "\\") { if (i < css.length) { out += css[i]; i++; } }
          else if (c === quote) quote = null;
          continue;
        }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === "\\") { if (i < css.length) { out += css[i]; i++; } continue; }
        if (c === ")") break;
      }
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) {
        // Unclosed comments swallow the rest of the stylesheet; preserve verbatim.
        out += css.slice(i);
        break;
      }
      const comment = css.slice(i, end + 2);
      const prev = out[out.length - 1] ?? "";
      const next = css[end + 2] ?? "";
      if (comment.startsWith("/*!") || cssCommentDeletionMerges(prev, next)) out += comment;
      i = end + 2;
      continue;
    }
    appendNormal(ch);
    i++;
  }
  return out;
}

const HTML_RAW_TEXT_ELEMENTS = new Set([
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "plaintext", "template",
]);

function scanHtmlTagEnd(html, ltIndex) {
  let i = ltIndex + 1;
  let quote = null;
  while (i < html.length) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
    i++;
  }
  return html.length;
}

// Strip ordinary HTML comments outside tags/raw-text elements, preserving conditional
// comments; <style> contents go through the behavior-safe CSS comment stripper.
function cleanupHtml(html) {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      if (end === -1) {
        out += html.slice(i);
        break;
      }
      const body = html.slice(i + 4, end);
      const preserve = /^\s*\[if\b/i.test(body) || /<!\s*\[endif\b/i.test(body) || /^\s*\[endif\b/i.test(body);
      if (preserve) out += html.slice(i, end + 3);
      i = end + 3;
      continue;
    }
    if (html[i + 1] === "!") {
      if (/^<!\[CDATA\[/i.test(html.slice(i, i + 9))) {
        const end = html.indexOf("]]>", i + 9);
        if (end === -1) { out += html.slice(i); break; }
        out += html.slice(i, end + 3);
        i = end + 3;
        continue;
      }
      const end = html.indexOf(">", i + 2);
      if (end === -1) { out += html.slice(i); break; }
      out += html.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (html[i + 1] === "?" || html[i + 1] === "/") {
      const end = scanHtmlTagEnd(html, i);
      out += html.slice(i, end);
      i = end;
      continue;
    }
    const nameMatch = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(i, i + 40));
    if (!nameMatch) {
      out += "<";
      i++;
      continue;
    }
    const tagName = nameMatch[1].toLowerCase();
    const tagEnd = scanHtmlTagEnd(html, i);
    const openTag = html.slice(i, tagEnd);
    if (HTML_RAW_TEXT_ELEMENTS.has(tagName)) {
      const closeRe = new RegExp(`</${tagName}(?=[\\s/>])`, "ig");
      closeRe.lastIndex = tagEnd;
      const close = closeRe.exec(html);
      if (!close) {
        out += html.slice(i);
        break;
      }
      let content = html.slice(tagEnd, close.index);
      if (tagName === "style") content = stripCssComments(content);
      out += openTag + content;
      i = close.index;
      continue;
    }
    out += openTag;
    i = tagEnd;
  }
  return out;
}

function cleanupStagedTextAssets(stageDir) {
  for (const dir of [...BASE_MANAGED_DIRS, ...OPTIONAL_MANAGED_DIRS]) {
    const rootDir = join(stageDir, dir);
    if (!existsSync(rootDir)) continue;
    for (const rel of walk(rootDir)) {
      const ext = extname(rel).toLowerCase();
      if (!SCRIPT_ASSET_EXTENSIONS.has(ext) && ext !== ".css" && ext !== ".html" && ext !== ".htm") continue;
      const file = join(rootDir, rel);
      const text = readFileSync(file, "utf8");
      let cleaned = text;
      if (SCRIPT_ASSET_EXTENSIONS.has(ext)) cleaned = stripTrailingSourceMappingUrl(text);
      else if (ext === ".css") cleaned = stripCssComments(text);
      else cleaned = cleanupHtml(text);
      if (cleaned !== text) writeFileSync(file, cleaned);
    }
  }
}

function pruneRosebuttonPwaAssets(destDir) {
  const indexPath = join(destDir, "index.html");
  const html = readFileSync(indexPath, "utf8");
  const stripped = stripInertHeadLinks(html, ["icon", "apple-touch-icon", "manifest"]);
  if (stripped !== html) writeFileSync(indexPath, stripped);
  for (const rel of ROSE_PWA_PRUNED) rmSync(join(destDir, rel), { force: true });
  pruneEmptyDirs(destDir);
  for (const rel of walk(destDir)) {
    if (!/\.(?:html|js|mjs|css|json|svg|webmanifest)$/.test(rel)) continue;
    const text = readFileSync(join(destDir, rel), "utf8");
    for (const pruned of ROSE_PWA_PRUNED) {
      if (text.includes(pruned)) fail(`rosebutton build still references pruned PWA asset ${pruned} in ${rel}`);
    }
  }
}

function sharedRosebuttonFonts(rosebuttonDir) {
  const assetsDir = join(rosebuttonDir, "assets");
  const found = new Map();
  for (const name of readdirSync(assetsDir)) {
    const match = /^JetBrainsMonoNLNerdFontMono-(Regular|SemiBold|Bold)-[A-Za-z0-9_-]+\.woff2$/.exec(name);
    if (!match) continue;
    if (found.has(match[1])) {
      fail(`rosebutton build has multiple hashed ${match[1]} text fonts: ${found.get(match[1])}, ${name}`);
    }
    found.set(match[1], name);
  }
  return found;
}

// The three text weights and OFL.txt are byte-identical between rosebutton and
// rosebuttonxxt. Resolve rosebutton's hashed build names once and verify identity against
// the rosebuttonxxt sources so every page can share the single rosebutton copy.
function resolveSharedFonts(rosebuttonStageDir) {
  const xxtFontsDir = join(XXT_DIR, "src", "assets", "fonts");
  const roseFonts = sharedRosebuttonFonts(rosebuttonStageDir);
  const targets = new Map();
  for (const weight of SHARED_FONT_WEIGHTS) {
    const xxtFont = join(xxtFontsDir, `JetBrainsMonoNLNerdFontMono-${weight}.woff2`);
    if (!existsSync(xxtFont)) fail(`rosebuttonxxt missing src/assets/fonts/JetBrainsMonoNLNerdFontMono-${weight}.woff2 at ${XXT_DIR}`);
    const hashed = roseFonts.get(weight);
    if (!hashed) fail(`rosebutton build has no hashed ${weight} text font to share with rosebuttonxxt under ${join(rosebuttonStageDir, "assets")}`);
    const xxtHash = sha256(readFileSync(xxtFont));
    const roseHash = sha256(readFileSync(join(rosebuttonStageDir, "assets", hashed)));
    if (xxtHash !== roseHash) {
      fail(`rosebuttonxxt ${weight} font (${xxtHash.slice(0, 12)}) differs from rosebutton build font ${hashed} (${roseHash.slice(0, 12)}); refusing to alias non-identical fonts`);
    }
    targets.set(weight, hashed);
  }
  const xxtOfl = join(xxtFontsDir, "OFL.txt");
  const roseOfl = join(rosebuttonStageDir, "licenses", "JetBrainsMono-OFL.txt");
  if (!existsSync(xxtOfl)) fail(`rosebuttonxxt missing src/assets/fonts/OFL.txt at ${XXT_DIR}`);
  if (!existsSync(roseOfl)) fail(`rosebutton build missing licenses/JetBrainsMono-OFL.txt under ${rosebuttonStageDir}`);
  if (sha256(readFileSync(xxtOfl)) !== sha256(readFileSync(roseOfl))) {
    fail("rosebuttonxxt src/assets/fonts/OFL.txt differs from rosebutton build licenses/JetBrainsMono-OFL.txt; refusing to share");
  }
  return targets;
}

function rewriteSharedFontRefs(text, fromPrefix, toPrefix, fontTargets, label) {
  let out = text;
  for (const weight of SHARED_FONT_WEIGHTS) {
    const from = `${fromPrefix}JetBrainsMonoNLNerdFontMono-${weight}.woff2`;
    if (!out.includes(from)) fail(`${label} no longer references ${from}; update the sync-assets font-sharing rewrite`);
    out = out.split(from).join(`${toPrefix}${fontTargets.get(weight)}`);
  }
  return out;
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
  pruneRosebuttonPwaAssets(destDir);

  const commit = gitField(ROSEBUTTON_DIR, ["rev-parse", "HEAD"]) || "unknown";
  const short = commit === "unknown" ? commit : commit.slice(0, 7);
  const date = gitField(ROSEBUTTON_DIR, ["show", "-s", "--format=%cI", "HEAD"]) || "unknown";
  const subject = gitField(ROSEBUTTON_DIR, ["show", "-s", "--format=%s", "HEAD"]) || "";
  const utcDate = date === "unknown" ? "unknown" : new Date(date).toISOString().slice(0, 10);
  const porcelain = gitField(ROSEBUTTON_DIR, ["status", "--porcelain"]);
  const treeState = porcelain === null ? "unknown" : porcelain === "" ? "clean" : "dirty (uncommitted changes present when synced)";
  return { commit, short, subject, date, utcDate, treeState };
}

function collectBundleUnicodes(stageDir) {
  const codepoints = new Set();
  for (const rel of walk(stageDir)) {
    if (basename(rel) === "PROVENANCE.md") continue;
    if (!TEXT_ASSET_EXTENSIONS.has(extname(rel).toLowerCase())) continue;
    let text;
    try {
      text = readFileSync(join(stageDir, rel), "utf8");
    } catch {
      continue;
    }
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) codepoints.add(cp);
    }
  }
  return [...codepoints].sort((a, b) => a - b);
}

function subsetSharedFonts(rosebuttonStageDir, fontTargets, stageDir) {
  const bundle = collectBundleUnicodes(stageDir);
  const fonts = SHARED_FONT_WEIGHTS.map((weight) => ({
    weight,
    path: join(rosebuttonStageDir, "assets", fontTargets.get(weight)),
  }));
  for (const font of fonts) {
    if (!existsSync(font.path)) fail(`shared font for subsetting not found: ${font.path}`);
  }
  const specPath = join(RUN_DIR, "font-subset-spec.json");
  writeFileSync(specPath, JSON.stringify({
    ranges: FONT_SUBSET_RANGES,
    bundle,
    sample: FONT_SUBSET_SAMPLE,
    fonts,
  }));
  const result = spawnSync("python3", ["-c", FONT_SUBSET_PYTHON, specPath], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: process.env,
  });
  if (result.error) {
    fail(`font subsetting requires python3 with fontTools (python3 failed to start: ${result.error.message})`);
  }
  if (result.status !== 0) {
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    fail(`font subsetting failed (exit ${result.status}; requires python3 with fontTools and brotli)${output ? `\n${output}` : ""}`);
  }
  let report;
  try {
    report = JSON.parse(result.stdout.trim());
  } catch (error) {
    fail(`font subsetting produced invalid JSON report: ${error.message}\n${result.stdout || ""}`);
  }
  if (!report || !Array.isArray(report.fonts) || report.fonts.length !== SHARED_FONT_WEIGHTS.length) {
    fail("font subsetting report is missing weights");
  }
  const byWeight = new Map(report.fonts.map((entry) => [entry.weight, entry]));
  for (const weight of SHARED_FONT_WEIGHTS) {
    const entry = byWeight.get(weight);
    if (!entry) fail(`font subsetting report missing ${weight}`);
    const file = join(rosebuttonStageDir, "assets", fontTargets.get(weight));
    if (statSync(file).size !== entry.bytes_after) fail(`font subset output size mismatch for ${weight}`);
  }
  return { version: report.version, bundleCodepoints: bundle.length, fonts: report.fonts };
}

function writeRosebuttonProvenance(destDir, info, subset) {
  const files = walk(destDir);
  const totalBytes = files.reduce((sum, rel) => sum + statSync(join(destDir, rel)).size, 0);
  const subsetSummary = SHARED_FONT_WEIGHTS.map((weight) => {
    const entry = subset.fonts.find((font) => font.weight === weight);
    return `${weight} ${entry.bytes_before} -> ${entry.bytes_after} B (${entry.glyphs} glyphs, ${entry.codepoints} codepoints)`;
  }).join(", ");
  const lines = [
    "# rosebutton build provenance",
    "",
    "This directory is a synced copy of a fresh production build of `rosebutton`; do not hand-edit.",
    "",
    "- Source repository: `rosebutton` (sibling checkout; commit recorded below)",
    `- Source commit: \`${info.commit}\` (${info.short}${info.subject ? ` ${info.subject}` : ""})`,
    `- Source commit date: ${info.date}`,
    `- Source tree at sync: ${info.treeState}`,
    `- Build date (UTC): ${info.utcDate} (derived deterministically from the source commit date; each sync builds fresh in local scratch)`,
    "- Build command: `tsc -p tsconfig.json --noEmit && vite build`",
    `- Toolchain: Node ${process.version}, vite ${packageVersion(ROSEBUTTON_DIR, "vite")}, typescript ${packageVersion(ROSEBUTTON_DIR, "typescript")}, python3 fontTools ${subset.version}`,
    "- Build method: fresh copy of the source tree built in temporary scratch under `$RBAPK_TMP/web-assets` without writing to the sibling checkout; the sibling `dist/` is not used because it predates the current source.",
    "- Excluded: `*.map` source maps; trailing `sourceMappingURL` comments are stripped from synced JS/CSS.",
    "- Cleanup: CSS comments (except `/*!`) are stripped outside strings and `url(...)` and trailing spaces before CSS line breaks are trimmed outside strings/`url(...)`; ordinary HTML comments are stripped (conditional comments and raw-text elements preserved).",
    "- Pruned for the Android WebView shell: PWA shell assets (`favicon.svg`, `icons/*.png`, `manifest.webmanifest`) and their `<link>` tags in `index.html`; launcher icons are native `res/mipmap` resources and WebView does not consume PWA manifests.",
    `- Font subsetting: the three shared text weights are deterministically subset at sync time to printable ASCII, Latin-1, General Punctuation, Arrows, Mathematical Operators, Box Drawing and Geometric Shapes plus the ${subset.bundleCodepoints} characters used in the synced bundle (hinting and OFL name records retained; WOFF2). Per weight: ${subsetSummary}.`,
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

function copyXxtSnapshot(destDir, fontTargets) {
  if (!existsSync(join(XXT_DIR, "src"))) fail(`rosebuttonxxt source not found at ${XXT_DIR}`);
  // Copy only the modules reachable from the Android page (color/font core, renderer DOM
  // helpers, panel.css, favicon and sample.png). Extension-only files (manifest,
  // panel/background/content scripts, browser-api, lib/pixel.js which only background.js
  // imports, icons other than 32px) are deliberately excluded so the APK carries no dead
  // extension assets. src/color/schema.js is JSDoc/type-only (referenced only from JSDoc
  // comments in convert.js/parse.js; no runtime import) and minifies to 0 bytes. Text fonts
  // and OFL.txt are byte-identical to rosebutton's hashed bundle copies, so they are shared
  // from there instead of duplicated in the APK (and subset once at sync time).
  const requiredXxt = [
    "icons/icon32.png", "src/color", "src/font", "src/ui/render.js",
    "src/ui/dom.js", "src/assets", "src/panel.css", "tools/e2e/fixtures/quad.png",
  ];
  for (const rel of requiredXxt) {
    if (!existsSync(join(XXT_DIR, rel))) fail(`rosebuttonxxt missing ${rel} at ${XXT_DIR}`);
  }
  mkdirSync(destDir, { recursive: true });

  copyFile(join(XXT_DIR, "icons", "icon32.png"), join(destDir, "icons", "icon32.png"));
  for (const dir of ["color", "font"]) {
    copyDirFiltered(join(XXT_DIR, "src", dir), join(destDir, "src", dir), (from, entry) =>
      !(dir === "color" && entry.isFile() && basename(from) === "schema.js"));
  }
  const sharedFontFiles = new Set([
    ...SHARED_FONT_WEIGHTS.map((weight) => `JetBrainsMonoNLNerdFontMono-${weight}.woff2`),
    "OFL.txt",
  ]);
  copyDirFiltered(join(XXT_DIR, "src", "assets"), join(destDir, "src", "assets"), (from, entry) =>
    !(entry.isFile() && sharedFontFiles.has(basename(from))));
  pruneEmptyDirs(join(destDir, "src", "assets"));
  for (const file of ["ui/render.js", "ui/dom.js", "panel.css"]) {
    copyFile(join(XXT_DIR, "src", file), join(destDir, "src", file));
  }

  const panelCssPath = join(destDir, "src", "panel.css");
  let panelCss = rewriteSharedFontRefs(
    readFileSync(panelCssPath, "utf8"), "./assets/fonts/", "../../rosebutton/assets/", fontTargets, "rosebuttonxxt src/panel.css",
  );
  if (!panelCss.includes("./assets/fonts/OFL.txt")) fail("rosebuttonxxt panel.css no longer references ./assets/fonts/OFL.txt; update the sync-assets font-sharing rewrite");
  panelCss = panelCss.replace("./assets/fonts/OFL.txt", "../../rosebutton/licenses/JetBrainsMono-OFL.txt");
  const packageNote = "URLs point at this package.";
  if (!panelCss.includes(packageNote)) fail("rosebuttonxxt panel.css header note changed; update the sync-assets font-sharing rewrite");
  panelCss = panelCss.replace(packageNote, "URLs are rewritten at sync time to rosebutton's shared hashed copies.");
  writeFileSync(panelCssPath, panelCss);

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
  const sharedSummary = SHARED_FONT_WEIGHTS
    .map((weight) => `${weight} -> \`rosebutton/assets/${fontTargets.get(weight)}\``)
    .join(", ");

  const lines = [
    "# rosebuttonxxt asset provenance",
    "",
    "This directory is a synced snapshot of the `rosebuttonxxt` package plus the Android WebView page; do not hand-edit.",
    "",
    `- Source commit: \`${commit}\` (${short})`,
    `- Source commit date: ${date}`,
    "- Source snapshot whitelist: `icons/icon32.png`, `src/color/` (type-only JSDoc `schema.js` excluded), `src/font/`, `src/ui/render.js`, `src/ui/dom.js`, `src/assets/`, `src/panel.css` (extension-only files, tests and tools excluded).",
    `- Shared fonts (not duplicated here): ${sharedSummary}; \`OFL.txt\` -> \`rosebutton/licenses/JetBrainsMono-OFL.txt\`. Each was sha256-verified identical to its rosebuttonxxt source at sync time, deterministically subset once (hashes in \`rosebutton/PROVENANCE.md\`), and \`src/panel.css\` URLs were rewritten to those hashed paths.`,
    "- Android page: `web/xxt-android.html` -> `index.html`, `web/xxt-android.js` -> `xxt-android.js`, `web/xxt-png.mjs` -> `xxt-png.mjs` (repository-owned; uses the real ES modules under `./src/` with no `chrome.*` APIs).",
    `- Sample image: \`tools/e2e/fixtures/quad.png\` -> \`sample.png\` (${sample.length} bytes, sha256 \`${sha256(sample)}\`).`,
  ];
  writeFileSync(join(destDir, "PROVENANCE.md"), `${lines.join("\n")}\n`);
}

function copyBridgePage(destDir, fontTargets) {
  const srcDir = join(REPO_ROOT, "web", "bridge");
  for (const required of ["index.html", "bridge.js"]) {
    if (!existsSync(join(srcDir, required))) throw new Error(`missing web/bridge/${required}`);
  }
  copyDirFiltered(srcDir, destDir, () => true);
  const indexPath = join(destDir, "index.html");
  const html = stripInertHeadLinks(readFileSync(indexPath, "utf8"), ["icon"]);
  if (html.includes("../rosebutton/favicon.svg")) fail("bridge/index.html: favicon <link> tag was not stripped; update stripInertHeadLinks");
  const refsRewritten = rewriteSharedFontRefs(
    html, "../rosebuttonxxt/src/assets/fonts/", "../rosebutton/assets/", fontTargets, "bridge/index.html",
  );
  writeFileSync(indexPath, refsRewritten);
}

function copyOwnedPage(srcRel, destDir, requiredFiles) {
  const srcDir = join(REPO_ROOT, srcRel);
  for (const required of requiredFiles) {
    if (!existsSync(join(srcDir, required))) throw new Error(`missing ${srcRel}/${required}`);
  }
  copyDirFiltered(srcDir, destDir, (from) => !from.endsWith(".map") && !basename(from).startsWith(".DS_Store"));
}

function copyStudioPage(destDir, fontTargets) {
  copyOwnedPage("web/studio", destDir, ["index.html", "studio.js", "shared.js", "studio.css", "models.json", "inspector.js"]);
  const cssPath = join(destDir, "studio.css");
  writeFileSync(cssPath, rewriteSharedFontRefs(
    readFileSync(cssPath, "utf8"), "../rosebuttonxxt/src/assets/fonts/", "../rosebutton/assets/", fontTargets, "studio/studio.css",
  ));
  // CSP connect-src 'none' blocks both fetch() and JSON module imports (measured in Chromium),
  // so the page cannot import models.json directly; expose the same catalog as a static ES
  // module generated deterministically from models.json (the native loader's copy).
  const models = JSON.parse(readFileSync(join(destDir, "models.json"), "utf8"));
  const moduleText = [
    "// Generated from models.json by tools/sync-assets.mjs; do not hand-edit.",
    `export default ${JSON.stringify(models)};`,
    "",
  ].join("\n");
  writeFileSync(join(destDir, "models-data.js"), moduleText);
}

function copyDirectionPage(destDir, fontTargets) {
  copyOwnedPage("web/direction", destDir, ["index.html", "direction.js", "direction.css", "platforms.json"]);
  const cssPath = join(destDir, "direction.css");
  writeFileSync(cssPath, rewriteSharedFontRefs(
    readFileSync(cssPath, "utf8"), "../rosebuttonxxt/src/assets/fonts/", "../rosebutton/assets/", fontTargets, "direction/direction.css",
  ));
  // CSP connect-src 'none' blocks fetch() and JSON module imports, so expose the S1-generated
  // platforms.json as a static ES module generated deterministically from the copied JSON.
  const platforms = JSON.parse(readFileSync(join(destDir, "platforms.json"), "utf8"));
  const moduleText = [
    "// Generated from platforms.json by tools/sync-assets.mjs; do not hand-edit.",
    `export default ${JSON.stringify(platforms)};`,
    "",
  ].join("\n");
  writeFileSync(join(destDir, "platforms-data.js"), moduleText);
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

function loadRolldown() {
  if (!rolldownLoader) {
    const packageJson = join(ROSEBUTTON_DIR, "node_modules", "rolldown", "package.json");
    const entryPath = join(ROSEBUTTON_DIR, "node_modules", "rolldown", "dist", "index.mjs");
    if (!existsSync(packageJson) || !existsSync(entryPath)) {
      fail(`rolldown not found under ${join(ROSEBUTTON_DIR, "node_modules")} (needed to minify synced JS assets; install rosebutton's node_modules)`);
    }
    const version = JSON.parse(readFileSync(packageJson, "utf8")).version;
    rolldownLoader = import(pathToFileURL(entryPath).href).then((mod) => ({ rolldown: mod.rolldown, version }));
  }
  return rolldownLoader;
}

async function minifyStageScripts(stageDir, dirs) {
  const { rolldown, version } = await loadRolldown();
  let beforeBytes = 0;
  let afterBytes = 0;
  let minifiedFiles = 0;
  for (const dir of dirs) {
    const rootDir = join(stageDir, dir);
    if (!existsSync(rootDir)) continue;
    for (const rel of walk(rootDir)) {
      if (!SCRIPT_ASSET_EXTENSIONS.has(extname(rel).toLowerCase())) continue;
      if (MINIFY_EXEMPT.has(`${dir}/${rel}`)) continue;
      const file = join(rootDir, rel);
      const original = readFileSync(file, "utf8");
      const bundle = await rolldown({
        input: file,
        preserveEntrySignatures: "strict",
        treeshake: false,
        external: (id) => id.startsWith(".") || id.startsWith("/") || id.startsWith("node:"),
      });
      let generated;
      try {
        generated = await bundle.generate({ format: "esm", minify: true, sourcemap: false });
      } finally {
        await bundle.close();
      }
      const code = generated.output[0]?.code ?? "";
      if (code.length === 0) fail(`JS minification produced empty output for ${dir}/${rel}`);
      beforeBytes += original.length;
      afterBytes += code.length;
      if (code.length < original.length) {
        writeFileSync(file, code);
        minifiedFiles += 1;
      }
    }
  }
  return { version, beforeBytes, afterBytes, minifiedFiles };
}

async function buildStage() {
  rmSync(STAGE_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_DIR, { recursive: true });
  const rosebuttonDir = join(STAGE_DIR, "rosebutton");
  const buildInfo = copyFreshRosebuttonDist(rosebuttonDir);
  const fontTargets = resolveSharedFonts(rosebuttonDir);
  copyXxtSnapshot(join(STAGE_DIR, "rosebuttonxxt"), fontTargets);
  copyBridgePage(join(STAGE_DIR, "bridge"), fontTargets);
  copyStudioPage(join(STAGE_DIR, "studio"), fontTargets);
  copyDirectionPage(join(STAGE_DIR, "direction"), fontTargets);
  copyOptionalSelfImprove(join(STAGE_DIR, "self-improve"));
  copyProfileAsset(join(STAGE_DIR, "profiles"));
  cleanupStagedTextAssets(STAGE_DIR);
  const subset = subsetSharedFonts(rosebuttonDir, fontTargets, STAGE_DIR);
  const minify = await minifyStageScripts(STAGE_DIR, MINIFIED_MANAGED_DIRS);
  writeRosebuttonProvenance(rosebuttonDir, buildInfo, subset);
  return { minify };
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

async function main() {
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
    const stageStats = await buildStage();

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
    if (stageStats && stageStats.minify) {
      const min = stageStats.minify;
      console.log(`sync-assets: minified ${min.minifiedFiles} JS files, ${min.beforeBytes} -> ${min.afterBytes} bytes (rolldown ${min.version})`);
    }
  } catch (error) {
    console.error(`sync-assets: ${error && error.message ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    rmSync(RUN_DIR, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(`sync-assets: ${error && error.message ? error.message : String(error)}`);
  process.exitCode = (error && error.exitCode) || 1;
}
