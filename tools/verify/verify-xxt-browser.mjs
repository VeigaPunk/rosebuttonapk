#!/usr/bin/env node
// Headless-browser check of the synced rosebuttonxxt Android page (web/xxt-android.js) and the
// studio image inspector (web/studio/inspector.js + studio.js).
//
// Verifies straight-alpha pixel sampling for file input and ?handoff=/generated images by
// serving app/src/main/assets on loopback and driving Chromium over CDP (zero npm dependencies).
// The canvas 2D path is known to premultiply alpha ([68,85,102,128] -> [68,86,102,128],
// [0,0,255,0] -> [0,0,0,0]); exact golden values prove the straight-alpha decoder ran.
//
// Usage:
//   node tools/verify/verify-xxt-browser.mjs [--root <dir>] [--evidence <path>]
//                                            [--chromium <path>] [--timeout <ms>]
//
// Environment: RBAPK_TMP (scratch root for the temporary Chromium profile), CHROMIUM_PATH.
// Exit codes: 0 = PASS, 1 = FAIL (including caught runtime failures), 2 = CLI usage or
// missing Chromium/assets preflight error.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..', '..');
const DEFAULT_EVIDENCE = '/fast/scratch/rosebuttonapk/evidence/xxt-browser-verify.json';
const SCRATCH_BASE = process.env.RBAPK_TMP || '/fast/scratch/rosebuttonapk/tmp';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

