#!/usr/bin/env node
// Evaluate one JavaScript expression in the Android WebView via Chrome DevTools Protocol.
// Used only by the isolated emulator gate for device-level native bridge checks; release UI
// checks still use uiautomator taps. Zero dependencies; Node 24 built-in fetch + WebSocket.

import fs from 'node:fs';

function parseArgs(argv) {
  const opts = { port: null, expr: null, exprFile: null, timeoutMs: 20000 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg === '--expr' || arg === '--expr-file' || arg === '--timeout-ms') {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} requires a value`);
      if (arg === '--port') opts.port = Number(value);
      else if (arg === '--expr') opts.expr = value;
      else if (arg === '--expr-file') opts.exprFile = value;
      else if (arg === '--timeout-ms') opts.timeoutMs = Number(value);
    } else if (arg === '--help' || arg === '-h') {
      console.log('usage: node tools/verify/cdp-eval.mjs --port <n> (--expr <js> | --expr-file <file>) [--timeout-ms <ms>]');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0) throw new Error('--port is required');
  if (!opts.expr && !opts.exprFile) throw new Error('--expr or --expr-file is required');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const expression = opts.exprFile ? fs.readFileSync(opts.exprFile, 'utf8') : opts.expr;
  const deadline = Date.now() + opts.timeoutMs;

  let targets;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${opts.port}/json/list`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      targets = await res.json();
      if (Array.isArray(targets) && targets.length > 0) break;
    } catch (error) {
      if (Date.now() >= deadline) throw new Error(`devtools /json/list unavailable: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  const pages = targets.filter((t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string');
  if (pages.length === 0) throw new Error('no WebView page target in /json/list');
  const preferred = pages.find((t) => /appassets\.androidplatform\.net|direction|studio|bridge/.test(String(t.url || '')))
    || pages[0];

  const ws = new WebSocket(preferred.webSocketDebuggerUrl);
  const result = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error(`CDP evaluation timed out after ${opts.timeoutMs} ms`));
    }, Math.max(1000, deadline - Date.now()));
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      fn(value);
    };
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        },
      }));
    });
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id !== 1) return;
      if (message.error) {
        finish(reject, new Error(`CDP error: ${JSON.stringify(message.error)}`));
        return;
      }
      const payload = message.result || {};
      if (payload.exceptionDetails) {
        const detail = payload.exceptionDetails.exception?.description
          || payload.exceptionDetails.text
          || JSON.stringify(payload.exceptionDetails);
        finish(reject, new Error(`page exception: ${detail}`));
        return;
      }
      const remote = payload.result || {};
      finish(resolve, remote.value);
    });
    ws.addEventListener('error', (event) => {
      finish(reject, new Error(`WebSocket error: ${event?.message || 'connection failed'}`));
    });
    ws.addEventListener('close', () => {
      if (!settled) finish(reject, new Error('WebSocket closed before response'));
    });
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

try {
  await main();
} catch (error) {
  console.error(`cdp-eval: ${error?.message || error}`);
  process.exit(1);
}
