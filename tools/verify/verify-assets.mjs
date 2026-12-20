#!/usr/bin/env node
// Zero-dependency verifier for the rosebuttonapk Android WebView assets.
// Node 24 ESM. Writes only the evidence JSON path.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '../..');
const DEFAULT_EVIDENCE = '/fast/scratch/rbx-r4/evidence/assets-verify.json';
const SCHEMA = 'rosebutton.verify.assets.v1';

const REQUIRED_PAGES = [
  'rosebutton/index.html',
  'rosebuttonxxt/index.html',
  'bridge/index.html',
  'studio/index.html',
  'direction/index.html',
];

const ALLOWED_HOSTS = new Set([
  'appassets.androidplatform.net',
  '127.0.0.1',
  'localhost',
  '10.0.2.2',
  'www.w3.org',
  '[::1]',
]);

const SCAN_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg']);
const JS_EXTENSIONS = new Set(['.js', '.mjs']);

// Independent of the server's MIME_TYPES table so a wrong mapping cannot pass tautologically.
const EXPECTED_MEDIA_TYPES = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

class CliError extends Error {}

function usage() {
  return `Usage: verify-assets.mjs [options]

Verifies app/src/main/assets for the rosebuttonapk APK WebView:
  - required pages rosebutton/index.html, rosebuttonxxt/index.html, bridge/index.html, studio/index.html, direction/index.html
  - local script/import/stylesheet/inline-style references exist; xxt page uses a real local JS module
  - no byte-identical duplicate asset files (shared fonts/licenses live once)
  - no external https?:// hosts (allowed: appassets.androidplatform.net, 127.0.0.1,
    localhost, 10.0.2.2, www.w3.org)
  - JS syntax (CommonJS/script first, ES module fallback)
  - bridge dashboard, studio page and direction page reference RosebuttonNative
  - direction page carries the exact contract CSP, required HTML controls and native wiring/module imports
  - studio imports the optional self-improve engine when assets/self-improve/engine.mjs is present
  - in-process static server serves pages and referenced assets with correct MIME

Options:
  --root <dir>         repository root (default: resolved from script location)
  --assets-dir <dir>   assets directory (default: <root>/app/src/main/assets;
                       relative paths resolve against --root)
  --evidence <path>    evidence JSON path (default: ${DEFAULT_EVIDENCE})
  --help, -h           show this help and exit

Exit codes: 0 = no FAIL (SKIP allowed), 1 = verification FAIL/error, 2 = CLI usage error.
`;
}

function parseArgs(argv) {
  const opts = { root: null, assetsDir: null, evidence: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--root' || arg === '--assets-dir' || arg === '--evidence') {
      const val = argv[i + 1];
      if (val === undefined || val === '' || val.startsWith('--')) {
        throw new CliError(`missing value for ${arg}`);
      }
      i += 1;
      if (arg === '--root') opts.root = val;
      else if (arg === '--assets-dir') opts.assetsDir = val;
      else opts.evidence = val;
      continue;
    }
    const eq = /^--(root|assets-dir|evidence)=(.*)$/.exec(arg);
    if (eq) {
      const val = eq[2];
      if (val === '') throw new CliError(`empty value for --${eq[1]}`);
      if (eq[1] === 'root') opts.root = val;
      else if (eq[1] === 'assets-dir') opts.assetsDir = val;
      else opts.evidence = val;
      continue;
    }
    throw new CliError(`unknown argument: ${arg}`);
  }
  return opts;
}

function clip(text, max = 300) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 3)}...`;
}

function relAbs(assetsDir, relPosix) {
  return path.join(assetsDir, ...relPosix.split('/'));
}

function isFile(abs) {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function walkFiles(dir, base = dir, out = []) {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, base, out);
    else if (ent.isFile()) {
      out.push({
        abs: full,
        rel: path.relative(base, full).split(path.sep).join('/'),
      });
    }
  }
  return out;
}

function decodeEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (m, ent) => {
    const low = ent.toLowerCase();
    if (low === 'amp') return '&';
    if (low === 'quot') return '"';
    if (low === 'apos') return "'";
    if (low === 'lt') return '<';
    if (low === 'gt') return '>';
    if (low.startsWith('#x')) {
      const cp = Number.parseInt(low.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (low.startsWith('#')) {
      const cp = Number.parseInt(low.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

function getAttr(attrs, name) {
  const re = new RegExp(
    '(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>`]+))',
    'i',
  );
  const m = re.exec(attrs);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

