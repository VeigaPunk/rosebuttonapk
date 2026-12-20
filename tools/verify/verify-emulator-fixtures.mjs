#!/usr/bin/env node
// Host-side fixtures for tools/verify/verify-emulator.sh (zero dependencies, Node 24 ESM).
//
// Two subcommands:
//   serve   — binds four ephemeral loopback HTTP servers used by the isolated emulator gate:
//             unauth   GET /state -> 200 marker (guest 10.0.2.2:port, no token configured)
//             token    GET /state,/health -> 200 only with Authorization: Bearer <token>
//             mismatch same token requirement on a different origin (must NOT receive the token)
//             openai   minimal OpenDesign/AMR mock (POST /images/generations|/images/edits,
//                      GET /images/tasks/<id>, GET /models -> live-shaped entitled catalog,
//                      GET /asset/sample.png) reached through `adb reverse` localhost
//             Every request is logged as JSONL {role, method, path, auth, status}; the auth field
//             is only none|match|mismatch — header values and tokens are never written.
//   fixture — builds a valid app-private generated-image fixture (image.png + provenance sidecar)
//             from the bundled 200x200 sample.png so the release studio UI can list it, show its
//             metadata and load it into the inspector without a paid generation call.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [cmd, ...argv] = process.argv.slice(2);

function parseArgs(args) {
  const out = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
    out[arg.slice(2)] = value;
    i += 1;
  }
  return out;
}

function parseImagePng(file) {
  const buf = fs.readFileSync(file);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) throw new Error('fixture image is not a PNG');
  if (buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('fixture PNG missing IHDR');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { buf, width, height, sha256, bytes: buf.length };
}

