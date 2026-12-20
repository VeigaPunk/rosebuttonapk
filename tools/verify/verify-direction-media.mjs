#!/usr/bin/env node
// Host-side direction catalog, mock-AMR dry-run/budget matrix, and portable-vs-host media verify
// parity checks for rosebuttonapk. Zero npm dependencies; Node 24 ESM.
//
// The media matrix and parity checks compile tools/verify/HostMediaHarness.kt against the
// production pure-JVM bridge/media sources and run it on the host JVM (android.jar is compile-only
// classpath; no Android runtime is started). All AMR traffic is loopback 127.0.0.1; no paid calls.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const DEFAULT_EVIDENCE = '/fast/scratch/rbx-r4/evidence/direction-media-verify.json';
const DEFAULT_SCRATCH = process.env.RBAPK_TMP || '/fast/scratch/rbx-r4/tmp';
const DEFAULT_YTCHAN_DIR = process.env.YTCHAN_DIR || '/home/vgpnk/Projects/ytchan';
const DEFAULT_ANDROID_HOME = process.env.ANDROID_HOME || '/home/vgpnk/Android/Sdk';
const SCHEMA = 'rosebutton.verify.direction-media.v1';

const EXPECTED_KINDS = [
  '3d_generations',
  'audio_generations',
  'audio_music',
  'audio_sound_effects',
  'audio_speech',
  'image',
  'video',
  'world_generations',
];
const EXPECTED_KIND_COUNTS = {
  '3d_generations': 2,
  audio_generations: 1,
  audio_music: 1,
  audio_sound_effects: 1,
  audio_speech: 2,
  image: 10,
  video: 10,
  world_generations: 1,
};
const EXPECTED_PLATFORMS = ['pornhub', 'spotify', 'tiktok', 'vimeo', 'x', 'youtube'];
const EXPECTED_ROLES = ['audio', 'clip', 'cover', 'music_cover', 'music_wrap'];
const KOTLIN_SOURCES = [
  'app/src/main/java/dev/rosebutton/apk/AssetRequestMapping.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/Json.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/Settings.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/OpenDesignModels.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/OpenDesignWire.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/OpenDesignTransport.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/OpenDesignService.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/GenerationBudget.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/GeneratedImageStore.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/DirectionPlan.kt',
  'app/src/main/java/dev/rosebutton/apk/bridge/SpatialDirection.kt',
  'app/src/main/java/dev/rosebutton/apk/media/MediaPolicy.kt',
  'app/src/main/java/dev/rosebutton/apk/media/MediaVerify.kt',
  'app/src/main/java/dev/rosebutton/apk/media/ImageNormalize.kt',
  'app/src/main/java/dev/rosebutton/apk/media/VideoCompose.kt',
  'tools/verify/HostMediaHarness.kt',
];

let root = DEFAULT_ROOT;
let evidencePath = DEFAULT_EVIDENCE;
let scratchBase = DEFAULT_SCRATCH;
let ytchanDir = DEFAULT_YTCHAN_DIR;
const checks = [];

class CliError extends Error {}

function usage() {
  return `usage: node tools/verify/verify-direction-media.mjs [options]

Options:
  --root <dir>        repository root (default resolved from script location)
  --evidence <path>   evidence JSON path (default ${DEFAULT_EVIDENCE})
  --scratch <dir>     scratch base (default RBAPK_TMP or ${DEFAULT_SCRATCH})
  --ytchan-dir <dir>  read-only ytchan checkout (default YTCHAN_DIR or ${DEFAULT_YTCHAN_DIR})
  --help, -h          show this help
`;
}