function extractHtmlRefs(html) {
  const scripts = [];
  const styles = [];
  const assets = [];
  const inlineScripts = [];
  const seenScripts = new Set();
  const seenStyles = new Set();
  const seenAssets = new Set();
  const addScript = (ref) => {
    const val = String(ref || '').trim();
    if (!val || seenScripts.has(val)) return;
    seenScripts.add(val);
    scripts.push(val);
  };
  const addStyle = (ref) => {
    const val = String(ref || '').trim();
    if (!val || seenStyles.has(val)) return;
    seenStyles.add(val);
    styles.push(val);
  };
  const addAsset = (ref) => {
    const val = String(ref || '').trim();
    if (!val || seenAssets.has(val)) return;
    seenAssets.add(val);
    assets.push(val);
  };

  let m;
  const scriptPairRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  while ((m = scriptPairRe.exec(html))) {
    const src = getAttr(m[1], 'src');
    if (src !== null && src.trim() !== '') addScript(src);
    else if (m[2].trim() !== '') inlineScripts.push(m[2]);
  }
  // Catch self-closing or unclosed <script src=...> opening tags too.
  const scriptOpenRe = /<script\b([^>]*)>/gi;
  while ((m = scriptOpenRe.exec(html))) {
    const src = getAttr(m[1], 'src');
    if (src !== null && src.trim() !== '') addScript(src);
  }

  const linkRe = /<link\b([^>]*)>/gi;
  while ((m = linkRe.exec(html))) {
    const attrs = m[1];
    const rel = (getAttr(attrs, 'rel') || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const href = getAttr(attrs, 'href');
    if (!href || href.trim() === '') continue;
    if (rel.includes('stylesheet')) addStyle(href);
    else if (rel.includes('modulepreload')) addScript(href);
    else if (rel.some((token) => ['preload', 'icon', 'apple-touch-icon', 'manifest'].includes(token))) addAsset(href);
  }

  const mediaRe = /<(?:img|source|video|audio)\b([^>]*)>/gi;
  while ((m = mediaRe.exec(html))) {
    const attrs = m[1];
    const src = getAttr(attrs, 'src');
    if (src) addAsset(src);
    const srcset = getAttr(attrs, 'srcset');
    if (srcset) {
      for (const part of srcset.split(',')) {
        const url = part.trim().split(/\s+/)[0];
        if (url) addAsset(url);
      }
    }
  }

  return { scripts, styles, assets, inlineScripts };
}

// Strip JS comments while preserving string/template contents (and basic regex literals),
// so commented-out imports do not create phantom references.
function stripJsComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let prevSignificant = '';
  let prevWord = '';
  let word = '';
  const regexKeywords = new Set([
    'return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'of', 'yield', 'await',
    'else', 'do',
  ]);
  const regexPrevChars = new Set([
    '', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%',
    '~', '^', '<', '>',
  ]);

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];

    if (c === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i += 1;
      out += ' ';
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      out += ' ';
      if (!closed) break;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      if (word) {
        prevWord = word;
        word = '';
      }
      out += c;
      i += 1;
      while (i < n) {
        const ch = source[i];
        out += ch;
        i += 1;
        if (ch === '\\') {
          if (i < n) {
            out += source[i];
            i += 1;
          }
          continue;
        }
        if (ch === quote) break;
      }
      prevSignificant = quote;
      prevWord = '';
      continue;
    }
    if (c === '/' && next !== '/' && next !== '*') {
      if (word) {
        prevWord = word;
        word = '';
      }
    }
    if (c === '/' && (regexPrevChars.has(prevSignificant) || regexKeywords.has(prevWord))) {
      out += c;
      i += 1;
      let inClass = false;
      while (i < n) {
        const ch = source[i];
        out += ch;
        i += 1;
        if (ch === '\\') {
          if (i < n) {
            out += source[i];
            i += 1;
          }
          continue;
        }
        if (ch === '\n' || ch === '\r') break;
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) break;
      }
      prevSignificant = '/';
      prevWord = '';
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      word += c;
      prevSignificant = c;
      out += c;
      i += 1;
      continue;
    }
    if (word) {
      prevWord = word;
      word = '';
    }
    if (!/\s/.test(c)) {
      prevSignificant = c;
      prevWord = '';
    }
    out += c;
    i += 1;
  }
  return out;
}

