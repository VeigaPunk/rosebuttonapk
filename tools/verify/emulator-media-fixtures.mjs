#!/usr/bin/env node
// Generate tiny real media fixtures + valid provenance sidecars for the isolated emulator gate.
// Uses host ffmpeg/ffprobe only; writes into --outdir (scratch), never repository sources.
//
// Output layout:
//   <outdir>/clip/video.mp4 + video.mp4.generation.json     (1920x1080 H.264 yuv420p + AAC, ~0.4s)
//   <outdir>/audio/audio.wav + audio.wav.generation.json    (44.1kHz 24-bit stereo PCM, ~0.4s)
//   <outdir>/summary.json

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opts = { outdir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--outdir') {
      opts.outdir = argv[++i];
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('usage: node tools/verify/emulator-media-fixtures.mjs --outdir <dir>');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${argv[i]}`);
    }
  }
  if (!opts.outdir) throw new Error('--outdir is required');
  return opts;
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (res.error || res.status !== 0) {
    throw new Error(`${cmd} failed (${res.status ?? res.error?.message}): ${(res.stderr || res.stdout || '').trim().slice(0, 800)}`);
  }
  return res.stdout || '';
}

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function probe(file) {
  const out = run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  const raw = JSON.parse(out);
  const video = (raw.streams || []).find((s) => s.codec_type === 'video');
  const audio = (raw.streams || []).find((s) => s.codec_type === 'audio');
  const duration = Number(raw.format?.duration ?? video?.duration ?? audio?.duration);
  return {
    bytes: fs.statSync(file).size,
    sha256: sha256File(file),
    width: video ? Number(video.width) : null,
    height: video ? Number(video.height) : null,
    duration: Number.isFinite(duration) ? Number(duration.toFixed(3)) : null,
    videoCodec: video?.codec_name ?? null,
    pixFmt: video?.pix_fmt ?? null,
    audioCodec: audio?.codec_name ?? null,
    sampleRate: audio ? Number(audio.sample_rate) : null,
    channels: audio ? Number(audio.channels) : null,
  };
}

function sidecar({ kind, role, platform, model, fileName, prompt, info }) {
  return {
    schema_version: 1,
    kind,
    role,
    platform,
    provider: 'amr',
    model,
    request: {
      prompt,
      negative_prompt: null,
      width: info.width,
      height: info.height,
      duration_seconds: info.duration,
      seed: null,
      references: [],
    },
    provider_task_id: null,
    output: {
      name: fileName,
      sha256: info.sha256,
      bytes: info.bytes,
      width: info.width,
      height: info.height,
      duration_seconds: info.duration,
      postprocess: [],
    },
    synthetic: true,
    started_at: '2026-12-18T00:00:00Z',
    finished_at: '2026-12-18T00:00:01Z',
    evidence: 'empirically_tested',
    opdomp: { tool: 'rosebuttonapk', transport: 'native' },
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outdir = path.resolve(opts.outdir);
  fs.rmSync(outdir, { recursive: true, force: true });
  const clipDir = path.join(outdir, 'clip');
  const audioDir = path.join(outdir, 'audio');
  fs.mkdirSync(clipDir, { recursive: true });
  fs.mkdirSync(audioDir, { recursive: true });

  const clipFile = path.join(clipDir, 'video.mp4');
  run('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=1920x1080:r=10:d=0.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '2',
    '-shortest', '-movflags', '+faststart', clipFile,
  ]);
  const clipInfo = probe(clipFile);
  fs.writeFileSync(
    `${clipFile}.generation.json`,
    `${JSON.stringify(sidecar({
      kind: 'video',
      role: 'clip',
      platform: 'youtube',
      model: 'happywan',
      fileName: 'video.mp4',
      prompt: 'e2e emulator clip fixture',
      info: clipInfo,
    }), null, 2)}\n`,
  );

  const audioFile = path.join(audioDir, 'audio.wav');
  run('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=0.4',
    '-c:a', 'pcm_s24le', '-ar', '44100', '-ac', '2', audioFile,
  ]);
  const audioInfo = probe(audioFile);
  fs.writeFileSync(
    `${audioFile}.generation.json`,
    `${JSON.stringify(sidecar({
      kind: 'audio',
      role: 'audio',
      platform: 'spotify',
      model: 'elevenlabs-music-v2',
      fileName: 'audio.wav',
      prompt: 'e2e emulator audio fixture',
      info: audioInfo,
    }), null, 2)}\n`,
  );

  const summary = {
    schema: 'rosebutton.verify.emulator-media-fixtures.v1',
    clip: { id: 'e2eclip', dir: clipDir, file: clipFile, ...clipInfo },
    audio: { id: 'e2eaudio', dir: audioDir, file: audioFile, ...audioInfo },
  };
  fs.writeFileSync(path.join(outdir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary));
}

try {
  main();
} catch (error) {
  console.error(`emulator-media-fixtures: ${error?.message || error}`);
  process.exit(1);
}