// Mock same-origin generated-image store used by ?handoff=/opendesign/generated/<id>.
const GENERATED_FIXTURES = {
  rgba: 'small-rgba.png',
  trns: 'small-palette-trns.png',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function usage() {
  return [
    'Usage: node tools/verify/verify-xxt-browser.mjs [options]',
    '',
    '  --root <dir>         Repository root (default: resolved from script location)',
    '  --evidence <path>    Evidence JSON output path',
    '  --chromium <path>    Chromium/Chrome binary (default: CHROMIUM_PATH or auto-detect)',
    '  --timeout <ms>       Page readiness/sampling timeout (default: 15000)',
    '  -h, --help           Show this help',
    '',
    'Environment: RBAPK_TMP, CHROMIUM_PATH. Run `node tools/sync-assets.mjs` first so the',
    'synced app/src/main/assets/rosebuttonxxt copy matches web/xxt-android.js.',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    root: DEFAULT_ROOT,
    evidence: DEFAULT_EVIDENCE,
    chromium: process.env.CHROMIUM_PATH || '',
    timeoutMs: 15000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} requires a value`);
      return value;
    };
    if (arg === '--root') opts.root = resolve(take());
    else if (arg === '--evidence') opts.evidence = resolve(take());
    else if (arg === '--chromium') opts.chromium = take();
    else if (arg === '--timeout') {
      const value = Number(take());
      if (!Number.isFinite(value) || value < 1000 || value > 120000) throw new Error('--timeout must be 1000..120000');
      opts.timeoutMs = Math.floor(value);
    } else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--root=')) opts.root = resolve(arg.slice(7));
    else if (arg.startsWith('--evidence=')) opts.evidence = resolve(arg.slice(11));
    else if (arg.startsWith('--chromium=')) opts.chromium = arg.slice(11);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function findChromium(explicit) {
  const candidates = explicit
    ? [explicit]
    : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const which = spawnSync('which', ['chromium'], { encoding: 'utf8' });
  const found = (which.stdout || '').trim();
  return found && existsSync(found) ? found : '';
}

function serveAssets(root) {
  const assets = join(root, 'app', 'src', 'main', 'assets');
  const fixtures = join(root, 'fixtures', 'image');
  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const rawPath = decodeURIComponent(url.pathname);
        let file = '';
        if (rawPath.startsWith('/opendesign/generated/')) {
          const id = rawPath.slice('/opendesign/generated/'.length);
          const name = Object.prototype.hasOwnProperty.call(GENERATED_FIXTURES, id) ? GENERATED_FIXTURES[id] : '';
          if (!name) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
          }
          file = join(fixtures, name);
        } else {
          const rel = rawPath.endsWith('/') ? `${rawPath}index.html` : rawPath;
          const candidate = resolve(assets, `.${rel}`);
          if (candidate !== assets && !candidate.startsWith(`${assets}${sep}`)) {
            res.writeHead(403);
            res.end();
            return;
          }
          file = candidate;
        }
        const st = statSync(file);
        if (!st.isFile()) {
          res.writeHead(404);
          res.end();
          return;
        }
        const data = readFileSync(file);
        res.writeHead(200, {
          'Content-Type': MIME[extname(file)] || 'application/octet-stream',
          'Content-Length': data.length,
          'Cache-Control': 'no-store',
        });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end();
      }
    })();
  });
  return { server, assets, fixtures };
}

async function waitForDebugPort(profileDir, timeoutMs) {
  const portFile = join(profileDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const firstLine = readFileSync(portFile, 'utf8').split('\n')[0].trim();
      const port = Number(firstLine);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Chromium has not written DevToolsActivePort yet.
    }
    await sleep(50);
  }
  throw new Error('Chromium did not expose a DevTools port');
}

async function openCdp(debugPort, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolveOpen, rejectOpen) => {
          ws.onopen = resolveOpen;
          ws.onerror = () => rejectOpen(new Error('CDP websocket failed'));
        });
        let nextId = 1;
        const pending = new Map();
        const events = [];
        const rejectPending = (reason) => {
          for (const entry of pending.values()) entry.reject(new Error(reason));
          pending.clear();
        };
        ws.onclose = () => rejectPending('CDP connection closed');
        ws.onerror = () => rejectPending('CDP connection error');
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data);
          if (msg.id) {
            const entry = pending.get(msg.id);
            if (entry) {
              pending.delete(msg.id);
              if (msg.error) entry.reject(new Error(msg.error.message));
              else entry.resolve(msg.result);
            }
          } else {
            events.push(msg);
          }
        };
        const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
          const id = nextId++;
          const timer = setTimeout(() => {
            if (pending.delete(id)) rejectSend(new Error(`CDP ${method} timed out after ${timeoutMs} ms`));
          }, timeoutMs);
          pending.set(id, {
            resolve: (value) => { clearTimeout(timer); resolveSend(value); },
            reject: (error) => { clearTimeout(timer); rejectSend(error); },
          });
          try {
            ws.send(JSON.stringify({ id, method, params }));
          } catch (error) {
            clearTimeout(timer);
            pending.delete(id);
            rejectSend(error);
          }
        });
        const evaluate = async (expression, { awaitPromise = true } = {}) => {
          const res = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
          if (res.exceptionDetails) {
            const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'evaluation failed';
            throw new Error(detail);
          }
          return res.result.value;
        };
        return { ws, send, evaluate, events };
      }
    } catch {
      // Chromium debug endpoint not ready yet.
    }
    await sleep(100);
  }
  throw new Error('Chromium target did not become ready');
}

async function waitForXxtReady(cdp, timeoutMs, expectedUrl) {
  const expected = new URL(expectedUrl);
  const wanted = JSON.stringify(expected.pathname + expected.search);
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const ready = await cdp.evaluate(`Boolean(window.location.pathname + window.location.search === ${wanted} && document.body && document.body.getAttribute('data-xxt-ready') === 'true')`);
      if (ready) return;
    } catch (error) {
      lastError = error.message;
    }
    await sleep(50);
  }
  throw new Error(`xxt page did not become ready${lastError ? ` (${lastError})` : ''}`);
}

async function setPixelAndRead(cdp, x, y, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  await cdp.evaluate(`(() => {
    const set = (id, value) => {
      const el = document.getElementById(id);
      el.value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('pixel-x', ${x});
    set('pixel-y', ${y});
  })()`);
  while (Date.now() < deadline) {
    const state = await cdp.evaluate(`(() => {
      const section = document.getElementById('pixel-result');
      return {
        state: section.getAttribute('data-state'),
        rgba: section.getAttribute('data-rgba'),
        device: section.getAttribute('data-device'),
        readout: document.getElementById('pixel-readout').textContent,
        source: document.getElementById('pixel-source').textContent,
      };
    })()`);
    if (state.state === 'ok' && state.device === `${x},${y}` && state.rgba) {
      return state;
    }
    if (state.state === 'error') {
      throw new Error(`pixel (${x},${y}) failed: ${state.readout || state.source}`);
    }
    await sleep(50);
  }
  throw new Error(`timed out sampling pixel (${x},${y})`);
}

async function navigate(cdp, url, timeoutMs) {
  await cdp.send('Page.navigate', { url });
  await waitForXxtReady(cdp, timeoutMs, url);
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveExit) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolveExit();
    };
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      setTimeout(finish, 250);
    }, 2000);
    child.once('close', finish);
    child.once('error', finish);
    try { child.kill('SIGTERM'); } catch { finish(); }
  });
}

async function removeProfile(profileDir) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Chromium may still be releasing files; retry below.
    }
    if (!existsSync(profileDir)) return true;
    await sleep(100);
  }
  return !existsSync(profileDir);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(usage());
    return;
  }
  const chromium = findChromium(opts.chromium);
  if (!chromium) {
    console.error('No Chromium/Chrome binary found; pass --chromium <path> or set CHROMIUM_PATH.');
    process.exitCode = 2;
    return;
  }
  const assets = join(opts.root, 'app', 'src', 'main', 'assets');
  if (!existsSync(join(assets, 'rosebuttonxxt', 'index.html'))) {
    console.error(`missing synced xxt assets under ${assets}`);
    process.exitCode = 2;
    return;
  }

  const checks = [];
  const record = (id, ok, detail, observed) => {
    checks.push({ id, status: ok ? 'PASS' : 'FAIL', detail, ...(observed === undefined ? {} : { observed }) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
  };
  const expectRgba = async (id, samplePromise, expected) => {
    try {
      const sample = await samplePromise;
      const expectedText = expected.join(',');
      const ok = sample.rgba === expectedText;
      record(id, ok, `rgba=${sample.rgba} expected=${expectedText}`, { rgba: sample.rgba, expected: expectedText, source: sample.source, device: sample.device });
    } catch (error) {
      record(id, false, error.message);
    }
  };

  mkdirSync(SCRATCH_BASE, { recursive: true });
  const profileDir = mkdtempSync(join(SCRATCH_BASE, 'verify-xxt-browser-'));
  const { server } = serveAssets(opts.root);
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const httpPort = server.address().port;

  let chrome = null;
  let cdp = null;
  const cleanup = async () => {
    try { cdp?.ws?.close(); } catch { /* ignore */ }
    await terminateChild(chrome);
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    const removed = await removeProfile(profileDir);
    if (!removed) console.error(`warning: temporary Chromium profile was not removed: ${profileDir}`);
    return removed;
  };
  let cleanupOk = false;

  try {
    chrome = spawn(chromium, [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'ignore'] });
    const debugPort = await waitForDebugPort(profileDir, opts.timeoutMs);
    cdp = await openCdp(debugPort, opts.timeoutMs);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');

    const base = `http://127.0.0.1:${httpPort}`;
    const checkServer = (reqPath) => fetch(`${base}${reqPath}`).then((res) => {
      const type = res.headers.get('content-type') || '';
      return res.arrayBuffer().then((buf) => ({ status: res.status, type, bytes: buf.byteLength }));
    });
    const xxtPage = await checkServer('/rosebuttonxxt/index.html');
    record('assetsServed', xxtPage.status === 200 && xxtPage.type.startsWith('text/html') && xxtPage.bytes > 0,
      `GET /rosebuttonxxt/index.html -> HTTP ${xxtPage.status} ${xxtPage.type} ${xxtPage.bytes} bytes`, xxtPage);

    // 1. Bundled sample default (opaque RGB).
    await navigate(cdp, `${base}/rosebuttonxxt/index.html`, opts.timeoutMs);
    await expectRgba(
      'sampleDefaultPixel',
      setPixelAndRead(cdp, 100, 100, opts.timeoutMs),
      [40, 40, 40, 255],
    );

    // 2. File input: exact straight alpha on the committed transparent fixtures.
    const fixtureCases = [
      ['small-rgba.png', 1, 0, [68, 85, 102, 128]],
      ['small-rgba.png', 0, 1, [119, 136, 153, 0]],
      ['small-palette-trns.png', 0, 1, [0, 0, 255, 0]],
      ['small-palette-trns.png', 1, 0, [0, 255, 0, 128]],
      ['small-rgb16.png', 1, 0, [171, 205, 239, 255]],
    ];
    const setFile = async (name) => {
      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#pixel-file' });
      if (!node.nodeId) throw new Error('#pixel-file input not found');
      const file = join(opts.root, 'fixtures', 'image', name);
      await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [file] });
      const deadline = Date.now() + opts.timeoutMs;
      while (Date.now() < deadline) {
        const source = await cdp.evaluate(`document.getElementById('pixel-source').textContent`);
        if (source.includes(name)) return;
        await sleep(50);
      }
      throw new Error(`file input ${name} did not load`);
    };
    for (const [name, x, y, expected] of fixtureCases) {
      await expectRgba(
        `file:${name}:(${x},${y})`,
        setFile(name).then(() => setPixelAndRead(cdp, x, y, opts.timeoutMs)),
        expected,
      );
    }

    // 3. Generated-image handoff: same straight-alpha fixtures served on the generated route.
    const handoffCases = [
      ['rgba', 1, 0, [68, 85, 102, 128]],
      ['rgba', 0, 1, [119, 136, 153, 0]],
      ['trns', 0, 1, [0, 0, 255, 0]],
      ['trns', 1, 0, [0, 255, 0, 128]],
    ];
    for (const [id, x, y, expected] of handoffCases) {
      const loadHandoff = async () => {
        await navigate(cdp, `${base}/rosebuttonxxt/index.html?handoff=/opendesign/generated/${id}`, opts.timeoutMs);
        const deadline = Date.now() + opts.timeoutMs;
        while (Date.now() < deadline) {
          const state = await cdp.evaluate(`(() => {
            const section = document.getElementById('pixel-result');
            return { state: section.getAttribute('data-state'), source: document.getElementById('pixel-source').textContent };
          })()`);
          if (state.state === 'ok' && state.source.includes(`Source: ${id} `)) return;
          await sleep(50);
        }
        throw new Error(`handoff /opendesign/generated/${id} did not load`);
      };
      await expectRgba(
        `handoff:${id}:(${x},${y})`,
        loadHandoff().then(() => setPixelAndRead(cdp, x, y, opts.timeoutMs)),
        expected,
      );
    }

    // 4. Handoff path guard: traversal/unknown ids fall back to the bundled sample image.
    await navigate(cdp, `${base}/rosebuttonxxt/index.html?handoff=/opendesign/generated/..%2Fsecret`, opts.timeoutMs);
    await expectRgba(
      'handoffInvalidIdFallsBackToSample',
      setPixelAndRead(cdp, 100, 100, opts.timeoutMs),
      [40, 40, 40, 255],
    );

    // 5. Studio inspector straight-alpha parity (file input + generated-image route).
    const studioMock = `(() => {
      const images = [
        { id: "rgba", url: "/opendesign/generated/rgba", width: 2, height: 2, mime: "image/png", model: "mock", bytes: 83, created_at: "2026-12-17T00:00:00Z" },
        { id: "trns", url: "/opendesign/generated/trns", width: 2, height: 2, mime: "image/png", model: "mock", bytes: 111, created_at: "2026-12-17T00:00:00Z" },
      ];
      const reply = (value) => JSON.stringify(value);
      window.RosebuttonNative = {
        openDesignImageList: () => reply({ ok: true, images }),
        openDesignImageMeta: (id) => reply({ ok: true, image: images.find((image) => image.id === id) || null, sidecar: null }),
      };
    })();`;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: studioMock });
    const readStudioPixel = () => cdp.evaluate(`(() => {
      const pixel = document.getElementById('insp-pixel');
      const source = document.getElementById('insp-source');
      const section = document.getElementById('section-inspector');
      return {
        rgba: pixel ? pixel.dataset.sampledRgba : null,
        device: pixel ? pixel.dataset.device : null,
        notations: pixel ? pixel.dataset.notationCount : null,
        hex: pixel ? pixel.dataset.hex : null,
        source: source ? source.textContent : '',
        state: section ? section.dataset.state : null,
      };
    })()`);
    const waitForStudioReady = async () => {
      const deadline = Date.now() + opts.timeoutMs;
      let last = null;
      while (Date.now() < deadline) {
        last = await cdp.evaluate(`(() => {
          const section = document.getElementById('section-inspector');
          const source = document.getElementById('insp-source');
          const pixel = document.getElementById('insp-pixel');
          const buttons = document.querySelectorAll('#insp-generated [data-testid^="insp-generated-"]').length;
          return {
            ready: Boolean(section && section.dataset.ready === 'true'),
            state: section ? section.dataset.state : null,
            source: source ? source.textContent : '',
            notations: pixel ? pixel.dataset.notationCount : null,
            buttons,
          };
        })()`);
        if (last.ready && last.state === 'ok' && last.source.includes('sample.png') && last.notations === '43' && last.buttons >= 2) return;
        await sleep(50);
      }
      throw new Error(`studio inspector did not become ready: ${JSON.stringify(last)}`);
    };
    const setStudioCoords = (x, y) => cdp.evaluate(`(() => {
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set('insp-x', ${x});
      set('insp-y', ${y});
    })()`);
    const expectStudioRgba = async (id, x, y, expected) => {
      try {
        await setStudioCoords(x, y);
        const deadline = Date.now() + opts.timeoutMs;
        let observed = null;
        while (Date.now() < deadline) {
          observed = await readStudioPixel();
          if (observed.device === `${x},${y}` && observed.rgba) break;
          await sleep(25);
        }
        const expectedText = expected.join(',');
        const ok = Boolean(observed && observed.rgba === expectedText && observed.notations === '43');
        record(id, ok, `rgba=${observed?.rgba} expected=${expectedText} notations=${observed?.notations} hex=${observed?.hex} source=${observed?.source}`, {
          ...observed,
          expected: expectedText,
        });
      } catch (error) {
        record(id, false, error.message);
      }
    };
    await cdp.send('Page.navigate', { url: `${base}/studio/index.html` });
    await waitForStudioReady();
    await expectStudioRgba('studioSamplePixel', 100, 100, [40, 40, 40, 255]);
    const loadStudioFile = async (name) => {
      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#insp-file' });
      if (!node.nodeId) throw new Error('#insp-file input not found');
      await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [join(opts.root, 'fixtures', 'image', name)] });
      const deadline = Date.now() + opts.timeoutMs;
      while (Date.now() < deadline) {
        const state = await readStudioPixel();
        if (state.source.includes(name) && state.state === 'ok') return;
        await sleep(50);
      }
      throw new Error(`studio file input ${name} did not load`);
    };
    await loadStudioFile('small-rgba.png');
    await expectStudioRgba('studioFile:small-rgba.png:(1,0)', 1, 0, [68, 85, 102, 128]);
    await expectStudioRgba('studioFile:small-rgba.png:(0,1)', 0, 1, [119, 136, 153, 0]);
    await loadStudioFile('small-palette-trns.png');
    await expectStudioRgba('studioFile:small-palette-trns.png:(0,1)', 0, 1, [0, 0, 255, 0]);
    await expectStudioRgba('studioFile:small-palette-trns.png:(1,0)', 1, 0, [0, 255, 0, 128]);
    for (const [id, x, y, expected] of [
      ['rgba', 1, 0, [68, 85, 102, 128]],
      ['trns', 0, 1, [0, 0, 255, 0]],
    ]) {
      const clicked = await cdp.evaluate(`(() => {
        const button = document.querySelector('[data-testid="insp-generated-${id}"]');
        if (!button) return false;
        button.click();
        return true;
      })()`);
      if (!clicked) throw new Error(`studio generated button insp-generated-${id} missing`);
      const deadline = Date.now() + opts.timeoutMs;
      let loaded = false;
      while (Date.now() < deadline) {
        const state = await readStudioPixel();
        if (state.state === 'ok' && state.source.includes(`Source: ${id} `)) { loaded = true; break; }
        await sleep(50);
      }
      if (!loaded) throw new Error(`studio generated image ${id} did not load`);
      await expectStudioRgba(`studioGenerated:${id}:(${x},${y})`, x, y, expected);
    }

    const runtimeExceptions = cdp.events
      .filter((event) => event.method === 'Runtime.exceptionThrown')
      .map((event) => event.params?.exceptionDetails?.text || 'exception');
    record('noRuntimeExceptions', runtimeExceptions.length === 0,
      runtimeExceptions.length ? runtimeExceptions.join('; ') : 'no page exceptions during checks',
      { runtimeExceptions });
  } catch (error) {
    record('runtime', false, error?.message || String(error));
  } finally {
    cleanupOk = await cleanup();
  }
  record('tempProfileCleaned', cleanupOk,
    cleanupOk ? 'temporary Chromium profile removed and process stopped' : `failed to remove ${profileDir}`,
    { profileDir });

  const pass = checks.filter((c) => c.status === 'PASS').length;
  const fail = checks.filter((c) => c.status === 'FAIL').length;
  const skip = checks.filter((c) => c.status === 'SKIP').length;
  const evidence = {
    schema: 'rosebutton.verify.xxt-browser.v1',
    generated_at: new Date().toISOString(),
    root: opts.root,
    chromium: spawnSync(chromium, ['--version'], { encoding: 'utf8' }).stdout.trim() || chromium,
    ok: fail === 0 && pass > 0,
    counts: { pass, fail, skip },
    checks,
    assets_sha256: {
      'rosebuttonxxt/xxt-android.js': createHash('sha256')
        .update(readFileSync(join(assets, 'rosebuttonxxt', 'xxt-android.js')))
        .digest('hex'),
      ...Object.fromEntries(['studio/inspector.js', 'studio/studio.js'].map((rel) => [rel, existsSync(join(assets, rel))
        ? createHash('sha256').update(readFileSync(join(assets, rel))).digest('hex')
        : null])),
    },
  };
  mkdirSync(dirname(opts.evidence), { recursive: true });
  writeFileSync(opts.evidence, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`evidence: ${opts.evidence}`);
  console.log(`RESULT: ${evidence.ok ? 'PASS' : 'FAIL'} (${pass} pass, ${fail} fail, ${skip} skip)`);
  if (!evidence.ok) process.exitCode = 1;
}

await main();