function buildFixture(args) {
  const opts = parseArgs(args);
  const imagePath = opts.image;
  const outdir = opts.outdir;
  const id = opts.id || 'r4fixture';
  const prompt = opts.prompt || 'r4 generated fixture';
  if (!imagePath || !outdir) throw new Error('fixture requires --image and --outdir');
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(id)) throw new Error('invalid fixture id');
  const img = parseImagePng(imagePath);
  const dir = path.join(outdir, id);
  fs.mkdirSync(dir, { recursive: true });
  const imageName = 'image.png';
  fs.writeFileSync(path.join(dir, imageName), img.buf);
  const record = {
    schema_version: 1,
    kind: 'image',
    role: 'cover',
    platform: null,
    provider: 'amr',
    model: 'gpt-image-2.6-flare',
    request: {
      prompt,
      negative_prompt: null,
      width: null,
      height: null,
      duration_seconds: null,
      seed: null,
      references: [],
    },
    provider_task_id: null,
    output: {
      name: imageName,
      sha256: img.sha256,
      bytes: img.bytes,
      width: img.width,
      height: img.height,
      duration_seconds: null,
      postprocess: [],
    },
    synthetic: true,
    started_at: '2026-12-17T00:00:00Z',
    finished_at: '2026-12-17T00:00:01Z',
    evidence: 'empirically_tested',
    opdomp: { tool: 'rosebuttonapk', transport: 'native' },
  };
  fs.writeFileSync(path.join(dir, `${imageName}.generation.json`), `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    `id=${id} sha256=${img.sha256} bytes=${img.bytes} width=${img.width} height=${img.height} dir=${dir}`,
  );
}

// Expand the compact bundled catalog image rows into the live endpoint/input_schema shape that
// OpenDesignCatalog.parseLive() consumes for the entitled catalog authority (GET /models).
function toLiveCatalog(bundled) {
  const catalog = JSON.parse(JSON.stringify(bundled));
  for (const row of Array.isArray(catalog.models) ? catalog.models : []) {
    if (row.kind !== 'image') continue;
    const pairs = [];
    for (const [resolution, aspects] of Object.entries(row.pairs || {})) {
      for (const aspect of Array.isArray(aspects) ? aspects : []) pairs.push({ aspect_ratio: aspect, resolution });
    }
    const omitted = new Set(Array.isArray(row.editPairsOmitted) ? row.editPairsOmitted : []);
    const editPairs = pairs.filter((p) => !omitted.has(`${p.resolution}/${p.aspect_ratio}`));
    const options = row.options && typeof row.options === 'object' ? row.options : {};
    const extra = row.editExtraOptions && typeof row.editExtraOptions === 'object' ? row.editExtraOptions : {};
    const outputSchema = (list) => ({
      oneOf: list.map((p) => ({
        type: 'object',
        properties: {
          aspect_ratio: { const: p.aspect_ratio },
          resolution: { const: p.resolution },
        },
      })),
    });
    const baseProps = {
      model: { type: 'string' },
      prompt: { type: 'string', minLength: 1 },
      ...options,
    };
    const genProps = { ...baseProps, output: outputSchema(pairs) };
    const editProps = {
      ...baseProps,
      ...extra,
      images: { type: 'array', items: { type: 'string' }, maxItems: row.maxInputImages ?? 16 },
      output: outputSchema(editPairs.length ? editPairs : pairs),
    };
    row.capabilities = {
      ...(row.capabilities && typeof row.capabilities === 'object' ? row.capabilities : {}),
      max_input_images: row.maxInputImages ?? row.capabilities?.max_input_images,
      sizes: row.sizes ?? row.capabilities?.sizes,
    };
    row.endpoints = [
      { method: 'POST', path: '/api/v1/media/images/generations', input_schema: { type: 'object', properties: genProps, required: ['model', 'prompt'] } },
      { method: 'POST', path: '/api/v1/media/images/edits', input_schema: { type: 'object', properties: editProps, required: ['model', 'prompt', 'images'] } },
    ];
  }
  const source = catalog.source && typeof catalog.source === 'object' ? catalog.source : {};
  if (!catalog.catalog_version && typeof source.catalogVersion === 'string') catalog.catalog_version = source.catalogVersion;
  if (!catalog.generated_at && typeof source.generatedAt === 'string') catalog.generated_at = source.generatedAt;
  catalog.ok = true;
  return catalog;
}

function serve(args) {
  const opts = parseArgs(args);
  const stateFile = opts['state-file'];
  const logFile = opts.log;
  const assetPath = opts.asset;
  const marker = opts.marker || 'r4';
  if (!stateFile || !logFile || !assetPath) throw new Error('serve requires --state-file, --log and --asset');
  const token = process.env.RBAPK_FIXTURE_TOKEN || '';
  const apiKey = process.env.RBAPK_FIXTURE_APIKEY || '';
  if (!token || !apiKey) throw new Error('serve requires RBAPK_FIXTURE_TOKEN and RBAPK_FIXTURE_APIKEY');
  const asset = fs.readFileSync(assetPath);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const catalogPath = opts.catalog
    || [path.resolve(here, '..', '..', 'fixtures', 'opendesign', 'models.json'),
        path.resolve(here, '..', '..', 'app', 'src', 'main', 'assets', 'studio', 'models.json')]
      .find((candidate) => fs.existsSync(candidate));
  if (!catalogPath) throw new Error('serve requires --catalog <models.json> (bundled catalog not found)');
  const liveCatalog = toLiveCatalog(JSON.parse(fs.readFileSync(catalogPath, 'utf8')));

  function classifyAuth(req, expected) {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || header.length === 0) return 'none';
    return header === `Bearer ${expected}` ? 'match' : 'mismatch';
  }

  function send(res, status, body, contentType = 'application/json') {
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, {
      'Content-Type': contentType,
      'Content-Length': String(payload.length),
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end(payload);
  }

  function logLine(entry) {
    try {
      fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
    } catch {
      // A fixture log failure is surfaced by the validator (missing request entries).
    }
  }

  function startServer(role, handler) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        let url;
        try {
          url = new URL(req.url || '/', 'http://127.0.0.1');
        } catch {
          send(res, 400, { ok: false, error: 'bad request' });
          return;
        }
        const pathname = url.pathname;
        let status = 500;
        const originalWriteHead = res.writeHead.bind(res);
        res.writeHead = (code, headers) => {
          status = code;
          return originalWriteHead(code, headers);
        };
        const auth = classifyAuth(req, role === 'openai' ? apiKey : token);
        const method = req.method || 'GET';
        const finish = () => logLine({ role, method, path: pathname, auth, status });
        res.on('finish', finish);
        try {
          handler(req, res, pathname, method, url);
        } catch (error) {
          void error;
          send(res, 500, { ok: false, error: 'fixture handler error' });
        }
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        resolve({ server, port: server.address().port });
      });
    });
  }

  function hostHandler(which) {
    return (req, res, pathname, method) => {
      if (method !== 'GET') {
        send(res, 405, { ok: false, error: 'method not allowed' });
        return;
      }
      if (pathname === '/health') {
        if (which !== 'unauth' && classifyAuth(req, token) !== 'match') {
          send(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        send(res, 200, { ok: true, bridge: 'rosebutton-host-fixture', role: which });
        return;
      }
      if (pathname === '/state') {
        if (which !== 'unauth' && classifyAuth(req, token) !== 'match') {
          send(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        send(res, 200, {
          schema: 'rosebutton.host.fixture.v1',
          marker: `${which}-${marker}`,
          role: which,
        });
        return;
      }
      send(res, 404, { ok: false, error: 'not found' });
    };
  }

  let openaiPort = 0;
  function openaiHandler() {
    return (req, res, pathname, method) => {
      if (pathname === '/asset/sample.png') {
        if (method !== 'GET' && method !== 'HEAD') {
          send(res, 405, { ok: false, error: 'method not allowed' });
          return;
        }
        if (method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': String(asset.length),
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        send(res, 200, asset, 'image/png');
        return;
      }
      if (classifyAuth(req, apiKey) !== 'match') {
        send(res, 401, { ok: false, error: { code: 'invalid_api_key', message: 'invalid api key' } });
        return;
      }
      if (method === 'POST' && (pathname.endsWith('/images/generations') || pathname.endsWith('/images/edits'))) {
        req.resume();
        req.on('end', () => {
          send(res, 200, { task_id: 'task_mock_r4', status: 'queued' });
        });
        return;
      }
      const taskMatch = method === 'GET' ? /\/images\/tasks\/([A-Za-z0-9._-]{1,80})$/.exec(pathname) : null;
      if (taskMatch) {
        send(res, 200, {
          task_id: taskMatch[1],
          status: 'succeeded',
          assets: [{ url: `http://127.0.0.1:${openaiPort}/asset/sample.png`, mime_type: 'image/png' }],
        });
        return;
      }
      if (method === 'GET' && pathname.endsWith('/models')) {
        send(res, 200, liveCatalog);
        return;
      }
      send(res, 404, { ok: false, error: 'not found' });
    };
  }

  const servers = [];
  (async () => {
    const unauth = await startServer('unauth', hostHandler('unauth'));
    const tokenSrv = await startServer('token', hostHandler('token'));
    const mismatch = await startServer('mismatch', hostHandler('mismatch'));
    const openai = await startServer('openai', openaiHandler());
    openaiPort = openai.port;
    servers.push(unauth.server, tokenSrv.server, mismatch.server, openai.server);
    const descriptor = {
      pid: process.pid,
      ports: {
        unauth: unauth.port,
        token: tokenSrv.port,
        mismatch: mismatch.port,
        openai: openai.port,
      },
    };
    fs.writeFileSync(stateFile, `${JSON.stringify(descriptor)}\n`);
    const shutdown = () => {
      for (const server of servers) {
        try { server.close(); } catch { /* ignore */ }
      }
      setTimeout(() => process.exit(0), 50);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  })().catch((error) => {
    console.error(`fixture server failed: ${error?.message || error}`);
    process.exit(1);
  });
}

try {
  if (cmd === 'serve') serve(argv);
  else if (cmd === 'fixture') buildFixture(argv);
  else {
    console.error('usage: verify-emulator-fixtures.mjs <serve|fixture> [options]');
    process.exit(2);
  }
} catch (error) {
  console.error(`verify-emulator-fixtures: ${error?.message || error}`);
  process.exit(1);
}