function parseArgs(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    } else if (arg === '--root' || arg === '--evidence' || arg === '--scratch' || arg === '--ytchan-dir') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new CliError(`${arg} requires a value`);
      if (arg === '--root') root = path.resolve(value);
      else if (arg === '--evidence') evidencePath = path.resolve(value);
      else if (arg === '--scratch') scratchBase = path.resolve(value);
      else if (arg === '--ytchan-dir') ytchanDir = path.resolve(value);
    } else {
      throw new CliError(`unknown argument: ${arg}`);
    }
  }
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function clip(text, max = 3000) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max)}... [${value.length - max} chars truncated]`;
}

function formatCommand(cmd, args) {
  return [cmd, ...args]
    .map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(' ');
}

function run(cmd, args, { cwd = root, env = {}, timeoutMs = 180_000, input } = {}) {
  const started = Date.now();
  const result = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    killSignal: 'SIGKILL',
    input,
  });
  const timedOut = result.error?.code === 'ETIMEDOUT';
  return {
    code: typeof result.status === 'number' ? result.status : null,
    signal: result.signal ?? null,
    error: result.error ? (timedOut ? 'timeout' : result.error.message) : null,
    timedOut,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    duration_ms: Date.now() - started,
    command: formatCommand(cmd, args),
  };
}

function record(id, status, detail, extra = {}) {
  const entry = { id, status, detail, ...extra };
  checks.push(entry);
  console.log(`${status.padEnd(4)} ${id}: ${detail}`);
  return entry;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameArray(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return sameArray(a, b);
  if (isPlainObject(a) || isPlainObject(b)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

// ---------------------------------------------------------------------------
// 1. Direction catalog projection vs ytchan platforms/*.json
// ---------------------------------------------------------------------------

function checkDirectionCatalog() {
  const webPath = path.join(root, 'web/direction/platforms.json');
  if (!fs.existsSync(webPath)) {
    const syncScript = path.join(root, 'tools/sync-direction.mjs');
    if (!fs.existsSync(syncScript)) {
      return record('directionCatalog', 'SKIP', 'direction catalog and tools/sync-direction.mjs not present');
    }
    return record('directionCatalog', 'FAIL', 'tools/sync-direction.mjs present but web/direction/platforms.json missing');
  }
  const required = [
    'web/direction/platforms.json',
    'fixtures/direction/platforms.json',
    'app/src/main/assets/direction/platforms.json',
    'fixtures/direction/plan-cases.json',
  ];
  const failures = [];
  for (const rel of required) {
    if (!fs.existsSync(path.join(root, rel))) failures.push(`missing ${rel}`);
  }
  if (failures.length) return record('directionCatalog', 'FAIL', failures.join('; '));

  const webBytes = fs.readFileSync(webPath);
  const fixtureBytes = fs.readFileSync(path.join(root, 'fixtures/direction/platforms.json'));
  const assetBytes = fs.readFileSync(path.join(root, 'app/src/main/assets/direction/platforms.json'));
  if (!webBytes.equals(fixtureBytes)) failures.push('fixtures/direction/platforms.json differs from web/direction/platforms.json');
  if (!webBytes.equals(assetBytes)) failures.push('app/src/main/assets/direction/platforms.json differs from web/direction/platforms.json (run tools/sync-assets.mjs)');

  let catalog;
  try {
    catalog = JSON.parse(webBytes.toString('utf8'));
  } catch (error) {
    return record('directionCatalog', 'FAIL', `cannot parse web/direction/platforms.json: ${error.message}`);
  }
  if (catalog.schema !== 'rosebutton.direction.platforms.v1') failures.push(`schema=${catalog.schema}`);
  if (!isPlainObject(catalog.source) || catalog.source.repo !== 'trndsttr-media' || typeof catalog.source.revision !== 'string') {
    failures.push('source.repo/source.revision missing');
  }
  if (!Array.isArray(catalog.platforms) || catalog.platforms.length !== 6) {
    return record('directionCatalog', 'FAIL', `expected 6 platforms, got ${Array.isArray(catalog.platforms) ? catalog.platforms.length : 'non-array'}`);
  }
  const byId = new Map(catalog.platforms.map((p) => [p.id, p]));
  if (!sameArray([...byId.keys()].sort(), EXPECTED_PLATFORMS)) {
    failures.push(`platform ids=${JSON.stringify([...byId.keys()].sort())}`);
  }

  const expectedKeys = {
    platform: ['id', 'default_frame', 'profiles', 'cover', 'clip', 'music', 'disclosure'],
    cover: ['width', 'height', 'formats', 'max_bytes', 'api_field', 'evidence'],
    clip: ['width', 'height', 'aspect', 'max_seconds', 'frame', 'evidence'],
    music: ['role', 'ingestion', 'accepted_containers', 'audio_codecs', 'sample_rate', 'bit_depth', 'channels', 'loudness_lufs', 'true_peak_dbtp', 'cover', 'wrap'],
    disclosure: ['surface', 'field', 'value', 'evidence'],
  };
  function checkKeys(label, obj, allowed, requiredKeys = allowed) {
    if (!isPlainObject(obj)) {
      failures.push(`${label} not an object`);
      return;
    }
    for (const key of requiredKeys) {
      if (!(key in obj)) failures.push(`${label}.${key} missing`);
    }
    for (const key of Object.keys(obj)) {
      if (!allowed.includes(key)) failures.push(`${label}.${key} unexpected`);
    }
  }

  for (const platform of catalog.platforms) {
    const id = platform.id;
    checkKeys(id, platform, expectedKeys.platform);
    checkKeys(`${id}.cover`, platform.cover, [...expectedKeys.cover, 'source', 'no_upscale'], expectedKeys.cover);
    if (platform.clip !== null) checkKeys(`${id}.clip`, platform.clip, expectedKeys.clip);
    checkKeys(`${id}.music`, platform.music, expectedKeys.music);
    checkKeys(`${id}.disclosure`, platform.disclosure, expectedKeys.disclosure);
    if (isPlainObject(platform.cover)) {
      const c = platform.cover;
      if (c.source !== undefined && c.source !== 'clip_frame' && c.source !== 'generated') failures.push(`${id}.cover.source=${c.source}`);
      if (c.no_upscale !== undefined && c.no_upscale !== true) failures.push(`${id}.cover.no_upscale=${c.no_upscale}`);
    }
    if (!['api', 'web', 'none'].includes(platform.disclosure?.surface)) {
      failures.push(`${id}.disclosure.surface=${platform.disclosure?.surface}`);
    }
    if (isPlainObject(platform.music)) {
      const m = platform.music;
      for (const key of ['role', 'ingestion', 'accepted_containers', 'audio_codecs', 'sample_rate', 'bit_depth', 'channels', 'loudness_lufs', 'true_peak_dbtp', 'cover', 'wrap']) {
        if (!(key in m)) failures.push(`${id}.music.${key} missing`);
      }
    }
  }

  const spotify = byId.get('spotify');
  const pornhub = byId.get('pornhub');
  const x = byId.get('x');
  const youtube = byId.get('youtube');
  const tiktok = byId.get('tiktok');
  const vimeo = byId.get('vimeo');
  if (spotify) {
    if (spotify.clip !== null) failures.push('spotify.clip must be null');
    if (spotify.cover?.width !== 3000 || spotify.cover?.height !== 3000) failures.push('spotify cover must be 3000x3000');
    if (spotify.cover?.no_upscale !== true) failures.push('spotify cover.no_upscale must be true');
    if (spotify.music?.role !== 'distributor') failures.push(`spotify.music.role=${spotify.music?.role}`);
    if (spotify.music?.sample_rate !== 44100 || spotify.music?.bit_depth !== 24 || spotify.music?.channels !== 2) failures.push('spotify music target must be 44100/24/2ch');
    if (!sameArray(spotify.music?.accepted_containers, ['wav', 'flac'])) failures.push('spotify music.accepted_containers must be wav,flac');
    if (spotify.music?.wrap !== null) failures.push('spotify.music.wrap must be null');
    if (spotify.music?.cover?.no_upscale !== true) failures.push('spotify music.cover.no_upscale must be true');
    if (spotify.disclosure?.surface !== 'none') failures.push('spotify disclosure.surface must be none');
  }
  if (pornhub) {
    if (pornhub.cover?.source !== 'clip_frame') failures.push('pornhub.cover.source must be clip_frame');
    if (pornhub.cover?.width !== 640 || pornhub.cover?.height !== 360) failures.push('pornhub cover must be 640x360');
    if (!sameArray(pornhub.cover?.formats, []) || pornhub.cover?.max_bytes !== null) failures.push('pornhub cover formats/max_bytes must be empty/null');
    if (pornhub.clip?.width !== 1920 || pornhub.clip?.height !== 1080 || pornhub.clip?.aspect !== '16:9') failures.push('pornhub clip must be 1920x1080 16:9');
    if (pornhub.music?.role !== 'unsupported' || pornhub.music?.cover !== null || pornhub.music?.wrap !== null) failures.push('pornhub music must be unsupported with null cover/wrap');
  }
  if (x) {
    if (x.cover?.width !== 1080 || x.cover?.height !== 1920 || x.cover?.max_bytes !== 5000000) failures.push('x cover must be 1080x1920 <= 5000000');
    if (x.music?.cover?.width !== 1280 || x.music?.cover?.height !== 720) failures.push('x music.cover must be 1280x720');
    if (x.music?.wrap?.frame !== 'landscape' || x.music?.wrap?.container !== 'mp4') failures.push('x music.wrap must be landscape mp4');
    if (x.profiles?.landscape?.width !== 1920 || x.profiles?.landscape?.height !== 1080) failures.push('x profiles.landscape must be 1920x1080');
    if (x.disclosure?.surface !== 'api' || x.disclosure?.field !== 'made_with_ai') failures.push('x disclosure must be api made_with_ai');
  }
  if (youtube) {
    if (youtube.cover?.width !== 3840 || youtube.cover?.height !== 2160) failures.push('youtube cover must be 3840x2160');
    if (youtube.clip?.width !== 1920 || youtube.clip?.height !== 1080 || youtube.clip?.max_seconds !== 43200) failures.push('youtube clip must be 1920x1080 max 43200');
    if (youtube.music?.role !== 'wrap_video' || youtube.music?.wrap?.frame !== 'landscape') failures.push('youtube music must be wrap_video landscape');
    if (youtube.disclosure?.surface !== 'api' || youtube.disclosure?.field !== 'status.containsSyntheticMedia') failures.push('youtube disclosure mismatch');
  }
  if (tiktok) {
    if (tiktok.cover?.width !== 1080 || tiktok.cover?.height !== 1920) failures.push('tiktok cover must be 1080x1920');
    if (tiktok.clip?.width !== 1080 || tiktok.clip?.height !== 1920 || tiktok.clip?.max_seconds !== 600) failures.push('tiktok clip must be 1080x1920 max 600');
    if (tiktok.music?.wrap?.frame !== 'portrait') failures.push('tiktok music.wrap must be portrait');
    if (tiktok.disclosure?.surface !== 'api' || tiktok.disclosure?.field !== 'post_info.is_aigc') failures.push('tiktok disclosure mismatch');
  }
  if (vimeo) {
    if (vimeo.cover?.width !== 1920 || vimeo.cover?.height !== 1080) failures.push('vimeo cover must be 1920x1080');
    if (vimeo.clip?.width !== 1920 || vimeo.clip?.height !== 1080 || vimeo.clip?.max_seconds !== 86400) failures.push('vimeo clip mismatch');
    if (vimeo.disclosure?.surface !== 'web') failures.push('vimeo disclosure.surface must be web');
  }

  // Independent live projection comparison against the read-only ytchan checkout.
  const ytPlatformsDir = path.join(ytchanDir, 'platforms');
  let liveCompared = 0;
  if (fs.existsSync(ytPlatformsDir)) {
    const ytFiles = fs.readdirSync(ytPlatformsDir).filter((name) => name.endsWith('.json')).sort();
    if (ytFiles.length !== 6) failures.push(`ytchan platforms/*.json count=${ytFiles.length} (expected 6)`);
    for (const file of ytFiles) {
      const live = readJson(path.join(ytPlatformsDir, file));
      const projected = byId.get(live.id);
      if (!projected) {
        failures.push(`ytchan platform ${live.id} missing from projection`);
        continue;
      }
      liveCompared += 1;
      const label = `live ${live.id}`;
      if (projected.default_frame !== live.default_frame) failures.push(`${label} default_frame ${projected.default_frame} != ${live.default_frame}`);
      if (JSON.stringify(projected.profiles) !== JSON.stringify(live.profiles)) failures.push(`${label} profiles mismatch`);
      const targetCover = live.generation?.targets?.cover;
      if (targetCover) {
        for (const key of ['width', 'height', 'formats', 'max_bytes', 'api_field', 'evidence']) {
          const expected = targetCover[key] ?? null;
          if (!sameValue(projected.cover?.[key], expected)) {
            failures.push(`${label} cover.${key}=${JSON.stringify(projected.cover?.[key])} != ${JSON.stringify(expected)}`);
          }
        }
      }
      const expectedCoverSource = live.id === 'pornhub' ? 'clip_frame' : undefined;
      if (projected.cover?.source !== expectedCoverSource) failures.push(`${label} cover.source=${projected.cover?.source} != ${expectedCoverSource}`);
      const expectedNoUpscale = live.id === 'spotify';
      if ((projected.cover?.no_upscale === true) !== expectedNoUpscale) failures.push(`${label} cover.no_upscale mismatch`);
      const targetClip = live.generation?.targets?.clip;
      if (live.id === 'spotify') {
        if (projected.clip !== null) failures.push('live spotify clip must project to null');
      } else if (targetClip) {
        const clip = projected.clip;
        if (!clip) failures.push(`${label} clip missing`);
        else {
          for (const key of ['width', 'height', 'aspect', 'max_seconds', 'evidence']) {
            if (!sameValue(clip[key], targetClip[key] ?? null)) failures.push(`${label} clip.${key}=${JSON.stringify(clip[key])} != ${JSON.stringify(targetClip[key] ?? null)}`);
          }
          if (clip.frame !== live.default_frame) failures.push(`${label} clip.frame=${clip.frame} != default_frame ${live.default_frame}`);
        }
      }
      const liveMusic = live.music || {};
      const music = projected.music || {};
      for (const key of ['role', 'ingestion', 'accepted_containers', 'audio_codecs', 'sample_rate', 'bit_depth', 'channels', 'loudness_lufs', 'true_peak_dbtp']) {
        const expected = liveMusic[key] ?? null;
        if (!sameValue(music[key], expected)) failures.push(`${label} music.${key}=${JSON.stringify(music[key])} != ${JSON.stringify(expected)}`);
      }
      if (liveMusic.cover == null) {
        if (music.cover !== null) failures.push(`${label} music.cover must be null`);
      } else {
        for (const key of ['width', 'height', 'formats', 'max_bytes']) {
          if (!sameValue(music.cover?.[key], liveMusic.cover[key] ?? null)) failures.push(`${label} music.cover.${key} mismatch`);
        }
        if ((music.cover?.no_upscale === true) !== (live.id === 'spotify')) failures.push(`${label} music.cover.no_upscale mismatch`);
      }
      if (liveMusic.wrap == null) {
        if (music.wrap !== null) failures.push(`${label} music.wrap must be null`);
      } else if (!sameValue(music.wrap, liveMusic.wrap)) {
        failures.push(`${label} music.wrap mismatch`);
      }
      const liveDisclosure = live.generation?.disclosure || {};
      for (const key of ['surface', 'field', 'value', 'evidence']) {
        if (!sameValue(projected.disclosure?.[key], liveDisclosure[key] ?? null)) {
          failures.push(`${label} disclosure.${key}=${JSON.stringify(projected.disclosure?.[key])} != ${JSON.stringify(liveDisclosure[key] ?? null)}`);
        }
      }
    }
  } else {
    failures.push(`ytchan platforms dir missing: ${ytPlatformsDir}`);
  }

  // Deterministic regeneration check (proves projection is reproducible from live ytchan).
  const syncScript = path.join(root, 'tools/sync-direction.mjs');
  let syncResult = null;
  if (!fs.existsSync(syncScript)) {
    failures.push('tools/sync-direction.mjs missing');
  } else {
    syncResult = run(process.execPath, ['tools/sync-direction.mjs', '--check'], {
      cwd: root,
      env: { YTCHAN_DIR: ytchanDir },
      timeoutMs: 60_000,
    });
    if (syncResult.timedOut || syncResult.code !== 0) {
      failures.push(`sync-direction --check failed: ${clip(`${syncResult.stdout}${syncResult.stderr}`, 500)}`);
    }
  }

  // Plan cases coverage.
  const casesPath = path.join(root, 'fixtures/direction/plan-cases.json');
  let casesCount = 0;
  try {
    const casesDoc = readJson(casesPath);
    const cases = Array.isArray(casesDoc.cases) ? casesDoc.cases : [];
    casesCount = cases.length;
    if (casesDoc.schema !== 'rosebutton.direction.plan-cases.v1') failures.push(`plan-cases schema=${casesDoc.schema}`);
    if (cases.length < 32) failures.push(`plan-cases count=${cases.length} (expected >=32)`);
    const platforms = new Set(cases.map((c) => c.platform));
    const roles = new Set(cases.map((c) => c.role));
    for (const id of EXPECTED_PLATFORMS) if (!platforms.has(id)) failures.push(`plan-cases missing platform ${id}`);
    for (const role of EXPECTED_ROLES) if (!roles.has(role)) failures.push(`plan-cases missing role ${role}`);
    const errors = cases.filter((c) => c.error).length;
    if (errors < 5) failures.push(`plan-cases error cases=${errors} (expected >=5)`);
  } catch (error) {
    failures.push(`cannot read fixtures/direction/plan-cases.json: ${error.message}`);
  }

  if (failures.length > 0) {
    return record('directionCatalog', 'FAIL', failures.slice(0, 8).join(' | '), {
      failures: failures.slice(0, 40),
      live_platforms_compared: liveCompared,
      sync_check: syncResult ? { exit_code: syncResult.code, stdout: clip(syncResult.stdout, 1000), stderr: clip(syncResult.stderr, 1000) } : null,
    });
  }
  return record(
    'directionCatalog',
    'PASS',
    `6 platforms match ytchan (live compare=${liveCompared}, sync-direction --check clean, ${casesCount} plan cases); spotify clip=null, pornhub cover.source=clip_frame, x cover 1080x1920 / music_cover 1280x720 / wrap 1920x1080`,
    {
      catalog_sha256: sha256(webBytes),
      live_platforms_compared: liveCompared,
      plan_cases: casesCount,
      sync_check: syncResult ? { exit_code: syncResult.code, stdout: clip(syncResult.stdout, 1000) } : null,
    },
  );
}

// ---------------------------------------------------------------------------
// Kotlin harness compilation (cached by source hash)
// ---------------------------------------------------------------------------

function findAndroidJar() {
  const platformsDir = path.join(DEFAULT_ANDROID_HOME, 'platforms');
  if (!fs.existsSync(platformsDir)) return null;
  const dirs = fs.readdirSync(platformsDir)
    .filter((name) => /^android-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(8)) - Number(a.slice(8)));
  for (const dir of dirs) {
    const jar = path.join(platformsDir, dir, 'android.jar');
    if (fs.existsSync(jar)) return jar;
  }
  return null;
}

function findKotlinStdlib() {
  const candidates = [
    '/usr/share/kotlin/lib/kotlin-stdlib.jar',
    '/usr/lib/kotlin/kotlin-stdlib.jar',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const gradleDir = path.join(os.homedir(), '.gradle/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib');
  if (fs.existsSync(gradleDir)) {
    for (const version of fs.readdirSync(gradleDir).sort().reverse()) {
      const versionDir = path.join(gradleDir, version);
      for (const hash of fs.readdirSync(versionDir)) {
        const jar = path.join(versionDir, hash, `kotlin-stdlib-${version}.jar`);
        if (fs.existsSync(jar)) return jar;
      }
    }
  }
  return null;
}

function ensureHarnessJar(scratchDir) {
  const kotlinc = spawnSync('sh', ['-c', 'command -v kotlinc'], { encoding: 'utf8' });
  const kotlincPath = kotlinc.status === 0 ? kotlinc.stdout.trim() : '';
  if (!kotlincPath) throw new Error('kotlinc not found on PATH (required to compile the host media harness)');
  const androidJar = findAndroidJar();
  if (!androidJar) throw new Error(`android.jar not found under ${DEFAULT_ANDROID_HOME}/platforms`);
  const stdlibJar = findKotlinStdlib();
  if (!stdlibJar) throw new Error('kotlin-stdlib jar not found');
  const sources = KOTLIN_SOURCES.map((rel) => path.join(root, rel));
  const missing = KOTLIN_SOURCES.filter((rel) => !fs.existsSync(path.join(root, rel)));
  if (missing.length) throw new Error(`missing Kotlin harness sources: ${missing.join(', ')}`);
  const versionRes = spawnSync(kotlincPath, ['-version'], { encoding: 'utf8' });
  const hashInput = [
    versionRes.stdout || '',
    versionRes.stderr || '',
    androidJar,
    ...sources.map((file) => `${file}:${sha256File(file)}`),
  ].join('\n');
  const key = sha256(hashInput).slice(0, 24);
  const cacheDir = path.join(scratchDir, 'kotlin-harness', key);
  const jarPath = path.join(cacheDir, 'harness.jar');
  if (fs.existsSync(jarPath)) {
    return { jarPath, stdlibJar, androidJar, compiled: false, key };
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpJar = `${jarPath}.tmp-${process.pid}`;
  const res = run(kotlincPath, [...sources, '-cp', androidJar, '-d', tmpJar], {
    cwd: root,
    timeoutMs: 180_000,
  });
  if (res.timedOut || res.code !== 0) {
    throw new Error(`kotlinc harness compile failed (exit ${res.code ?? res.error ?? res.signal}): ${clip(res.stderr || res.stdout, 1500)}`);
  }
  fs.renameSync(tmpJar, jarPath);
  return { jarPath, stdlibJar, androidJar, compiled: true, key };
}

function runHarness(jarInfo, args, { timeoutMs = 120_000 } = {}) {
  const cp = `${jarInfo.jarPath}:${jarInfo.androidJar}:${jarInfo.stdlibJar}`;
  return run('java', ['-cp', cp, 'dev.rosebutton.apk.verify.HostMediaHarnessKt', ...args], {
    cwd: root,
    timeoutMs,
  });
}

function runHarnessAsync(jarInfo, args, { timeoutMs = 120_000 } = {}) {
  const cp = `${jarInfo.jarPath}:${jarInfo.androidJar}:${jarInfo.stdlibJar}`;
  const cmd = 'java';
  const argv = ['-cp', cp, 'dev.rosebutton.apk.verify.HostMediaHarnessKt', ...args];
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, argv, { cwd: root, env: process.env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({
        code: null,
        signal: null,
        error: error.message,
        timedOut,
        stdout,
        stderr,
        duration_ms: Date.now() - started,
        command: formatCommand(cmd, argv),
      });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code: typeof code === 'number' ? code : null,
        signal: signal ?? null,
        error: timedOut ? 'timeout' : null,
        timedOut,
        stdout,
        stderr,
        duration_ms: Date.now() - started,
        command: formatCommand(cmd, argv),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// 2. Mock AMR full matrix dry-run + budget refusal + pre-submit ledger
// ---------------------------------------------------------------------------

function startAmrMockServer(ledgerPath, catalog) {
  const state = {
    requests: [],
    posts: 0,
    preSubmitLedger: null,
    responseOrder: [],
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const entry = {
        method: req.method || 'GET',
        path: url.pathname,
        auth: typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer '),
        idempotency_key: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null,
        body_bytes: Buffer.byteLength(body),
      };
      state.requests.push(entry);
      const send = (status, payload, contentType = 'application/json') => {
        const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
        res.writeHead(status, {
          'Content-Type': contentType,
          'Content-Length': String(buf.length),
          'Connection': 'close',
        });
        res.end(buf);
      };
      if (req.method === 'GET' && url.pathname === '/api/v1/media/models') {
        if (!entry.auth) send(401, JSON.stringify({ error: { code: 'unauthorized' } }));
        else send(200, JSON.stringify(catalog));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/media/videos/tasks') {
        state.posts += 1;
        state.responseOrder.push(state.posts);
        if (state.posts === 1) {
          try {
            if (fs.existsSync(ledgerPath)) state.preSubmitLedger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
          } catch (error) {
            state.preSubmitLedger = { read_error: error.message };
          }
          send(202, JSON.stringify({ task_id: 'vid-task', status: 'queued' }));
        } else if (state.posts === 2) {
          // Drop the connection after the request body arrived: the POST outcome is unknown.
          req.socket.destroy();
        } else {
          send(500, JSON.stringify({ error: { code: 'unexpected_post' } }));
        }
        return;
      }
      send(404, JSON.stringify({ error: { code: 'not_found' } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, state });
    });
  });
}

// The bundled catalog is a compact snapshot; the entitled live endpoint returns full
// endpoint/input_schema rows. Expand image rows so the mock exercises the production
// parseLiveObject path (edits endpoint, mask/markup support, pair tables).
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
  return catalog;
}

function prepareReferencePng(dir, name) {
  const rel = ['fixtures/image/small-rgba.png', 'app/src/main/assets/rosebuttonxxt/sample.png']
    .find((candidate) => fs.existsSync(path.join(root, candidate)));
  if (!rel) return null;
  const dest = path.join(dir, name);
  fs.copyFileSync(path.join(root, rel), dest);
  return dest;
}

function startUploadMockServer(catalog) {
  const state = {
    requests: [],
    assetId: 'asset-upload-1',
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const bodyText = raw.toString('utf8');
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const entry = {
        method: req.method || 'GET',
        path: url.pathname,
        query: url.search,
        has_authorization: Object.prototype.hasOwnProperty.call(req.headers, 'authorization'),
        auth: typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer '),
        idempotency_key: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null,
        content_type: typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : null,
        body_bytes: raw.length,
        body_sha256: sha256(raw),
      };
      if (req.method === 'POST') {
        try {
          entry.body_json = JSON.parse(bodyText);
        } catch {
          entry.body_json = null;
        }
      }
      state.requests.push(entry);
      const send = (status, payload) => {
        const buf = Buffer.from(JSON.stringify(payload));
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Content-Length': String(buf.length),
          'Connection': 'close',
        });
        res.end(buf);
      };
      const port = server.address().port;
      if (req.method === 'GET' && url.pathname === '/api/v1/media/models') {
        if (!entry.auth) send(401, { error: { code: 'unauthorized' } });
        else send(200, catalog);
      } else if (req.method === 'POST' && url.pathname === '/api/v1/media/uploads') {
        send(201, {
          asset_id: state.assetId,
          upload_url: `http://127.0.0.1:${port}/upload/${state.assetId}?sig=test`,
        });
      } else if (req.method === 'PUT' && url.pathname === `/upload/${state.assetId}`) {
        send(200, { ok: true });
      } else if (req.method === 'POST' && url.pathname === `/api/v1/media/uploads/${state.assetId}/commit`) {
        send(200, { status: 'ready', asset_id: state.assetId });
      } else if (req.method === 'POST' && url.pathname === '/api/v1/media/images/edits') {
        send(202, { task_id: 'img-edit-task', status: 'queued' });
      } else {
        send(404, { error: { code: 'not_found' } });
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, state });
    });
  });
}

async function checkMediaMockMatrix(scratchDir) {
  const catalogRel = ['app/src/main/assets/studio/models.json', 'web/studio/models.json']
    .find((rel) => fs.existsSync(path.join(root, rel)));
  if (!catalogRel) {
    return { entry: record('mediaMockMatrix', 'FAIL', 'bundled catalog app/src/main/assets/studio/models.json / web/studio/models.json missing') };
  }
  let catalog;
  try {
    catalog = readJson(path.join(root, catalogRel));
  } catch (error) {
    return { entry: record('mediaMockMatrix', 'FAIL', `cannot parse ${catalogRel}: ${error.message}`) };
  }
  const models = Array.isArray(catalog.models) ? catalog.models : [];
  const counts = {};
  for (const model of models) counts[model.kind] = (counts[model.kind] || 0) + 1;
  const preFailures = [];
  if (models.length !== 28) preFailures.push(`bundled catalog models=${models.length} (expected 28)`);
  if (!sameArray(Object.keys(counts).sort(), EXPECTED_KINDS)) preFailures.push(`bundled catalog kinds=${JSON.stringify(Object.keys(counts).sort())}`);
  for (const [kind, expected] of Object.entries(EXPECTED_KIND_COUNTS)) {
    if (counts[kind] !== expected) preFailures.push(`bundled catalog ${kind}=${counts[kind]} (expected ${expected})`);
  }
  if (preFailures.length) return { entry: record('mediaMockMatrix', 'FAIL', preFailures.join('; '), { catalog: catalogRel, kind_counts: counts }) };

  let jarInfo;
  try {
    jarInfo = ensureHarnessJar(scratchDir);
  } catch (error) {
    return { entry: record('mediaMockMatrix', 'FAIL', error.message) };
  }

  const runDir = path.join(scratchDir, 'amr-mock-matrix');
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(runDir, { recursive: true });
  const referencePath = prepareReferencePng(runDir, 'reference-small-rgba.png');
  const maskPath = prepareReferencePng(runDir, 'mask-small-rgba.png');
  const markupPath = prepareReferencePng(runDir, 'markup-small-rgba.png');
  if (!referencePath || !maskPath || !markupPath) {
    return { entry: record('mediaMockMatrix', 'FAIL', 'reference PNG fixture missing (fixtures/image/small-rgba.png or app/src/main/assets/rosebuttonxxt/sample.png)') };
  }
  const resultPath = path.join(runDir, 'result.json');
  const ledgerPath = path.join(runDir, 'tasks', 'budget-ledger.json');
  const mock = await startAmrMockServer(ledgerPath, toLiveCatalog(catalog));
  let harnessResult = null;
  try {
    const baseUrl = `http://127.0.0.1:${mock.port}/api/v1/media`;
    harnessResult = await runHarnessAsync(jarInfo, ['amr', path.join(root, catalogRel), runDir, baseUrl, resultPath, referencePath, maskPath, markupPath]);
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
  }

  const failures = [];
  if (harnessResult.timedOut || harnessResult.code !== 0) {
    return { entry: record('mediaMockMatrix', 'FAIL', `host media harness failed (exit ${harnessResult.code ?? harnessResult.error ?? harnessResult.signal}): ${clip(harnessResult.stderr || harnessResult.stdout, 1500)}`, {
      command: harnessResult.command,
      harness_compiled: jarInfo.compiled,
    }) };
  }
  let result;
  try {
    result = readJson(resultPath);
  } catch (error) {
    return { entry: record('mediaMockMatrix', 'FAIL', `harness produced no parseable result: ${error.message}`, { stderr: clip(harnessResult.stderr, 1000) }) };
  }
  const dryRuns = Array.isArray(result.dryRuns) ? result.dryRuns : [];
  const dryKinds = new Set(dryRuns.map((entry) => entry.kind));
  if (dryRuns.length !== models.length) failures.push(`dry-run results=${dryRuns.length} (expected ${models.length})`);
  if (!sameArray([...dryKinds].sort(), EXPECTED_KINDS)) failures.push(`dry-run kinds=${JSON.stringify([...dryKinds].sort())}`);
  for (const entry of dryRuns) {
    if (entry.ok !== true || entry.dryRun !== true) failures.push(`${entry.kind}/${entry.model}: ok=${entry.ok} dryRun=${entry.dryRun}`);
    if (typeof entry.route !== 'string' || !entry.route.startsWith('POST /api/v1/media/')) failures.push(`${entry.kind}/${entry.model}: route=${entry.route}`);
    if (entry.kind === 'image' && entry.route !== 'POST /api/v1/media/images/generations') failures.push(`image route=${entry.route}`);
    if (entry.kind === 'video' && entry.route !== 'POST /api/v1/media/videos/tasks') failures.push(`video route=${entry.route}`);
    if (entry.kind === 'audio_speech' && entry.route !== 'POST /api/v1/media/audio/speech') failures.push(`audio_speech route=${entry.route}`);
    if (entry.kind === 'audio_music' && entry.route !== 'POST /api/v1/media/audio/music') failures.push(`audio_music route=${entry.route}`);
    if (entry.kind === 'audio_sound_effects' && entry.route !== 'POST /api/v1/media/audio/sound-effects') failures.push(`audio_sound_effects route=${entry.route}`);
    if (entry.kind === 'audio_generations' && entry.route !== 'POST /api/v1/media/audio/generations') failures.push(`audio_generations route=${entry.route}`);
    if (entry.kind === '3d_generations' && entry.route !== 'POST /api/v1/media/3d/tasks') failures.push(`3d route=${entry.route}`);
    if (entry.kind === 'world_generations' && entry.route !== 'POST /api/v1/media/worlds/tasks') failures.push(`world route=${entry.route}`);
  }
  if (result.settings?.ok !== true || result.settings?.openDesign?.hasApiKey !== true) failures.push('settings did not accept loopback baseUrl + fake key');
  if (result.no_budget?.ok !== false || result.no_budget?.code !== 'budget_required') failures.push(`no_budget=${JSON.stringify(result.no_budget)}`);
  if (result.exceeded?.ok !== false || result.exceeded?.code !== 'budget_exceeded') failures.push(`exceeded=${JSON.stringify(result.exceeded)}`);
  if (result.null_estimate_refusal?.skipped !== true) {
    if (result.null_estimate_refusal?.ok !== false || result.null_estimate_refusal?.code !== 'budget_exceeded') {
      failures.push(`null_estimate_refusal=${JSON.stringify(result.null_estimate_refusal)}`);
    }
  }
  if (result.submit_ok?.ok !== true || result.submit_ok?.task_id !== 'vid-task') failures.push(`submit_ok=${JSON.stringify(result.submit_ok)}`);
  if (result.submit_outcome_unknown?.ok !== false || result.submit_outcome_unknown?.code !== 'E_OUTCOME_UNKNOWN') failures.push(`submit_outcome_unknown=${JSON.stringify(result.submit_outcome_unknown)}`);
  if (result.submit_stop_gate?.ok !== false || result.submit_stop_gate?.code !== 'E_OUTCOME_UNKNOWN') failures.push(`submit_stop_gate=${JSON.stringify(result.submit_stop_gate)}`);
  const ledger = Array.isArray(result.ledger_after?.ledger) ? result.ledger_after.ledger : [];
  if (ledger.length !== 2) failures.push(`ledger entries=${ledger.length} (expected 2: submitted + outcome_unknown; refusals must not write rows)`);
  else {
    if (ledger[0].status !== 'submitted' || ledger[0].task_id !== 'vid-task') failures.push(`ledger[0]=${JSON.stringify(ledger[0])}`);
    if (ledger[1].status !== 'outcome_unknown') failures.push(`ledger[1].status=${ledger[1].status}`);
    if (!ledger[0].idempotency_key || ledger[0].idempotency_key === ledger[1].idempotency_key) failures.push('ledger idempotency keys missing/reused');
    if (typeof ledger[0].estimated_usd !== 'number' || Math.abs(ledger[0].estimated_usd - result.video_estimate) > 1e-9) failures.push('ledger estimated_usd mismatch');
  }
  const posts = mock.state.requests.filter((r) => r.method === 'POST');
  if (mock.state.posts !== 2) failures.push(`mock POST count=${mock.state.posts} (expected 2: one success + one malformed 2xx; budget refusals/stop gate must not POST)`);
  if (posts.length !== 2) failures.push(`recorded POSTs=${posts.length}`);
  if (posts.some((p) => p.path !== '/api/v1/media/videos/tasks')) failures.push('unexpected POST path');
  if (posts.some((p) => p.auth !== true)) failures.push('POST missing Bearer auth');
  if (posts.some((p) => !p.idempotency_key)) failures.push('POST missing Idempotency-Key');
  if (posts.length === 2 && posts[0].idempotency_key === posts[1].idempotency_key) failures.push('POST Idempotency-Key reused');
  if (posts.length === 2 && ledger.length === 2) {
    if (ledger[0].idempotency_key !== posts[0].idempotency_key) failures.push('ledger[0] idempotency_key != POST #1 header');
    if (ledger[1].idempotency_key !== posts[1].idempotency_key) failures.push('ledger[1] idempotency_key != POST #2 header');
  }
  const pre = mock.state.preSubmitLedger;
  const preEntries = Array.isArray(pre?.ledger) ? pre.ledger : [];
  if (preEntries.length !== 1 || preEntries[0].status !== 'submitting') {
    failures.push(`pre-submit ledger snapshot invalid: ${JSON.stringify(pre)}`);
  } else {
    if (preEntries[0].idempotency_key !== posts[0]?.idempotency_key) failures.push('pre-submit ledger key != POST header');
    if (typeof preEntries[0].estimated_usd !== 'number') failures.push('pre-submit ledger estimated_usd missing');
  }
  const nonPosts = mock.state.requests.filter((r) => r.method !== 'POST');
  if (nonPosts.some((r) => !(r.method === 'GET' && r.path === '/api/v1/media/models' && r.auth === true))) {
    failures.push('unexpected non-POST loopback request during dry-run/budget matrix');
  }
  if (JSON.stringify(result).includes('sk-test-host-verify')) failures.push('fake API key echoed into harness result');

  let entry;
  if (failures.length) {
    entry = record('mediaMockMatrix', 'FAIL', failures.slice(0, 8).join(' | '), {
      failures: failures.slice(0, 30),
      dry_runs: dryRuns.length,
      kinds: [...dryKinds].sort(),
      posts: mock.state.posts,
      ledger_statuses: ledger.map((e) => e.status),
      pre_submit_status: preEntries[0]?.status ?? null,
      harness_compiled: jarInfo.compiled,
      harness_command: harnessResult.command,
    });
  } else {
    entry = record(
      'mediaMockMatrix',
      'PASS',
      `${dryRuns.length}/${models.length} dry-runs across 8 kinds; loopback POSTs=${mock.state.posts} (budget_required + budget_exceeded + null-estimate fail-closed refused pre-POST); pre-submit ledger status=submitting -> submitted -> outcome_unknown stop gate`,
      {
        catalog: catalogRel,
        kind_counts: counts,
        dry_runs: dryRuns.length,
        routes: Object.fromEntries([...new Set(dryRuns.map((d) => `${d.kind}:${d.route}`))].sort().map((v) => v.split(':', 2))),
        loopback_posts: mock.state.posts,
        pre_submit_ledger: pre,
        ledger_after: result.ledger_after,
        null_estimate_refusal: result.null_estimate_refusal,
        harness_compiled: jarInfo.compiled,
        harness_cache_key: jarInfo.key,
      },
    );
  }
  return { entry, result, jarInfo, harnessResult, referencePath, maskPath, markupPath, catalogRel, models, counts, mock };
}

function checkImageEditsDryRun(matrix) {
  if (!matrix || !matrix.result) {
    return record('imageEditsDryRun', 'FAIL', `cannot validate edits dry-run: mediaMockMatrix produced no harness result (${matrix?.entry?.detail ?? 'unknown'})`);
  }
  const { result, referencePath, maskPath, markupPath, jarInfo } = matrix;
  const edit = result.image_edit_dry_run;
  const maskOnly = result.mask_without_reference;
  const failures = [];
  if (!isPlainObject(edit)) {
    failures.push('image_edit_dry_run missing from harness result');
  } else {
    if (edit.ok !== true || edit.dryRun !== true) failures.push(`ok=${edit.ok} dryRun=${edit.dryRun}`);
    if (edit.kind !== 'image') failures.push(`kind=${edit.kind}`);
    if (edit.route !== 'POST /api/v1/media/images/edits') failures.push(`route=${edit.route}`);
    const uploads = Array.isArray(edit.uploads) ? edit.uploads : null;
    if (!uploads) {
      failures.push('uploads not an array');
    } else {
      if (!sameArray(uploads, [referencePath, maskPath, markupPath])) {
        failures.push(`uploads=${JSON.stringify(uploads)} (expected [reference, mask, markup])`);
      }
    }
    const body = edit.body;
    if (!isPlainObject(body)) {
      failures.push('body not an object');
    } else {
      if (!sameArray(body.images, [referencePath])) failures.push(`body.images=${JSON.stringify(body.images)} (expected [reference path])`);
      if (body.mask_asset_id !== maskPath) failures.push(`body.mask_asset_id=${JSON.stringify(body.mask_asset_id)} (expected mask path)`);
      if (body.markup_asset_id !== markupPath) failures.push(`body.markup_asset_id=${JSON.stringify(body.markup_asset_id)} (expected markup path)`);
      if (typeof result.image_edit_dry_run_model === 'string' && body.model !== result.image_edit_dry_run_model) {
        failures.push(`body.model=${body.model} (expected ${result.image_edit_dry_run_model})`);
      }
    }
  }
  if (!isPlainObject(maskOnly)) {
    failures.push('mask_without_reference missing from harness result');
  } else {
    if (maskOnly.ok !== false) failures.push(`mask_without_reference ok=${maskOnly.ok} (expected false)`);
    if (maskOnly.code !== 'E_ARGUMENT') failures.push(`mask_without_reference code=${maskOnly.code} (expected E_ARGUMENT)`);
  }
  if (failures.length) {
    return record('imageEditsDryRun', 'FAIL', failures.slice(0, 8).join(' | '), {
      failures,
      edit_dry_run: edit ?? null,
      mask_without_reference: maskOnly ?? null,
      harness_compiled: jarInfo?.compiled ?? null,
    });
  }
  return record(
    'imageEditsDryRun',
    'PASS',
    `explicit edits dry-run ${edit.route} (model ${result.image_edit_dry_run_model}); body.images/mask_asset_id/markup_asset_id carry local reference paths with 3 upload slots; mask-without-reference rejected E_ARGUMENT`,
    {
      edit_dry_run: {
        model: result.image_edit_dry_run_model ?? null,
        route: edit.route,
        uploads: edit.uploads.length,
        body: edit.body,
      },
      mask_without_reference: maskOnly,
      harness_compiled: jarInfo?.compiled ?? null,
    },
  );
}

async function checkSignedUploadLoopback(scratchDir) {
  const catalogRel = ['app/src/main/assets/studio/models.json', 'web/studio/models.json']
    .find((rel) => fs.existsSync(path.join(root, rel)));
  if (!catalogRel) {
    return record('signedUploadLoopback', 'FAIL', 'bundled catalog app/src/main/assets/studio/models.json / web/studio/models.json missing');
  }
  let catalog;
  try {
    catalog = readJson(path.join(root, catalogRel));
  } catch (error) {
    return record('signedUploadLoopback', 'FAIL', `cannot parse ${catalogRel}: ${error.message}`);
  }
  let jarInfo;
  try {
    jarInfo = ensureHarnessJar(scratchDir);
  } catch (error) {
    return record('signedUploadLoopback', 'FAIL', error.message);
  }
  const runDir = path.join(scratchDir, 'amr-upload-loopback');
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(runDir, { recursive: true });
  const referencePath = prepareReferencePng(runDir, 'reference-small-rgba.png');
  if (!referencePath) {
    return record('signedUploadLoopback', 'FAIL', 'reference PNG fixture missing (fixtures/image/small-rgba.png or app/src/main/assets/rosebuttonxxt/sample.png)');
  }
  const referenceBytes = fs.readFileSync(referencePath);
  const referenceSha = sha256(referenceBytes);
  const resultPath = path.join(runDir, 'result.json');
  const mock = await startUploadMockServer(toLiveCatalog(catalog));
  let harnessResult = null;
  try {
    const baseUrl = `http://127.0.0.1:${mock.port}/api/v1/media`;
    harnessResult = await runHarnessAsync(jarInfo, ['upload', path.join(root, catalogRel), runDir, baseUrl, resultPath, referencePath]);
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
  }
  if (harnessResult.timedOut || harnessResult.code !== 0) {
    return record('signedUploadLoopback', 'FAIL', `host media upload harness failed (exit ${harnessResult.code ?? harnessResult.error ?? harnessResult.signal}): ${clip(harnessResult.stderr || harnessResult.stdout, 1500)}`, {
      command: harnessResult.command,
      harness_compiled: jarInfo.compiled,
    });
  }
  let result;
  try {
    result = readJson(resultPath);
  } catch (error) {
    return record('signedUploadLoopback', 'FAIL', `harness produced no parseable result: ${error.message}`, { stderr: clip(harnessResult.stderr, 1000) });
  }
  const failures = [];
  if (result.settings?.ok !== true || result.settings?.openDesign?.hasApiKey !== true) failures.push('settings did not accept loopback baseUrl + fake key');
  if (result.upload_submit?.ok !== true) failures.push(`upload_submit=${JSON.stringify(result.upload_submit)}`);
  else {
    if (result.upload_submit.task_id !== 'img-edit-task') failures.push(`upload_submit.task_id=${result.upload_submit.task_id}`);
    if (result.upload_submit.kind !== 'image') failures.push(`upload_submit.kind=${result.upload_submit.kind}`);
  }
  const requests = mock.state.requests;
  const expectedOrder = [
    ['GET', '/api/v1/media/models'],
    ['POST', '/api/v1/media/uploads'],
    ['PUT', '/upload/asset-upload-1'],
    ['POST', '/api/v1/media/uploads/asset-upload-1/commit'],
    ['POST', '/api/v1/media/images/edits'],
  ];
  if (requests.length !== expectedOrder.length) {
    failures.push(`upload loopback requests=${requests.length} (expected ${expectedOrder.length}: create, PUT, commit, edit submit)`);
  }
  expectedOrder.forEach(([method, requestPath], index) => {
    const entry = requests[index];
    if (!entry) {
      failures.push(`missing request #${index + 1}: ${method} ${requestPath}`);
      return;
    }
    if (entry.method !== method || entry.path !== requestPath) {
      failures.push(`request #${index + 1}=${entry.method} ${entry.path} (expected ${method} ${requestPath})`);
    }
  });
  const create = requests[1];
  const put = requests[2];
  const commit = requests[3];
  const submit = requests[4];
  if (create) {
    if (create.auth !== true) failures.push('upload create missing Bearer auth');
    if (!isPlainObject(create.body_json)) failures.push('upload create body missing/invalid JSON');
    else {
      if (create.body_json.mime_type !== 'image/png') failures.push(`upload create mime_type=${create.body_json.mime_type}`);
      if (create.body_json.size_bytes !== referenceBytes.length) failures.push(`upload create size_bytes=${create.body_json.size_bytes} (expected ${referenceBytes.length})`);
    }
  }
  if (put) {
    if (put.has_authorization !== false) failures.push('signed PUT carried an Authorization header');
    if (put.auth !== false) failures.push('signed PUT carried Bearer Authorization');
    if (put.idempotency_key !== null) failures.push(`signed PUT carried Idempotency-Key=${put.idempotency_key}`);
    if (put.query !== '?sig=test') failures.push(`signed PUT query=${put.query} (expected ?sig=test)`);
    if (put.content_type !== 'image/png') failures.push(`signed PUT Content-Type=${put.content_type}`);
    if (put.body_bytes !== referenceBytes.length) failures.push(`signed PUT bytes=${put.body_bytes} (expected ${referenceBytes.length})`);
    if (put.body_sha256 !== referenceSha) failures.push(`signed PUT sha256=${put.body_sha256} (expected ${referenceSha})`);
  }
  if (commit) {
    if (commit.auth !== true) failures.push('upload commit missing Bearer auth');
  }
  if (submit) {
    if (submit.auth !== true) failures.push('edit submit missing Bearer auth');
    if (!submit.idempotency_key) failures.push('edit submit missing Idempotency-Key');
    const body = submit.body_json;
    if (!isPlainObject(body)) {
      failures.push('edit submit body missing/invalid JSON');
    } else {
      const images = Array.isArray(body.images) ? body.images : null;
      if (!images || !sameArray(images, ['asset-upload-1'])) failures.push(`edit submit body.images=${JSON.stringify(body.images)} (expected ["asset-upload-1"])`);
      if (JSON.stringify(body).includes('$upload:')) failures.push('edit submit body still contains $upload placeholder');
    }
  }
  const postKeys = [create, commit, submit].map((entry) => entry?.idempotency_key).filter(Boolean);
  if (new Set(postKeys).size !== postKeys.length) failures.push('upload POST Idempotency-Key reused');
  const ledger = Array.isArray(result.ledger_after?.ledger) ? result.ledger_after.ledger : [];
  if (ledger.length !== 1 || ledger[0].status !== 'submitted' || ledger[0].task_id !== 'img-edit-task') {
    failures.push(`upload ledger=${JSON.stringify(result.ledger_after)}`);
  } else if (submit && ledger[0].idempotency_key !== submit.idempotency_key) {
    failures.push('upload ledger idempotency_key != edit submit header');
  }
  if (JSON.stringify(result).includes('sk-test-host-verify')) failures.push('fake API key echoed into harness result');
  if (JSON.stringify(requests).includes('sk-test-host-verify')) failures.push('fake API key echoed into upload requests');

  if (failures.length) {
    return record('signedUploadLoopback', 'FAIL', failures.slice(0, 8).join(' | '), {
      failures,
      requests,
      upload_submit: result.upload_submit ?? null,
      ledger_after: result.ledger_after ?? null,
      harness_compiled: jarInfo.compiled,
      harness_command: harnessResult.command,
    });
  }
  return record(
    'signedUploadLoopback',
    'PASS',
    'upload create/commit/edit-submit authenticated (submit carries Idempotency-Key); signed PUT has no Authorization/Idempotency-Key and bytes/sha256 match; submit body.images=[asset-upload-1] (no $upload placeholder); task=img-edit-task',
    {
      upload_flow: {
        create: { path: create.path, auth: create.auth, idempotency_key_present: Boolean(create.idempotency_key) },
        put: { path: put.path, query: put.query, auth: put.auth, idempotency_key: put.idempotency_key, bytes: put.body_bytes, sha256: put.body_sha256 },
        commit: { path: commit.path, auth: commit.auth, idempotency_key_present: Boolean(commit.idempotency_key) },
        submit: { path: submit.path, auth: submit.auth, idempotency_key_present: Boolean(submit.idempotency_key), body: submit.body_json },
      },
      upload_submit: result.upload_submit,
      ledger_after: result.ledger_after,
      harness_compiled: jarInfo.compiled,
      harness_cache_key: jarInfo.key,
    },
  );
}

// ---------------------------------------------------------------------------
// 3. Portable verify vs host media verify parity on small real fixtures
// ---------------------------------------------------------------------------

function generateMediaFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cases = [
    {
      file: 'clip-ok.mp4',
      ffmpeg: [
        '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=10:d=0.4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '2',
        '-shortest', '-movflags', '+faststart',
      ],
    },
    {
      file: 'clip-bad-pixfmt.mp4',
      ffmpeg: [
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10:d=0.4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p',
        '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '2',
        '-shortest', '-movflags', '+faststart',
      ],
    },
    {
      file: 'clip-bad-codec.mp4',
      ffmpeg: [
        '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=10:d=0.4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
        '-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '2',
        '-shortest', '-movflags', '+faststart',
      ],
    },
    {
      file: 'audio-ok.wav',
      ffmpeg: ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=0.4', '-c:a', 'pcm_s24le', '-ar', '44100', '-ac', '2'],
    },
    {
      file: 'audio-bad.wav',
      ffmpeg: ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000:duration=0.4', '-c:a', 'pcm_s16le', '-ar', '8000', '-ac', '1'],
    },
  ];
  for (const item of cases) {
    const out = path.join(dir, item.file);
    fs.rmSync(out, { force: true });
    const res = run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...item.ffmpeg, out], {
      cwd: dir,
      timeoutMs: 60_000,
    });
    if (res.timedOut || res.code !== 0 || !fs.existsSync(out)) {
      throw new Error(`ffmpeg failed for ${item.file}: ${clip(res.stderr || res.stdout, 600)}`);
    }
  }
  return ['clip-ok.mp4', 'clip-bad-pixfmt.mp4', 'clip-bad-codec.mp4', 'audio-ok.wav', 'audio-bad.wav'];
}

function checkMediaParity(scratchDir) {
  const ytSrc = path.join(ytchanDir, 'src');
  if (!fs.existsSync(ytSrc)) {
    return record('mediaParity', 'SKIP', `ytchan checkout missing at ${ytchanDir} (host media verify oracle unavailable)`);
  }
  for (const tool of ['ffmpeg', 'ffprobe', 'python3']) {
    const probe = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
    if (probe.status !== 0) {
      return record('mediaParity', 'SKIP', `${tool} not found on PATH (cannot build/verify small media fixtures)`);
    }
  }
  let jarInfo;
  try {
    jarInfo = ensureHarnessJar(scratchDir);
  } catch (error) {
    return record('mediaParity', 'FAIL', error.message);
  }
  const fixtureDir = path.join(scratchDir, 'parity-fixtures');
  let fixtureFiles;
  try {
    fixtureFiles = generateMediaFixtures(fixtureDir);
  } catch (error) {
    return record('mediaParity', 'FAIL', error.message);
  }
  const caseSpecs = [
    { name: 'youtube-clip-ok', file: 'clip-ok.mp4', platform: 'youtube', role: 'clip' },
    { name: 'tiktok-clip-ok', file: 'clip-ok.mp4', platform: 'tiktok', role: 'clip' },
    { name: 'x-clip-ok', file: 'clip-ok.mp4', platform: 'x', role: 'clip' },
    { name: 'youtube-clip-bad-pixfmt', file: 'clip-bad-pixfmt.mp4', platform: 'youtube', role: 'clip' },
    { name: 'youtube-clip-bad-codec', file: 'clip-bad-codec.mp4', platform: 'youtube', role: 'clip' },
    { name: 'spotify-audio-ok', file: 'audio-ok.wav', platform: 'spotify', role: 'audio' },
    { name: 'spotify-audio-bad', file: 'audio-bad.wav', platform: 'spotify', role: 'audio' },
  ];
  const pythonEnv = { PYTHONPATH: ytSrc, PYTHONDONTWRITEBYTECODE: '1' };
  const hostVerdicts = [];
  const parityInputs = [];
  const failures = [];
  for (const spec of caseSpecs) {
    const file = path.join(fixtureDir, spec.file);
    const probeRes = run('python3', ['-m', 'trndsttr_media', 'probe', file, '--json'], {
      cwd: root,
      env: pythonEnv,
      timeoutMs: 60_000,
    });
    if (probeRes.timedOut || probeRes.code !== 0) {
      failures.push(`${spec.name}: media probe failed: ${clip(probeRes.stderr || probeRes.stdout, 400)}`);
      continue;
    }
    let probe;
    try {
      probe = JSON.parse(probeRes.stdout);
    } catch (error) {
      failures.push(`${spec.name}: probe JSON invalid: ${error.message}`);
      continue;
    }
    const verifyRes = run('python3', ['-m', 'trndsttr_media', 'verify', file, '--platform', spec.platform, '--json'], {
      cwd: root,
      env: pythonEnv,
      timeoutMs: 60_000,
    });
    let hostVerdict;
    try {
      hostVerdict = JSON.parse(verifyRes.stdout);
    } catch (error) {
      failures.push(`${spec.name}: host media verify JSON invalid (exit ${verifyRes.code}): ${clip(verifyRes.stderr || verifyRes.stdout, 400)}`);
      continue;
    }
    if (hostVerdict.kind !== 'media-verify' || hostVerdict.platform !== spec.platform || !Array.isArray(hostVerdict.checks)) {
      failures.push(`${spec.name}: unexpected host media verify shape`);
      continue;
    }
    hostVerdicts.push({ spec, hostVerdict });
    parityInputs.push({ name: spec.name, platform: spec.platform, role: spec.role, probe });
  }
  if (failures.length) {
    return record('mediaParity', 'FAIL', failures.slice(0, 5).join(' | '), { failures, fixtures: fixtureFiles });
  }
  const inputPath = path.join(fixtureDir, 'parity-input.json');
  const outputPath = path.join(fixtureDir, 'parity-output.json');
  fs.writeFileSync(inputPath, `${JSON.stringify(parityInputs)}\n`);
  const harness = runHarness(jarInfo, ['parity', path.join(root, 'web/direction/platforms.json'), inputPath, outputPath]);
  if (harness.timedOut || harness.code !== 0) {
    return record('mediaParity', 'FAIL', `portable verify harness failed (exit ${harness.code ?? harness.error ?? harness.signal}): ${clip(harness.stderr || harness.stdout, 1200)}`, {
      command: harness.command,
    });
  }
  let portableResults;
  try {
    portableResults = readJson(outputPath);
  } catch (error) {
    return record('mediaParity', 'FAIL', `portable verify output missing: ${error.message}`);
  }
  const portableByName = new Map(portableResults.map((r) => [r.name, r]));
  const pairs = [
    ['video_stream', 'video_stream'],
    ['audio_stream', 'audio_stream'],
    ['container', 'container'],
    ['video_codec', 'video_codec'],
    ['pix_fmt', 'pix_fmt'],
    ['audio_codec', 'audio_codec'],
    ['channels', 'channels'],
    ['max_bytes', 'max_bytes'],
    ['max_duration', 'max_duration_seconds'],
  ];
  let totalOverlap = 0;
  const caseResults = [];
  for (const { spec, hostVerdict } of hostVerdicts) {
    const portable = portableByName.get(spec.name);
    if (!portable) {
      failures.push(`${spec.name}: portable verdict missing`);
      continue;
    }
    if (portable.portable !== true || portable.host_authoritative !== true) {
      failures.push(`${spec.name}: portable flags missing (${portable.portable}/${portable.host_authoritative})`);
    }
    const hostMap = new Map();
    for (const check of hostVerdict.checks) {
      const status = check.skipped ? 'skipped' : (check.ok ? 'pass' : 'fail');
      hostMap.set(check.name, status);
    }
    const portableMap = new Map((portable.checks || []).map((check) => [check.name, check.status]));
    const overlap = [];
    const mismatches = [];
    for (const [hostName, portableName] of pairs) {
      if (!hostMap.has(hostName) || !portableMap.has(portableName)) continue;
      const hostStatus = hostMap.get(hostName);
      const portableStatus = portableMap.get(portableName);
      overlap.push(`${hostName}:${hostStatus}`);
      if (hostStatus !== portableStatus) mismatches.push(`${hostName} host=${hostStatus} portable=${portableStatus}`);
    }
    totalOverlap += overlap.length;
    if (overlap.length < 4) failures.push(`${spec.name}: only ${overlap.length} overlapping checks`);
    if (mismatches.length) failures.push(`${spec.name}: ${mismatches.join(', ')}`);
    caseResults.push({
      name: spec.name,
      platform: spec.platform,
      role: spec.role,
      host_ok: hostVerdict.ok,
      portable_ok: portable.ok,
      overlap,
      mismatches,
    });
  }
  if (totalOverlap < 20) failures.push(`total overlapping checks=${totalOverlap} (expected >=20)`);
  if (failures.length) {
    return record('mediaParity', 'FAIL', failures.slice(0, 6).join(' | '), {
      failures,
      cases: caseResults,
      fixtures: fixtureFiles,
      catalog: 'web/direction/platforms.json',
    });
  }
  return record(
    'mediaParity',
    'PASS',
    `${caseResults.length} real fixtures, ${totalOverlap} overlapping checks match host media verify (dimensions/bytes/sample_rate portable-stricter extras excluded)`,
    {
      cases: caseResults,
      fixtures: fixtureFiles,
      catalog: 'web/direction/platforms.json',
      overlap_pairs: pairs,
      harness_compiled: jarInfo.compiled,
    },
  );
}

// ---------------------------------------------------------------------------

function writeEvidence() {
  const counts = {
    pass: checks.filter((c) => c.status === 'PASS').length,
    fail: checks.filter((c) => c.status === 'FAIL').length,
    skip: checks.filter((c) => c.status === 'SKIP').length,
  };
  const payload = {
    schema: SCHEMA,
    generated_at: new Date().toISOString(),
    root,
    ytchan_dir: ytchanDir,
    ok: counts.fail === 0,
    counts,
    checks,
  };
  try {
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(evidencePath, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`\nEvidence: ${evidencePath}`);
  } catch (error) {
    console.error(`failed to write evidence ${evidencePath}: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`RESULT: ${payload.ok ? 'PASS' : 'FAIL'} (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip)`);
  process.exitCode = payload.ok ? 0 : 1;
}

async function main() {
  try {
    parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`verify-direction-media: ${error.message}\n\n${usage()}`);
    process.exit(2);
  }
  const scratchDir = path.join(scratchBase, 'direction-media');
  fs.mkdirSync(scratchDir, { recursive: true });
  console.log(`rosebuttonapk direction/media verification (root: ${root})`);
  try {
    checkDirectionCatalog();
    const matrix = await checkMediaMockMatrix(scratchDir);
    checkImageEditsDryRun(matrix);
    await checkSignedUploadLoopback(scratchDir);
    checkMediaParity(scratchDir);
  } catch (error) {
    record('directionMediaUnexpectedError', 'FAIL', `${error.stack || error.message}`);
  }
  writeEvidence();
}

await main();