function extractImportSpecifiers(jsSource) {
  const code = stripJsComments(jsSource);
  const specs = [];
  const seen = new Set();
  const add = (spec) => {
    if (!spec || seen.has(spec)) return;
    seen.add(spec);
    specs.push(spec);
  };
  let m;
  const staticRe = /\b(?:import|export)\s*(?:[^'";]*?from\s*(?!=))?['"]([^'"]+)['"]/g;
  while ((m = staticRe.exec(code))) add(m[1]);
  const dynamicRe = /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g;
  while ((m = dynamicRe.exec(code))) {
    // Static template literals are resolvable paths; interpolation (${...}) is a computed
    // specifier and is not treated as a literal missing file.
    if (m[1].includes('${')) continue;
    add(m[1]);
  }
  return specs;
}

function decodeUrlPath(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const IGNORED_SCHEME_RE = /^(?:data|blob|javascript|mailto|tel|about):/i;

// Resolve an HTML src/href or JS import specifier against the assets root.
// Returns { local:false } for ignored/external refs, or { local:true, relPath } /
// { local:true, outside:true, relPath } for local refs.
function resolveLocalRef(ref, baseRelDir, { bareIsLocal = false } = {}) {
  let s = String(ref ?? '').trim();
  if (!s || s.startsWith('#')) return { local: false };
  if (IGNORED_SCHEME_RE.test(s)) return { local: false };

  if (s.startsWith('//')) s = `https:${s}`;

  let urlPath;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return { local: false };
    let u;
    try {
      u = new URL(s);
    } catch {
      return { local: false };
    }
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (host !== 'appassets.androidplatform.net') return { local: false, external: true, host };
    urlPath = decodeUrlPath(u.pathname);
  } else {
    if (!bareIsLocal && !s.startsWith('.') && !s.startsWith('/')) {
      // Bare JS specifier (not a relative URL); leave package resolution alone.
      return { local: false };
    }
    urlPath = decodeUrlPath(s.split(/[?#]/, 1)[0].replace(/\\/g, '/'));
    if (!urlPath) return { local: false };
  }

  let rel;
  if (urlPath.startsWith('/')) {
    rel = path.posix.normalize(urlPath.replace(/^\/+/, ''));
  } else {
    rel = path.posix.normalize(path.posix.join(baseRelDir || '', urlPath));
  }
  if (rel === '.' || rel === '') rel = '';
  if (rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
    return { local: true, outside: true, relPath: rel };
  }
  return { local: true, relPath: rel.replace(/^\.\//, '') };
}

function dirOfRel(relPosix) {
  const d = path.posix.dirname(relPosix);
  return d === '.' ? '' : d;
}

function buildPageGraph(pageRel, assetsDir) {
  const pageAbs = relAbs(assetsDir, pageRel);
  const graph = {
    pageRel,
    pageExists: isFile(pageAbs),
    pageContent: '',
    localScripts: new Map(),
    localStyles: new Map(),
    localAssets: new Map(),
    imports: [],
    modules: new Set(),
    missing: [],
    contents: new Map(),
  };
  if (!graph.pageExists) return graph;

  const html = fs.readFileSync(pageAbs, 'utf8');
  graph.pageContent = html;
  const { scripts, styles, assets, inlineScripts } = extractHtmlRefs(html);
  const pageDir = dirOfRel(pageRel);
  const queue = [];
  const queued = new Set();

  const addMissing = (from, ref, resolved) => {
    graph.missing.push({ from, ref, resolved });
  };

  function recordCssRefs(css, fromRel) {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
    const cssRefs = [];
    const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
    let cm;
    while ((cm = urlRe.exec(stripped))) cssRefs.push(cm[2].trim());
    const importRe = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/gi;
    while ((cm = importRe.exec(stripped))) cssRefs.push(cm[1].trim());
    const cssDir = dirOfRel(fromRel);
    for (const ref of cssRefs) {
      const res = resolveLocalRef(ref, cssDir, { bareIsLocal: false });
      if (!res.local) continue;
      if (res.outside) {
        addMissing(fromRel, ref, `${res.relPath || '..'} (outside assets)`);
        continue;
      }
      const target = res.relPath;
      if (!target) continue;
      const exists = isFile(relAbs(assetsDir, target));
      const prev = graph.localAssets.get(target);
      graph.localAssets.set(target, Boolean(prev) || exists);
      if (!exists) addMissing(fromRel, ref, target);
    }
  }

  const recordScriptFile = (rel, exists) => {
    const prev = graph.localScripts.get(rel);
    graph.localScripts.set(rel, Boolean(prev) || exists);
  };

  const queueJs = (rel) => {
    const ext = path.posix.extname(rel).toLowerCase();
    if (!JS_EXTENSIONS.has(ext) && ext !== '.cjs' && ext !== '') return;
    if (queued.has(rel)) return;
    queued.add(rel);
    queue.push(rel);
  };

  const handleLocalScript = (res, ref, fromRel) => {
    if (!res.local) return;
    if (res.outside) {
      addMissing(fromRel, ref, `${res.relPath || '..'} (outside assets)`);
      return;
    }
    const rel = res.relPath;
    if (!rel) return;
    const exists = isFile(relAbs(assetsDir, rel));
    recordScriptFile(rel, exists);
    if (!exists) {
      addMissing(fromRel, ref, rel);
      return;
    }
    if (JS_EXTENSIONS.has(path.posix.extname(rel).toLowerCase())) graph.modules.add(rel);
    queueJs(rel);
  };

  const handleImport = (spec, fromRel, fromDir) => {
    const res = resolveLocalRef(spec, fromDir, { bareIsLocal: false });
    if (res.local && !res.outside && res.relPath && isFile(relAbs(assetsDir, res.relPath))) {
      graph.imports.push({ from: fromRel, spec, resolved: res.relPath });
    }
    handleLocalScript(res, spec, fromRel);
  };

  for (const ref of scripts) {
    const res = resolveLocalRef(ref, pageDir, { bareIsLocal: true });
    handleLocalScript(res, ref, pageRel);
  }

  for (const ref of styles) {
    const res = resolveLocalRef(ref, pageDir, { bareIsLocal: true });
    if (!res.local) continue;
    if (res.outside) {
      addMissing(pageRel, ref, `${res.relPath || '..'} (outside assets)`);
      continue;
    }
    const rel = res.relPath;
    if (!rel) continue;
    const exists = isFile(relAbs(assetsDir, rel));
    const prev = graph.localStyles.get(rel);
    graph.localStyles.set(rel, Boolean(prev) || exists);
    if (!exists) addMissing(pageRel, ref, rel);
  }

  for (const ref of assets) {
    const res = resolveLocalRef(ref, pageDir, { bareIsLocal: true });
    if (!res.local) continue;
    if (res.outside) {
      addMissing(pageRel, ref, `${res.relPath || '..'} (outside assets)`);
      continue;
    }
    const rel = res.relPath;
    if (!rel) continue;
    const exists = isFile(relAbs(assetsDir, rel));
    const prev = graph.localAssets.get(rel);
    graph.localAssets.set(rel, Boolean(prev) || exists);
    if (!exists) addMissing(pageRel, ref, rel);
  }

  for (const rel of [...graph.localStyles.keys()]) {
    if (!graph.localStyles.get(rel)) continue;
    let css;
    try {
      css = fs.readFileSync(relAbs(assetsDir, rel), 'utf8');
    } catch {
      continue;
    }
    recordCssRefs(css, rel);
  }

  // Inline <style> blocks reference assets relative to the page (e.g. @font-face URLs).
  const styleBlockRe = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  let styleMatch;
  while ((styleMatch = styleBlockRe.exec(html))) recordCssRefs(styleMatch[1], pageRel);

  for (const body of inlineScripts) {
    for (const spec of extractImportSpecifiers(body)) handleImport(spec, pageRel, pageDir);
  }

  while (queue.length > 0) {
    const rel = queue.shift();
    let content;
    try {
      content = fs.readFileSync(relAbs(assetsDir, rel), 'utf8');
    } catch {
      continue;
    }
    graph.contents.set(rel, content);
    const fromDir = dirOfRel(rel);
    for (const spec of extractImportSpecifiers(content)) handleImport(spec, rel, fromDir);
  }

  return graph;
}

function dedupeMissing(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.from}\0${item.ref}\0${item.resolved}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function extractHost(url) {
  let rest = String(url).replace(/^(?:https?:)?\/\//i, '');
  const cut = rest.search(/[/?#]/);
  if (cut !== -1) rest = rest.slice(0, cut);
  const at = rest.lastIndexOf('@');
  if (at !== -1) rest = rest.slice(at + 1);
  if (rest.startsWith('[')) {
    const end = rest.indexOf(']');
    if (end !== -1) return rest.slice(0, end + 1).toLowerCase();
  }
  const colon = rest.lastIndexOf(':');
  if (colon !== -1) rest = rest.slice(0, colon);
  return rest.replace(/\.$/, '').toLowerCase();
}

function stripCommentsForScan(ext, text) {
  const blank = (match) => match.replace(/[^\n]/g, ' ');
  if (ext === '.js' || ext === '.mjs') return stripJsComments(text);
  if (ext === '.css' || ext === '.svg') {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, blank)
      .replace(/<!--[\s\S]*?-->/g, blank);
  }
  if (ext === '.html' || ext === '.htm') {
    return text
      .replace(/<!--[\s\S]*?-->/g, blank)
      .replace(/<link\b[^>]*\brel\s*=\s*["']?canonical["']?[^>]*>/gi, blank);
  }
  return text;
}

function findExternalUrls(files) {
  const violations = [];
  const absoluteRe = /https?:\/\/[^\s"'`<>()\\]+/gi;
  const protocolRelativeRe =
    /(?<![:/])\/\/(?:(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}|localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:.]+\])(?::\d+)?(?:[/?#][^\s"'`<>()\\]*)?/gi;
  for (const file of files) {
    const ext = path.posix.extname(file.rel).toLowerCase();
    if (!SCAN_EXTENSIONS.has(ext)) continue;
    let text;
    try {
      text = fs.readFileSync(file.abs, 'utf8');
    } catch (err) {
      violations.push(`${file.rel}: unreadable (${clip(err.message, 120)})`);
      continue;
    }
    const scanned = stripCommentsForScan(ext, text);
    const lines = scanned.split(/\r?\n/);
    for (let lineNo = 0; lineNo < lines.length; lineNo += 1) {
      // Decode HTML entities so numeric/entity-obfuscated URLs (e.g. meta refresh) are scanned,
      // then ignore data: URIs before scanning for http(s) URLs.
      const decodedLine = ext === '.html' || ext === '.htm' ? decodeEntities(lines[lineNo]) : lines[lineNo];
      const masked = decodedLine.replace(/data:[^\s"'`<>)]+/gi, (m) => ' '.repeat(m.length));
      const seen = new Set();
      for (const re of [absoluteRe, protocolRelativeRe]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(masked))) {
          const raw = m[0];
          const normalized = raw.startsWith('//') ? `https:${raw}` : raw;
          const host = extractHost(normalized);
          if (ALLOWED_HOSTS.has(host)) continue;
          const key = `${m.index}:${raw}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const shown = raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
          violations.push(`${file.rel}:${lineNo + 1}: ${shown} (host ${host || '<empty>'})`);
        }
      }
    }
  }
  return violations;
}

function checkJsSyntax(files) {
  const jsFiles = files.filter((f) => JS_EXTENSIONS.has(path.posix.extname(f.rel).toLowerCase()));
  const failures = [];
  for (const file of jsFiles) {
    const direct = spawnSync(process.execPath, ['--check', file.abs], { encoding: 'utf8' });
    if (!direct.error && direct.status === 0) continue;

    let source;
    try {
      source = fs.readFileSync(file.abs, 'utf8');
    } catch (err) {
      failures.push(`${file.rel}: unreadable (${clip(err.message, 120)})`);
      continue;
    }
    const asModule = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: source,
      encoding: 'utf8',
    });
    if (!asModule.error && asModule.status === 0) continue;

    const raw =
      asModule.stderr ||
      asModule.error?.message ||
      direct.stderr ||
      direct.error?.message ||
      'syntax check failed';
    failures.push(`${file.rel}: ${clip(raw, 300)}`);
  }
  return { count: jsFiles.length, failures };
}

function mediaTypeOf(contentTypeHeader) {
  if (!contentTypeHeader) return '';
  return String(contentTypeHeader).split(';')[0].trim().toLowerCase();
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function createAssetsServer(assetsDir) {
  const rootAbs = path.resolve(assetsDir);
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;

  return http.createServer(async (req, res) => {
    const sendText = (status, text, extraHeaders = {}) => {
      if (res.headersSent) return;
      const body = Buffer.from(text, 'utf8');
      res.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': body.length,
        ...extraHeaders,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
        return;
      }
      const rawUrl = req.url || '/';
      let parsed;
      try {
        parsed = new URL(rawUrl, 'http://127.0.0.1');
      } catch {
        sendText(400, 'Bad Request');
        return;
      }
      let decoded;
      try {
        decoded = decodeURIComponent(parsed.pathname);
      } catch {
        sendText(400, 'Bad Request');
        return;
      }
      if (decoded.includes('\0')) {
        sendText(400, 'Bad Request');
        return;
      }
      const normalizedUrlPath = decoded.replace(/\\/g, '/');
      if (normalizedUrlPath.split('/').includes('..')) {
        sendText(403, 'Forbidden');
        return;
      }
      const rel = normalizedUrlPath.replace(/^\/+/, '');
      const candidate = path.resolve(rootAbs, rel);
      if (candidate !== rootAbs && !candidate.startsWith(rootPrefix)) {
        sendText(403, 'Forbidden');
        return;
      }

      let filePath = candidate;
      let st;
      try {
        st = await fsp.stat(filePath);
      } catch {
        sendText(404, 'Not Found');
        return;
      }
      if (st.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        try {
          st = await fsp.stat(filePath);
        } catch {
          sendText(404, 'Not Found');
          return;
        }
      }
      if (!st.isFile()) {
        sendText(404, 'Not Found');
        return;
      }
      const realFile = await fsp.realpath(filePath).catch(() => filePath);
      const realRoot = await fsp.realpath(rootAbs).catch(() => rootAbs);
      const realPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
      if (realFile !== realRoot && !realFile.startsWith(realPrefix)) {
        sendText(403, 'Forbidden');
        return;
      }

      const data = await fsp.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': contentTypeFor(filePath),
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      sendText(500, 'Internal Server Error');
    }
  });
}

async function startAssetsServer(assetsDir) {
  const server = createAssetsServer(assetsDir);
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

async function closeServer(server) {
  if (!server) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      server.close(finish);
    } catch {
      finish();
    }
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    const timer = setTimeout(finish, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: rawPath,
        method: 'GET',
        headers: { Connection: 'close' },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
      },
    );
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('request timeout')));
    req.end();
  });
}

function encodeRoute(relPosix) {
  return `/${relPosix
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

async function checkStaticServer(assetsDir, graphs) {
  const checks = [];
  const mimeProblems = [];
  for (const ext of Object.keys(EXPECTED_MEDIA_TYPES)) {
    const actual = mediaTypeOf(contentTypeFor(`probe${ext}`));
    if (actual !== EXPECTED_MEDIA_TYPES[ext]) {
      mimeProblems.push(`${ext}: ${actual || '<empty>'} (expected ${EXPECTED_MEDIA_TYPES[ext]})`);
    }
  }
  checks.push({
    id: 'mime.contract_types',
    status: mimeProblems.length === 0 ? 'PASS' : 'FAIL',
    detail:
      mimeProblems.length === 0
        ? `server MIME table matches contract types (${Object.keys(EXPECTED_MEDIA_TYPES).length} extensions)`
        : mimeProblems.join('; '),
  });
  let started;
  try {
    started = await startAssetsServer(assetsDir);
  } catch (err) {
    checks.push({
      id: 'server.static_routes',
      status: 'FAIL',
      detail: `failed to start static server: ${clip(err.message, 200)}`,
    });
    checks.push({
      id: 'server.path_traversal',
      status: 'FAIL',
      detail: 'static server did not start',
    });
    return checks;
  }

  try {
    const routes = new Set(REQUIRED_PAGES);
    for (const graph of graphs.values()) {
      for (const rel of graph.localScripts.keys()) routes.add(rel);
      for (const rel of graph.localStyles.keys()) routes.add(rel);
      for (const rel of graph.localAssets.keys()) routes.add(rel);
    }
    const failures = [];
    const routeList = [...routes].sort();
    for (const rel of routeList) {
      const route = encodeRoute(rel);
      const ext = path.posix.extname(rel).toLowerCase();
      const expected = EXPECTED_MEDIA_TYPES[ext] ?? mediaTypeOf(contentTypeFor(rel));
      let res;
      try {
        res = await fetch(started.origin + route, {
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        failures.push(`${route}: fetch failed (${clip(err.message, 120)})`);
        continue;
      }
      const actualRaw = res.headers.get('content-type') || '';
      const actual = mediaTypeOf(actualRaw);
      let status = res.status;
      try {
        await res.arrayBuffer();
      } catch {
        // body read errors are reported below if status/mime were already bad
      }
      if (status !== 200) {
        failures.push(`${route}: HTTP ${status} (expected 200)`);
        continue;
      }
      if (!actualRaw || actual !== expected) {
        failures.push(`${route}: content-type "${actualRaw || '<missing>'}" (expected ${expected})`);
      }
    }
    checks.push({
      id: 'server.static_routes',
      status: failures.length === 0 ? 'PASS' : 'FAIL',
      detail:
        failures.length === 0
          ? `${routeList.length} routes served with HTTP 200 and expected MIME`
          : `${failures.length} of ${routeList.length} routes failed: ${failures.slice(0, 20).join('; ')}${
              failures.length > 20 ? `; (+${failures.length - 20} more)` : ''
            }`,
    });

    const probes = [
      '/..%2f..%2f..%2fetc%2fpasswd',
      '/%2e%2e/%2e%2e/%2e%2e/etc/passwd',
      '/../../../../etc/passwd',
    ];
    const traversalFailures = [];
    const probeDetails = [];
    for (const probe of probes) {
      try {
        const { status } = await rawHttpGet(started.port, probe);
        probeDetails.push(`${probe} -> ${status}`);
        if (status !== 403 && status !== 404) {
          traversalFailures.push(`${probe} returned HTTP ${status} (expected 403 or 404)`);
        }
      } catch (err) {
        traversalFailures.push(`${probe}: request failed (${clip(err.message, 120)})`);
      }
    }
    checks.push({
      id: 'server.path_traversal',
      status: traversalFailures.length === 0 ? 'PASS' : 'FAIL',
      detail:
        traversalFailures.length === 0
          ? `traversal probes blocked: ${probeDetails.join('; ')}`
          : traversalFailures.join('; '),
    });
  } finally {
    await closeServer(started.server);
  }

  return checks;
}

async function runVerification({ assetsDir, checks }) {
  let stat;
  try {
    stat = fs.statSync(assetsDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      checks.push({
        id: 'assets.present',
        status: 'FAIL',
        detail: `assets directory not found: ${assetsDir}`,
      });
      return;
    }
    throw err;
  }

  if (!stat.isDirectory()) {
    checks.push({
      id: 'assets.present',
      status: 'FAIL',
      detail: `assets path is not a directory: ${assetsDir}`,
    });
    return;
  }

  const files = walkFiles(assetsDir);
  let totalAssetBytes = 0;
  for (const f of files) {
    try {
      totalAssetBytes += fs.statSync(f.abs).size;
    } catch {
      // an unreadable file will fail later checks; count what is readable
    }
  }
  checks.push({
    id: 'assets.present',
    status: 'PASS',
    detail: `assets directory found (${files.length} files, ${totalAssetBytes} bytes)`,
  });

  // 1b) No byte-identical files: shared fonts/licenses must be referenced from one copy.
  const byDigest = new Map();
  const duplicateProblems = [];
  for (const f of files) {
    let data;
    try {
      data = fs.readFileSync(f.abs);
    } catch (err) {
      duplicateProblems.push(`${f.rel}: unreadable (${clip(err.message, 120)})`);
      continue;
    }
    if (data.length === 0) continue;
    const digest = createHash('sha256').update(data).digest('hex');
    const prev = byDigest.get(digest);
    if (prev) {
      duplicateProblems.push(`${f.rel} is byte-identical to ${prev} (sha256 ${digest.slice(0, 12)})`);
    } else {
      byDigest.set(digest, f.rel);
    }
  }
  checks.push({
    id: 'packaging.no_duplicate_files',
    status: duplicateProblems.length === 0 ? 'PASS' : 'FAIL',
    detail:
      duplicateProblems.length === 0
        ? `no byte-identical duplicate files among ${files.length} assets`
        : `${duplicateProblems.length} duplicate asset(s): ${duplicateProblems
            .slice(0, 10)
            .join('; ')}${duplicateProblems.length > 10 ? `; (+${duplicateProblems.length - 10} more)` : ''}`,
  });

  // 1) Required pages exist and are non-empty.
  const pageProblems = [];
  const pageSummary = [];
  for (const rel of REQUIRED_PAGES) {
    const abs = relAbs(assetsDir, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      pageProblems.push(`${rel}: missing`);
      continue;
    }
    if (!st.isFile()) {
      pageProblems.push(`${rel}: not a regular file`);
      continue;
    }
    if (st.size === 0) {
      pageProblems.push(`${rel}: empty`);
      continue;
    }
    pageSummary.push(`${rel} (${st.size} B)`);
  }
  checks.push({
    id: 'pages.required',
    status: pageProblems.length === 0 ? 'PASS' : 'FAIL',
    detail:
      pageProblems.length === 0
        ? `required pages present and non-empty: ${pageSummary.join(', ')}`
        : `required page problems: ${pageProblems.join('; ')}`,
  });

  // 2) Build reference graphs for all required pages.
  const graphs = new Map();
  for (const rel of REQUIRED_PAGES) graphs.set(rel, buildPageGraph(rel, assetsDir));

  // 3) Missing referenced local scripts/imports/stylesheets.
  const allMissing = dedupeMissing(
    [...graphs.values()].flatMap((g) => g.missing),
  );
  let refCount = 0;
  for (const g of graphs.values()) refCount += g.localScripts.size + g.localStyles.size;
  checks.push({
    id: 'references.local_files',
    status: allMissing.length === 0 ? 'PASS' : 'FAIL',
    detail:
      allMissing.length === 0
        ? `all referenced local scripts/imports/stylesheets exist (${refCount} unique refs)`
        : `${allMissing.length} missing local reference(s): ${allMissing
            .slice(0, 25)
            .map((m) => `${m.from} -> ${m.ref} (expected ${m.resolved})`)
            .join('; ')}${allMissing.length > 25 ? `; (+${allMissing.length - 25} more)` : ''}`,
  });

  // 4) xxt Android page references at least one existing local JS module.
  const xxtGraph = graphs.get('rosebuttonxxt/index.html');
  if (!xxtGraph.pageExists) {
    checks.push({
      id: 'xxt.local_module',
      status: 'FAIL',
      detail: 'rosebuttonxxt/index.html missing; cannot verify local JS module import',
    });
  } else {
    const modules = [...xxtGraph.modules].sort();
    const xxtImports = xxtGraph.imports.filter((edge) => {
      if (!edge.resolved.startsWith('rosebuttonxxt/src/')) return false;
      try {
        return fs.statSync(relAbs(assetsDir, edge.resolved)).size > 0;
      } catch {
        return false;
      }
    });
    if (modules.length === 0 || xxtImports.length === 0) {
      const xxtMissing = dedupeMissing(xxtGraph.missing);
      checks.push({
        id: 'xxt.local_module',
        status: 'FAIL',
        detail: `rosebuttonxxt/index.html must import at least one non-empty rosebuttonxxt/src module${
          xxtMissing.length
            ? ` (missing: ${xxtMissing.slice(0, 10).map((m) => `${m.ref} -> ${m.resolved}`).join('; ')})`
            : ''
        }`,
      });
    } else {
      const targets = [...new Set(xxtImports.map((edge) => edge.resolved))].sort();
      checks.push({
        id: 'xxt.local_module',
        status: 'PASS',
        detail: `xxt page imports rosebuttonxxt module(s): ${targets.join(', ')}`,
      });
    }
  }

  // 5) Offline/external URL scan across text assets.
  const urlViolations = findExternalUrls(files);
  checks.push({
    id: 'offline.external_urls',
    status: urlViolations.length === 0 ? 'PASS' : 'FAIL',
    detail:
      urlViolations.length === 0
        ? 'no external http(s)/protocol-relative URLs found in html/js/mjs/css/json/webmanifest/svg assets'
        : `${urlViolations.length} external URL occurrence(s): ${urlViolations
            .slice(0, 25)
            .join('; ')}${urlViolations.length > 25 ? `; (+${urlViolations.length - 25} more)` : ''}`,
  });

  // 6) JS syntax check.
  const syntax = checkJsSyntax(files);
  checks.push({
    id: 'js.syntax',
    status: syntax.failures.length === 0 ? 'PASS' : 'FAIL',
    detail:
      syntax.failures.length === 0
        ? `${syntax.count} JS file(s) passed node --check (ES module fallback allowed)`
        : `${syntax.failures.length} of ${syntax.count} JS file(s) failed syntax check: ${syntax.failures
            .slice(0, 15)
            .join('; ')}${syntax.failures.length > 15 ? `; (+${syntax.failures.length - 15} more)` : ''}`,
  });

  // 7) Bridge dashboard must reference RosebuttonNative (page or referenced local scripts).
  const bridgeGraph = graphs.get('bridge/index.html');
  if (!bridgeGraph.pageExists) {
    checks.push({
      id: 'bridge.rosebutton_native',
      status: 'FAIL',
      detail: 'bridge/index.html missing; cannot verify RosebuttonNative reference',
    });
  } else {
    const inspected = [];
    const sources = [];
    sources.push({ label: 'bridge/index.html', content: bridgeGraph.pageContent });
    for (const [rel, exists] of [...bridgeGraph.localScripts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!exists) continue;
      let content = bridgeGraph.contents.get(rel);
      if (content === undefined) {
        try {
          content = fs.readFileSync(relAbs(assetsDir, rel), 'utf8');
        } catch {
          continue;
        }
      }
      sources.push({ label: rel, content });
    }
    const hits = [];
    for (const src of sources) {
      inspected.push(src.label);
      if (/\bRosebuttonNative\b/.test(src.content)) hits.push(src.label);
    }
    if (hits.length === 0) {
      checks.push({
        id: 'bridge.rosebutton_native',
        status: 'FAIL',
        detail: `identifier RosebuttonNative not found in bridge/index.html or referenced scripts (${
          inspected.length ? inspected.join(', ') : 'bridge/index.html'
        })`,
      });
    } else {
      checks.push({
        id: 'bridge.rosebutton_native',
        status: 'PASS',
        detail: `identifier RosebuttonNative found in: ${hits.join(', ')}`,
      });
    }
  }

  // 8) Studio page must reference RosebuttonNative (page or referenced local scripts).
  const studioGraph = graphs.get('studio/index.html');
  if (!studioGraph || !studioGraph.pageExists) {
    checks.push({
      id: 'studio.rosebutton_native',
      status: 'FAIL',
      detail: 'studio/index.html missing; cannot verify RosebuttonNative reference',
    });
  } else {
    const studioSources = [{ label: 'studio/index.html', content: studioGraph.pageContent }];
    for (const [rel, exists] of [...studioGraph.localScripts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!exists) continue;
      let content = studioGraph.contents.get(rel);
      if (content === undefined) {
        try {
          content = fs.readFileSync(relAbs(assetsDir, rel), 'utf8');
        } catch {
          continue;
        }
      }
      studioSources.push({ label: rel, content });
    }
    const hits = [];
    for (const src of studioSources) {
      if (/\bRosebuttonNative\b/.test(src.content)) hits.push(src.label);
    }
    if (hits.length === 0) {
      checks.push({
        id: 'studio.rosebutton_native',
        status: 'FAIL',
        detail: `identifier RosebuttonNative not found in studio/index.html or referenced scripts (${
          studioSources.map((s) => s.label).join(', ')
        })`,
      });
    } else {
      checks.push({
        id: 'studio.rosebutton_native',
        status: 'PASS',
        detail: `identifier RosebuttonNative found in: ${hits.join(', ')}`,
      });
    }
  }

  // 8b) Direction page: RosebuttonNative wiring, exact CSP, HTML controls, native method
  // references and module imports (including the statically imported self-improve engine).
  const directionGraph = graphs.get('direction/index.html');
  if (!directionGraph || !directionGraph.pageExists) {
    for (const id of [
      'direction.rosebutton_native',
      'direction.csp',
      'direction.html_controls',
      'direction.page_markers',
    ]) {
      checks.push({
        id,
        status: 'FAIL',
        detail: 'direction/index.html missing; cannot verify direction page contract',
      });
    }
  } else {
    const directionSources = [{ label: 'direction/index.html', content: directionGraph.pageContent }];
    const directionScripts = [];
    for (const [rel, exists] of [...directionGraph.localScripts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!exists) continue;
      let content = directionGraph.contents.get(rel);
      if (content === undefined) {
        try {
          content = fs.readFileSync(relAbs(assetsDir, rel), 'utf8');
        } catch {
          continue;
        }
      }
      directionSources.push({ label: rel, content });
      if (rel.startsWith('direction/')) directionScripts.push({ label: rel, content });
    }
    const directionHits = directionSources
      .filter((src) => /\bRosebuttonNative\b/.test(src.content))
      .map((src) => src.label);
    checks.push({
      id: 'direction.rosebutton_native',
      status: directionHits.length > 0 ? 'PASS' : 'FAIL',
      detail: directionHits.length > 0
        ? `identifier RosebuttonNative found in: ${directionHits.join(', ')}`
        : `identifier RosebuttonNative not found in direction/index.html or referenced scripts (${
            directionSources.map((s) => s.label).join(', ')
          })`,
    });

    const expectedCsp =
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
      "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
    const cspTagMatch = /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*>/i.exec(directionGraph.pageContent);
    const cspTag = cspTagMatch ? cspTagMatch[0] : '';
    const cspContentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(cspTag);
    const actualCsp = String(cspContentMatch ? (cspContentMatch[1] ?? cspContentMatch[2] ?? '') : '').replace(/\s+/g, ' ').trim();
    checks.push({
      id: 'direction.csp',
      status: actualCsp === expectedCsp ? 'PASS' : 'FAIL',
      detail: actualCsp === expectedCsp
        ? 'direction/index.html CSP meta matches CONTRACT-ROUND3 §1.10 exactly'
        : `direction CSP mismatch: ${actualCsp ? clip(actualCsp, 240) : '<missing meta http-equiv="Content-Security-Policy">'}`,
    });

    const html = directionGraph.pageContent;
    const escapeRe = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hasAttr = (name, value) => new RegExp(`\\b${name}\\s*=\\s*["']${escapeRe(value)}["']`).test(html);
    const requiredDirectionIds = [
      'plan-platform', 'role-cover', 'role-clip', 'role-music_cover', 'role-music_wrap', 'role-audio',
      'plan-card', 'gen-kind', 'gen-model', 'gen-prompt', 'gen-dry-run', 'gen-confirm', 'gen-generate',
      'gen-task', 'budget-usd', 'budget-save', 'library-list', 'disclosure-panel',
      'spatial-snapshot', 'spatial-grid', 'spatial-output', 'section-self-improve', 'si-run', 'si-adversarial',
    ];
    const missingDirectionIds = requiredDirectionIds.filter((id) => !hasAttr('id', id) && !hasAttr('data-testid', id));
    const inlineDirectionScripts = extractHtmlRefs(html).inlineScripts.length;
    const hasStudioLink = /<a\b[^>]*\bhref\s*=\s*["']\.\.\/studio\/index\.html["'][^>]*>/i.test(html);
    const htmlControlProblems = [];
    if (missingDirectionIds.length) htmlControlProblems.push(`missing controls: ${missingDirectionIds.join(', ')}`);
    if (inlineDirectionScripts > 0) htmlControlProblems.push(`${inlineDirectionScripts} inline <script> block(s)`);
    if (!hasStudioLink) htmlControlProblems.push('missing <a href="../studio/index.html"> back-link');
    checks.push({
      id: 'direction.html_controls',
      status: htmlControlProblems.length === 0 ? 'PASS' : 'FAIL',
      detail: htmlControlProblems.length === 0
        ? `direction HTML exposes ${requiredDirectionIds.length} required controls, studio back-link and no inline scripts`
        : `direction HTML problems: ${htmlControlProblems.join('; ')}`,
    });

    const directionScriptText = directionScripts.map((src) => src.content).join('\n');
    const requiredDirectionMethods = [
      'directionPlatforms', 'directionPlan', 'directionSpatial',
      'openDesignCatalog', 'openDesignDryRun', 'openDesignBudget', 'openDesignSaveBudget',
      'openDesignSubmit', 'openDesignTaskStatus',
      'openDesignMediaList', 'openDesignMediaMeta', 'openDesignExportMedia',
      'openDesignMediaVerify', 'openDesignNormalizeMedia',
      'spatial',
    ];
    const missingDirectionMethods = requiredDirectionMethods.filter((method) => {
      const re = new RegExp(`["'\`]${escapeRe(method)}["'\`]`);
      return !re.test(directionScriptText);
    });
    const importedModules = new Set(directionGraph.imports.map((edge) => edge.resolved));
    const requiredDirectionImports = [
      'direction/platforms-data.js',
      'studio/models-data.js',
      'rosebuttonxxt/src/color/index.js',
      'rosebuttonxxt/xxt-png.mjs',
      'self-improve/engine.mjs',
    ];
    const missingDirectionImports = requiredDirectionImports.filter((rel) => !importedModules.has(rel));
    const markerProblems = [];
    if (missingDirectionMethods.length) markerProblems.push(`missing native method refs: ${missingDirectionMethods.join(', ')}`);
    if (missingDirectionImports.length) markerProblems.push(`missing local imports: ${missingDirectionImports.join(', ')}`);
    checks.push({
      id: 'direction.page_markers',
      status: markerProblems.length === 0 ? 'PASS' : 'FAIL',
      detail: markerProblems.length === 0
        ? `direction wiring references ${requiredDirectionMethods.length} native methods and imports ${requiredDirectionImports.join(', ')}`
        : `direction wiring problems: ${markerProblems.join('; ')}`,
    });
  }

  // 9) Optional self-improve engine: required only when assets/self-improve/engine.mjs exists.
  const engineRel = 'self-improve/engine.mjs';
  const engineAbs = relAbs(assetsDir, engineRel);
  const studioMentionsEngine = Boolean(
    studioGraph
    && studioGraph.pageExists
    && [studioGraph.pageContent, ...studioGraph.contents.values()].some((text) =>
      /self-improve\/engine\.mjs/.test(String(text)),
    ),
  );
  if (!isFile(engineAbs)) {
    checks.push({
      id: 'studio.self_improve_engine',
      status: 'SKIP',
      detail: 'assets/self-improve/engine.mjs absent (optional slice not merged yet); studio degrades gracefully',
    });
  } else {
    let engineSize = 0;
    try {
      engineSize = fs.statSync(engineAbs).size;
    } catch {
      engineSize = 0;
    }
    if (engineSize <= 0) {
      checks.push({
        id: 'studio.self_improve_engine',
        status: 'FAIL',
        detail: 'assets/self-improve/engine.mjs is empty',
      });
    } else if (!studioMentionsEngine) {
      checks.push({
        id: 'studio.self_improve_engine',
        status: 'FAIL',
        detail: 'assets/self-improve/engine.mjs present but studio page/scripts do not reference self-improve/engine.mjs',
      });
    } else {
      checks.push({
        id: 'studio.self_improve_engine',
        status: 'PASS',
        detail: `studio loads self-improve/engine.mjs (${engineSize} B)`,
      });
    }
  }

  // 10/11) In-process static server checks.
  const serverChecks = await checkStaticServer(assetsDir, graphs);
  checks.push(...serverChecks);
}

function buildResult({ root, assetsDir, checks }) {
  const counts = { total: checks.length, pass: 0, fail: 0, skip: 0 };
  for (const check of checks) {
    if (check.status === 'PASS') counts.pass += 1;
    else if (check.status === 'FAIL') counts.fail += 1;
    else counts.skip += 1;
  }
  const ok = counts.fail === 0;
  const summary = `${counts.total} checks: ${counts.pass} PASS, ${counts.fail} FAIL, ${counts.skip} SKIP — ${
    ok ? 'OK' : 'FAILED'
  }`;
  return {
    schema: SCHEMA,
    generated_at: new Date().toISOString(),
    root,
    assets_dir: assetsDir,
    ok,
    counts,
    checks,
    summary,
  };
}

function printHuman(result, evidencePath, evidenceError) {
  console.log(`rosebutton assets verification — ${result.assets_dir}`);
  for (const check of result.checks) {
    console.log(`[${check.status}] ${check.id}: ${check.detail}`);
  }
  console.log(`Summary: ${result.summary}`);
  if (evidenceError) {
    console.log(`Evidence: NOT WRITTEN (${evidenceError})`);
  } else {
    console.log(`Evidence: ${evidencePath}`);
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof CliError) {
      console.error(`verify-assets: ${err.message}`);
      console.error(usage());
      return 2;
    }
    throw err;
  }

  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  const root = path.resolve(opts.root ?? DEFAULT_ROOT);
  const assetsDir = opts.assetsDir
    ? path.resolve(root, opts.assetsDir)
    : path.join(root, 'app', 'src', 'main', 'assets');
  const evidencePath = opts.evidence ? path.resolve(opts.evidence) : DEFAULT_EVIDENCE;

  const checks = [];
  try {
    await runVerification({ assetsDir, checks });
  } catch (err) {
    checks.push({
      id: 'verify.exception',
      status: 'FAIL',
      detail: clip(`${err?.name || 'Error'}: ${err?.message || String(err)}`, 500),
    });
  }

  const result = buildResult({ root, assetsDir, checks });

  let evidenceError = null;
  try {
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(evidencePath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  } catch (err) {
    evidenceError = clip(err.message, 200);
  }

  printHuman(result, evidencePath, evidenceError);
  if (evidenceError) {
    console.error(`verify-assets: failed to write evidence ${evidencePath}: ${evidenceError}`);
    return 1;
  }
  return result.ok ? 0 : 1;
}

const exitCode = await main();
process.exitCode = exitCode;
