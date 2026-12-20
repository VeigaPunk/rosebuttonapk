#!/usr/bin/env node
// Host self-improvement driver (Node 24, zero npm deps).
//
// Runs real benchmarks against the synced rosebuttonxxt color core plus the committed sample.png
// pixel fixture. Candidate color code executes in an isolated worker (bwrap when usable, else a
// separate child process; --require-isolation makes bwrap mandatory). The parent owns the nonce,
// guard goldens, per-block output fingerprints, the monotonic clock and the metric line. Any guard
// failure, tamper, stray worker output or timeout fails closed with a nonzero exit code.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

import {
  ENGINE_VERSION,
  listStrategies,
  runSelfImprove,
  adversarialSelfTest,
} from "../../web/self-improve/engine.mjs";
import {
  canonicalJSON,
  sha256Hex,
  requireColorApi,
  runColorGuardPass,
  digestColorRecords,
  checkNotationCoverage,
  EXPECTED_NOTATIONS,
  runColorBlock,
  runPixelBlock,
  createBaselinePixelSampler,
  createCachedPixelSampler,
  createSlicePixelSampler,
  createSextetPixelSampler,
  createBaselineCoverGridSampler,
  createCoverGridSampler,
  createBaselinePaletteSampler,
  createPaletteSampler,
  computeCoverGridBytes,
  computePaletteBytes,
  validateCoverGrid,
  validatePalette,
  runCoverBlock,
  runPaletteBlock,
} from "./protocol.mjs";
import { decodePngBytes } from "./png.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const DEFAULT_COLOR = path.join(REPO_ROOT, "app", "src", "main", "assets", "rosebuttonxxt", "src", "color", "index.js");
const DEFAULT_PNG = path.join(REPO_ROOT, "app", "src", "main", "assets", "rosebuttonxxt", "sample.png");
const CORPUS_PATH = path.join(HERE, "fixtures", "color-guard-corpus.json");
const COLOR_GOLDEN_PATH = path.join(HERE, "fixtures", "color-golden.json");
const SAMPLE_GOLDEN_PATH = path.join(HERE, "fixtures", "sample-golden.json");
const BUILTIN_CANDIDATE = path.join(HERE, "candidates", "good-memo.mjs");
const CANDIDATES_DIR = path.join(HERE, "candidates");

export const EXIT_OK = 0;
export const EXIT_GUARD = 1;
export const EXIT_TIMEOUT = 2;
export const EXIT_ISOLATION = 3;
export const EXIT_USAGE = 4;

export const NOISE_MARGIN = 0.05;
export const MAX_ITERATIONS = 256;
export const DEFAULT_ITERATIONS = 24;
export const MAX_HISTORY = 64;
const MAX_FRAME_BYTES = 1 << 20;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_CANDIDATE_BYTES = 64 * 1024;
const MAX_MSG = 180;

export class DriverError extends Error {
  constructor(code, message, exitCode = EXIT_GUARD) {
    super(message);
    this.name = "DriverError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

function bound(text, limit = MAX_MSG) {
  const value = String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function nowMs() {
  return performance.now();
}

function hrtimeMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

export function validateDuration(value, label = "duration") {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new DriverError("E_METRIC", `${label} is non-finite`, EXIT_GUARD);
  if (Object.is(value, -0)) throw new DriverError("E_METRIC", `${label} is negative zero`, EXIT_GUARD);
  if (value < 0) throw new DriverError("E_METRIC", `${label} is negative`, EXIT_GUARD);
  if (value === 0) throw new DriverError("E_METRIC", `${label} is zero`, EXIT_GUARD);
  return value;
}

export function validateMetric(label, value) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new DriverError("E_METRIC", `${label} is non-finite`, EXIT_GUARD);
  if (Object.is(value, -0)) throw new DriverError("E_METRIC", `${label} is negative zero`, EXIT_GUARD);
  if (value <= 0) throw new DriverError("E_METRIC", `${label} must be positive`, EXIT_GUARD);
  return value;
}

export function median(samples) {
  if (!Array.isArray(samples) || samples.length === 0) throw new DriverError("E_METRIC", "no timing samples", EXIT_GUARD);
  for (const sample of samples) validateDuration(sample, "timing sample");
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const value = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return validateDuration(value, "median duration");
}

function readJson(filePath, label) {
  let text;
  try { text = fs.readFileSync(filePath, "utf8"); } catch (error) {
    throw new DriverError("E_FIXTURE", `${label} unreadable: ${bound(error?.message ?? error)}`, EXIT_USAGE);
  }
  try { return JSON.parse(text); } catch (error) {
    throw new DriverError("E_FIXTURE", `${label} is not valid JSON: ${bound(error?.message ?? error)}`, EXIT_USAGE);
  }
}

function parseIntegerArg(value, name, min, max) {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) {
    throw new DriverError("E_ARGUMENT", `${name} must be an integer ${min}..${max}`, EXIT_USAGE);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new DriverError("E_ARGUMENT", `${name} must be an integer ${min}..${max}`, EXIT_USAGE);
  }
  return number;
}

export function parseArgs(argv) {
  const options = {
    colorPath: DEFAULT_COLOR,
    pngPath: DEFAULT_PNG,
    candidate: null,
    selftest: false,
    outDir: null,
    rounds: null,
    iterations: DEFAULT_ITERATIONS,
    timeoutMs: 5000,
    requireIsolation: false,
    noBwrap: false,
    noPixel: false,
    extended: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      if (i + 1 >= argv.length) throw new DriverError("E_ARGUMENT", `${arg} requires a value`, EXIT_USAGE);
      i += 1;
      return argv[i];
    };
    if (arg === "--color") options.colorPath = path.resolve(take());
    else if (arg === "--png") options.pngPath = path.resolve(take());
    else if (arg === "--candidate") options.candidate = path.resolve(take());
    else if (arg === "--selftest") options.selftest = true;
    else if (arg === "--out") options.outDir = path.resolve(take());
    else if (arg === "--rounds") options.rounds = parseIntegerArg(take(), "--rounds", 1, 6);
    else if (arg === "--iterations") options.iterations = parseIntegerArg(take(), "--iterations", 1, MAX_ITERATIONS);
    else if (arg === "--timeout") options.timeoutMs = parseIntegerArg(take(), "--timeout", 50, 600000);
    else if (arg === "--require-isolation") options.requireIsolation = true;
    else if (arg === "--no-bwrap") options.noBwrap = true;
    else if (arg === "--no-pixel") options.noPixel = true;
    else if (arg === "--extended") options.extended = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new DriverError("E_ARGUMENT", `unknown argument ${arg}`, EXIT_USAGE);
  }
  const maxRounds = options.extended ? 6 : 4;
  if (options.rounds !== null && options.rounds > maxRounds) {
    throw new DriverError("E_ARGUMENT", `--rounds must be an integer 1..${maxRounds}${options.extended ? "" : " (use --extended for up to 6)"}`, EXIT_USAGE);
  }
  if (!options.help && options.outDir === null) {
    throw new DriverError("E_ARGUMENT", "--out is required; refusing to write into the repository", EXIT_USAGE);
  }
  return options;
}

// ---------------------------------------------------------------- isolation

function nodeInstallRoot() {
  const real = fs.realpathSync(process.execPath);
  const dir = path.dirname(real);
  if (path.basename(dir) === "bin") return { nodePath: real, root: path.dirname(dir) };
  return { nodePath: real, root: path.dirname(dir) };
}

export function findBwrap() {
  const candidates = [process.env.BWRAP_PATH, "/usr/bin/bwrap", "/bin/bwrap"].filter(Boolean);
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

function bwrapBaseArgs(nodeRoot) {
  const args = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--clearenv",
    "--ro-bind", "/usr", "/usr",
    "--ro-bind", "/lib", "/lib",
    "--ro-bind", "/lib64", "/lib64",
  ];
  if (fs.existsSync("/bin")) args.push("--ro-bind", "/bin", "/bin");
  if (nodeRoot !== "/usr") args.push("--ro-bind", nodeRoot, "/node");
  args.push("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp");
  return args;
}

function bwrapNodePath(nodeRoot) {
  return nodeRoot === "/usr" ? "/usr/bin/node" : "/node/bin/node";
}

export function probeBwrap(bwrapPath, nodeRoot) {
  if (!bwrapPath) return false;
  const nodePath = bwrapNodePath(nodeRoot);
  const args = [...bwrapBaseArgs(nodeRoot), "--", nodePath, "-e", 'process.stdout.write("ok")'];
  const result = spawnSync(bwrapPath, args, { encoding: "utf8", timeout: 4000 });
  return result.status === 0 && result.stdout === "ok";
}

export function resolveIsolation(options) {
  const { nodePath, root } = nodeInstallRoot();
  if (options.noBwrap) {
    if (options.requireIsolation) throw new DriverError("E_ISOLATION", "bwrap isolation required but disabled by --no-bwrap", EXIT_ISOLATION);
    return { mode: "child-process", nodePath, nodeRoot: root, bwrapPath: null };
  }
  const bwrapPath = findBwrap();
  const usable = bwrapPath ? probeBwrap(bwrapPath, root) : false;
  if (usable) return { mode: "bwrap", nodePath, nodeRoot: root, bwrapPath };
  if (options.requireIsolation) {
    throw new DriverError("E_ISOLATION", "bwrap is unavailable or failed its capability probe", EXIT_ISOLATION);
  }
  return { mode: "child-process", nodePath, nodeRoot: root, bwrapPath: null };
}

// ---------------------------------------------------------------- sandboxed worker client

function copyColorTree(sourceIndex, sandboxDir) {
  const sourceDir = path.dirname(sourceIndex);
  const targetDir = path.join(sandboxDir, "work", "color");
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true });
  if (!fs.existsSync(path.join(targetDir, "index.js"))) {
    throw new DriverError("E_FIXTURE", "color core directory has no index.js", EXIT_USAGE);
  }
}

export function prepareSandbox({ sandboxDir, colorPath, candidatePath }) {
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.copyFileSync(path.join(HERE, "worker.mjs"), path.join(sandboxDir, "worker.mjs"));
  fs.copyFileSync(path.join(HERE, "protocol.mjs"), path.join(sandboxDir, "protocol.mjs"));
  fs.copyFileSync(path.join(HERE, "primitives.mjs"), path.join(sandboxDir, "primitives.mjs"));
  copyColorTree(colorPath, sandboxDir);
  let candidateBytes;
  if (candidatePath) {
    let stat;
    try { stat = fs.lstatSync(candidatePath); } catch (error) {
      throw new DriverError("E_FIXTURE", `candidate file unavailable: ${bound(error?.message ?? error)}`, EXIT_USAGE);
    }
    if (stat.isSymbolicLink() || !stat.isFile()) throw new DriverError("E_FIXTURE", "candidate must be a regular file, not a symlink", EXIT_USAGE);
    if (stat.size > MAX_CANDIDATE_BYTES) throw new DriverError("E_FIXTURE", "candidate exceeds 64 KiB cap", EXIT_USAGE);
    candidateBytes = fs.readFileSync(candidatePath);
  } else {
    candidateBytes = fs.readFileSync(BUILTIN_CANDIDATE);
  }
  fs.writeFileSync(path.join(sandboxDir, "candidate.mjs"), candidateBytes);
}

class WorkerClient {
  constructor({ isolation, sandboxDir, timeoutMs }) {
    this.isolation = isolation;
    this.sandboxDir = sandboxDir;
    this.timeoutMs = timeoutMs;
    this.nonce = crypto.randomBytes(16).toString("hex");
    this.frames = [];
    this.waiters = [];
    this.pending = Buffer.alloc(0);
    this.failure = null;
    this.stderrBytes = 0;
    this.stderrTail = "";
    this.closed = false;
    this.exitInfo = null;

    let command, args, cwd, env;
    if (isolation.mode === "bwrap") {
      command = isolation.bwrapPath;
      args = [
        ...bwrapBaseArgs(isolation.nodeRoot),
        "--ro-bind", sandboxDir, "/work",
        "--chdir", "/work",
        "--",
        bwrapNodePath(isolation.nodeRoot),
        "--max-old-space-size=256",
        "/work/worker.mjs",
      ];
      cwd = undefined;
      env = {};
    } else {
      command = isolation.nodePath;
      args = ["--max-old-space-size=256", path.join(sandboxDir, "worker.mjs")];
      cwd = sandboxDir;
      env = { PATH: "", NODE_NO_WARNINGS: "1" };
    }
    this.child = spawn(command, args, {
      cwd,
      env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderrBytes += chunk.length;
      const remaining = MAX_STDERR_BYTES - this.stderrTail.length;
      if (remaining > 0) this.stderrTail += chunk.toString("utf8").slice(0, remaining);
    });
    this.child.stdin.on("error", (error) => {
      this.fail(new DriverError("E_TAMPER", `worker stdin failed: ${bound(error?.message ?? error)}`, EXIT_GUARD));
    });
    this.child.on("error", (error) => {
      this.fail(new DriverError("E_TAMPER", `worker spawn failed: ${bound(error?.message ?? error)}`, EXIT_GUARD));
    });
    this.child.on("close", (code, signal) => {
      this.closed = true;
      this.exitInfo = { code, signal };
      if (this.failure) return;
      if (code !== 0) {
        this.fail(new DriverError("E_TAMPER", `worker exited unexpectedly (code=${code}, signal=${signal})`, EXIT_GUARD));
      } else if (this.waiters.length > 0) {
        this.fail(new DriverError("E_TAMPER", "worker exited before answering a pending request", EXIT_GUARD));
      }
    });
  }

  fail(error) {
    if (this.failure) return;
    this.failure = error;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  onStdout(chunk) {
    if (this.failure) return;
    this.pending = Buffer.concat([this.pending, chunk]);
    if (this.pending.length > MAX_FRAME_BYTES) {
      this.fail(new DriverError("E_TAMPER", "worker stdout frame exceeds cap", EXIT_GUARD));
      this.kill();
      return;
    }
    for (;;) {
      const newline = this.pending.indexOf(10);
      if (newline < 0) break;
      const line = this.pending.subarray(0, newline).toString("utf8");
      this.pending = this.pending.subarray(newline + 1);
      const prefix = `${this.nonce}:`;
      if (!line.startsWith(prefix)) {
        this.fail(new DriverError("E_TAMPER", "stray non-protocol output from worker", EXIT_GUARD));
        this.kill();
        return;
      }
      let frame;
      try { frame = JSON.parse(line.slice(prefix.length)); } catch {
        this.fail(new DriverError("E_TAMPER", "malformed worker protocol frame", EXIT_GUARD));
        this.kill();
        return;
      }
      if (!frame || typeof frame !== "object" || typeof frame.type !== "string") {
        this.fail(new DriverError("E_TAMPER", "worker frame missing type", EXIT_GUARD));
        this.kill();
        return;
      }
      if (this.waiters.length > 0) {
        const waiter = this.waiters.shift();
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
      } else {
        this.frames.push(frame);
      }
    }
  }

  send(payload) {
    if (this.failure) throw this.failure;
    const line = `${JSON.stringify(payload)}\n`;
    try {
      this.child.stdin.write(line);
    } catch (error) {
      throw new DriverError("E_TAMPER", `worker write failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
    }
  }

  nextFrame(label, timeoutMs = this.timeoutMs) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.frames.length > 0) return Promise.resolve(this.frames.shift());
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        const error = new DriverError("E_TIMEOUT", `worker timeout waiting for ${label}`, EXIT_TIMEOUT);
        this.fail(error);
        this.kill();
        reject(error);
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async init() {
    this.send({
      cmd: "init",
      nonce: this.nonce,
      colorPath: "./work/color/index.js",
      candidatePath: "./candidate.mjs",
    });
    const frame = await this.nextFrame("init");
    if (frame.type !== "init") throw new DriverError("E_TAMPER", `expected init frame, got ${bound(frame.type)}`, EXIT_GUARD);
    if (!frame.ok) throw new DriverError("E_TAMPER", `candidate init failed: ${bound(frame.error ?? "unknown")}`, EXIT_GUARD);
    if (this.frames.length > 0) throw new DriverError("E_TAMPER", "unexpected extra worker frame after init", EXIT_GUARD);
  }

  async guard(side, corpus) {
    this.send({ cmd: "guard", side, corpus });
    const frame = await this.nextFrame(`guard ${side}`);
    if (frame.type !== "guard" || frame.side !== side) {
      throw new DriverError("E_TAMPER", `unexpected guard frame for ${side}`, EXIT_GUARD);
    }
    if (this.frames.length > 0) throw new DriverError("E_TAMPER", "unexpected extra worker frame after guard", EXIT_GUARD);
    return frame;
  }

  async block(side, items, iterations, id, fresh = false) {
    this.send({ cmd: "block", side, items, iterations, id, fresh });
    const start = await this.nextFrame(`block start ${side}`);
    if (start.type !== "block-start" || start.side !== side || start.id !== id) {
      throw new DriverError("E_TAMPER", `unexpected block-start frame for ${side}`, EXIT_GUARD);
    }
    const t0 = hrtimeMs();
    this.send({ cmd: "go", side, id });
    const done = await this.nextFrame(`block done ${side}`);
    const t1 = hrtimeMs();
    if (done.type !== "block-done" || done.side !== side || done.id !== id) {
      throw new DriverError("E_TAMPER", `unexpected block-done frame for ${side}`, EXIT_GUARD);
    }
    if (!done.ok) {
      throw new DriverError("E_TAMPER", `${side} block failed: ${bound(done.error ?? "unknown")}`, EXIT_GUARD);
    }
    const duration = validateDuration(t1 - t0, `${side} block duration`);
    return { digest: done.digest, ms: duration };
  }

  kill() {
    try {
      if (this.child && !this.closed) {
        if (process.platform !== "win32" && this.child.pid) {
          try { process.kill(-this.child.pid, "SIGKILL"); } catch {}
        }
        try { this.child.kill("SIGKILL"); } catch {}
      }
    } catch {}
  }

  async close() {
    if (this.closed) {
      if (this.failure) throw this.failure;
      return;
    }
    try {
      if (!this.failure) this.send({ cmd: "quit" });
    } catch {}
    const closed = await new Promise((resolve) => {
      if (this.closed) { resolve(true); return; }
      const timer = setTimeout(() => resolve(false), 1000);
      this.child.once("close", () => { clearTimeout(timer); resolve(true); });
    });
    if (!closed) this.kill();
    if (this.failure) throw this.failure;
    if (this.pending.length > 0) throw new DriverError("E_TAMPER", "trailing worker stdout bytes", EXIT_GUARD);
    if (this.frames.length > 0) throw new DriverError("E_TAMPER", "unexpected trailing worker frame", EXIT_GUARD);
    if (this.exitInfo && this.exitInfo.code !== 0) {
      throw new DriverError("E_TAMPER", `worker exited with code ${this.exitInfo.code}`, EXIT_GUARD);
    }
  }
}

// ---------------------------------------------------------------- committed fixtures + guards

export function loadCommittedFixtures() {
  const corpus = readJson(CORPUS_PATH, "color-guard-corpus.json");
  if (!corpus || corpus.schema !== "rosebutton.selfimprove.color-corpus.v1" ||
      !Array.isArray(corpus.texts) || corpus.texts.some((t) => typeof t !== "string") ||
      !Array.isArray(corpus.rgba8) || corpus.rgba8.length === 0) {
    throw new DriverError("E_FIXTURE", "color-guard-corpus.json has an unexpected shape", EXIT_USAGE);
  }
  for (const entry of corpus.rgba8) {
    if (!Array.isArray(entry) || entry.length < 3 || entry.length > 4 || entry.some((v) => typeof v !== "number" || !Number.isFinite(v))) {
      throw new DriverError("E_FIXTURE", "color-guard-corpus.json rgba8 entries must be finite numbers", EXIT_USAGE);
    }
  }
  const colorGolden = readJson(COLOR_GOLDEN_PATH, "color-golden.json");
  if (!colorGolden || colorGolden.schema !== "rosebutton.selfimprove.golden.v1" ||
      typeof colorGolden.digest !== "string" || !/^[0-9a-f]{64}$/.test(colorGolden.digest) ||
      typeof colorGolden.corpusSha256 !== "string") {
    throw new DriverError("E_FIXTURE", "color-golden.json has an unexpected shape", EXIT_USAGE);
  }
  const corpusBytesHash = sha256Hex(fs.readFileSync(CORPUS_PATH));
  if (colorGolden.corpusSha256 !== corpusBytesHash) {
    throw new DriverError("E_FIXTURE", "color-golden.json corpusSha256 does not match color-guard-corpus.json", EXIT_GUARD);
  }
  const sampleGolden = readJson(SAMPLE_GOLDEN_PATH, "sample-golden.json");
  if (!sampleGolden || sampleGolden.schema !== "rosebutton.selfimprove.pixel-fixture.v1" ||
      typeof sampleGolden.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sampleGolden.sha256) ||
      !Number.isInteger(sampleGolden.width) || !Number.isInteger(sampleGolden.height) ||
      !Array.isArray(sampleGolden.points) || sampleGolden.points.length === 0 ||
      !Array.isArray(sampleGolden.invalid) || sampleGolden.invalid.length === 0) {
    throw new DriverError("E_FIXTURE", "sample-golden.json has an unexpected shape", EXIT_USAGE);
  }
  return { corpus, colorGolden, sampleGolden };
}

export async function loadColorCore(colorPath) {
  if (!fs.existsSync(colorPath)) throw new DriverError("E_FIXTURE", "color core index.js not found", EXIT_USAGE);
  let module;
  try {
    module = await import(pathToFileURL(colorPath).href);
  } catch (error) {
    throw new DriverError("E_FIXTURE", `color core import failed: ${bound(error?.message ?? error)}`, EXIT_USAGE);
  }
  const color = module.default && module.default.parseColor ? module.default : module;
  try { requireColorApi(color, "color core"); } catch (error) {
    throw new DriverError("E_FIXTURE", bound(error?.message ?? error), EXIT_USAGE);
  }
  return color;
}

export function computeParentGolden(color, corpus, committedGolden) {
  const pass = runColorGuardPass(color, corpus);
  if (pass.errors.length > 0) {
    throw new DriverError("E_BASELINE_GUARD", `baseline guard failed: ${pass.errors.slice(0, 4).join("; ")}`, EXIT_GUARD);
  }
  let digest;
  try { digest = digestColorRecords(pass.records); } catch (error) {
    throw new DriverError("E_BASELINE_GUARD", `baseline golden canonicalization failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  const coverage = checkNotationCoverage(pass.records);
  if (!coverage.ok) {
    const parts = [];
    if (coverage.missing.length > 0) parts.push(`missing ${coverage.missing.join(",")}`);
    if (coverage.extra.length > 0) parts.push(`unexpected ${coverage.extra.join(",")}`);
    throw new DriverError(
      "E_BASELINE_GUARD",
      `baseline notation coverage ${coverage.count}/${EXPECTED_NOTATIONS.length}: ${parts.join("; ")}`,
      EXIT_GUARD,
    );
  }
  if (committedGolden && digest !== committedGolden.digest) {
    throw new DriverError(
      "E_BASELINE_GUARD",
      `baseline color digest ${digest.slice(0, 16)}… does not match committed golden ${committedGolden.digest.slice(0, 16)}…`,
      EXIT_GUARD,
    );
  }
  const workloadTexts = [];
  for (const record of pass.records) {
    if (record.kind === "parse" && record.parsed && record.parsed.ok === true) workloadTexts.push(record.text);
    if (workloadTexts.length >= 8) break;
  }
  if (workloadTexts.length === 0) throw new DriverError("E_FIXTURE", "no parseable color in fixture corpus", EXIT_USAGE);
  return { digest, workloadTexts, pass };
}

function hashFileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function hashFileSha256Safe(filePath) {
  try { return hashFileSha256(filePath); } catch { return null; }
}

function hashDirectorySha256(directory) {
  const hash = crypto.createHash("sha256");
  const files = [];
  const walk = (current, prefix) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) files.push([rel, full]);
    }
  };
  walk(directory, "");
  files.sort((left, right) => left[0].localeCompare(right[0]));
  for (const [rel, full] of files) {
    const bytes = fs.readFileSync(full);
    hash.update(rel);
    hash.update("\0");
    hash.update(String(bytes.length));
    hash.update("\0");
    hash.update(bytes);
  }
  return hash.digest("hex");
}

function bwrapVersion(bwrapPath) {
  if (!bwrapPath) return null;
  const result = spawnSync(bwrapPath, ["--version"], { encoding: "utf8", timeout: 2000 });
  if (result.error || result.status !== 0) return null;
  return String(result.stdout || "").trim() || null;
}

export function buildPixelFixture(pngPath, sampleGolden) {
  if (!Array.isArray(sampleGolden.invalid) || sampleGolden.invalid.length === 0) {
    throw new DriverError("E_TAMPER", "committed pixel golden has no invalid-coordinate probes", EXIT_GUARD);
  }
  let fileBytes;
  try { fileBytes = fs.readFileSync(pngPath); } catch (error) {
    throw new DriverError("E_FIXTURE", `sample PNG unreadable: ${bound(error?.message ?? error)}`, EXIT_USAGE);
  }
  const fileSha = crypto.createHash("sha256").update(fileBytes).digest("hex");
  if (fileSha !== sampleGolden.sha256) {
    throw new DriverError("E_TAMPER", "sample PNG sha256 does not match committed sample-golden.json", EXIT_GUARD);
  }
  let decoded;
  try { decoded = decodePngBytes(new Uint8Array(fileBytes)); } catch (error) {
    throw new DriverError("E_FIXTURE", `sample PNG decode failed: ${bound(error?.message ?? error)}`, EXIT_USAGE);
  }
  if (decoded.width !== sampleGolden.width || decoded.height !== sampleGolden.height) {
    throw new DriverError("E_TAMPER", "sample PNG dimensions do not match committed golden", EXIT_GUARD);
  }
  const fixtures = sampleGolden.points.map((point, index) => {
    if (!Number.isInteger(point.x) || !Number.isInteger(point.y) || !Array.isArray(point.rgba) || point.rgba.length !== 4) {
      throw new DriverError("E_FIXTURE", `sample-golden points[${index}] is malformed`, EXIT_USAGE);
    }
    const offset = (point.y * decoded.width + point.x) * 4;
    const actual = [decoded.rgba[offset], decoded.rgba[offset + 1], decoded.rgba[offset + 2], decoded.rgba[offset + 3]];
    if (actual.join(",") !== point.rgba.join(",")) {
      throw new DriverError("E_TAMPER", `sample PNG pixel mismatch at (${point.x},${point.y})`, EXIT_GUARD);
    }
    return { x: point.x, y: point.y, rgba: point.rgba.slice() };
  });
  const invalid = sampleGolden.invalid.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new DriverError("E_FIXTURE", `sample-golden invalid[${index}] malformed`, EXIT_USAGE);
    return {
      x: "x" in entry ? entry.x : undefined,
      y: "y" in entry ? entry.y : undefined,
      expectedKind: entry.expectedKind ?? entry.kind ?? "invalid_coordinate",
    };
  });
  const fixture = {
    width: decoded.width,
    height: decoded.height,
    encodedRgba: Buffer.from(decoded.rgba).toString("base64"),
    points: fixtures,
    invalid,
  };
  return { fixture, sha256: fileSha, bytes: fileBytes.length };
}

export function guardPixelFixture(meta) {
  const fixture = meta.fixture;
  if (!Array.isArray(fixture.invalid) || fixture.invalid.length === 0) {
    throw new DriverError("E_GUARD", "pixel fixture has no invalid-coordinate probes", EXIT_GUARD);
  }
  const baseline = createBaselinePixelSampler(fixture);
  const cached = createCachedPixelSampler(fixture);
  let slice;
  try {
    slice = createSlicePixelSampler(fixture);
  } catch (error) {
    throw new DriverError("E_GUARD", `pixel slice sampler failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  let sextet;
  try {
    sextet = createSextetPixelSampler(fixture);
  } catch (error) {
    throw new DriverError("E_GUARD", `pixel sextet sampler failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  const errors = [];
  const records = [];
  for (const point of fixture.points) {
    let baseResult, cachedResult;
    try { baseResult = baseline.sample(point.x, point.y); } catch (error) {
      errors.push(`pixel baseline threw at (${point.x},${point.y}): ${bound(error?.message ?? error)}`); continue;
    }
    if (!baseResult.ok || baseResult.rgba.join(",") !== point.rgba.join(",")) {
      errors.push(`pixel baseline mismatch at (${point.x},${point.y})`);
    }
    try { cachedResult = cached.sample(point.x, point.y); } catch (error) {
      errors.push(`pixel cached threw at (${point.x},${point.y}): ${bound(error?.message ?? error)}`); continue;
    }
    if (canonicalJSON(cachedResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel cached result differs at (${point.x},${point.y})`);
    }
    if (cachedResult.ok) {
      cachedResult.rgba[0] = (cachedResult.rgba[0] + 1) % 256;
      const again = cached.sample(point.x, point.y);
      if (!again.ok || again.rgba.join(",") !== point.rgba.join(",")) {
        errors.push("pixel cached sampler returned mutated shared rgba");
      }
    }
    let sliceResult;
    try { sliceResult = slice.sample(point.x, point.y); } catch (error) {
      errors.push(`pixel slice threw at (${point.x},${point.y}): ${bound(error?.message ?? error)}`); continue;
    }
    if (canonicalJSON(sliceResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel slice result differs at (${point.x},${point.y})`);
    }
    if (sliceResult.ok) {
      sliceResult.rgba[0] = (sliceResult.rgba[0] + 1) % 256;
      const again = slice.sample(point.x, point.y);
      if (!again.ok || again.rgba.join(",") !== point.rgba.join(",")) {
        errors.push("pixel slice sampler returned mutated shared rgba");
      }
    }
    let sextetResult;
    try { sextetResult = sextet.sample(point.x, point.y); } catch (error) {
      errors.push(`pixel sextet threw at (${point.x},${point.y}): ${bound(error?.message ?? error)}`); continue;
    }
    if (canonicalJSON(sextetResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel sextet result differs at (${point.x},${point.y})`);
    }
    if (sextetResult.ok) {
      sextetResult.rgba[0] = (sextetResult.rgba[0] + 1) % 256;
      const again = sextet.sample(point.x, point.y);
      if (!again.ok || again.rgba.join(",") !== point.rgba.join(",")) {
        errors.push("pixel sextet sampler returned mutated shared rgba");
      }
    }
    records.push({ kind: "point", x: point.x, y: point.y, result: baseResult });
  }
  for (let index = 0; index < fixture.invalid.length; index += 1) {
    const entry = fixture.invalid[index];
    const baseResult = baseline.sample(entry.x, entry.y);
    const cachedResult = cached.sample(entry.x, entry.y);
    if (baseResult.ok !== false) errors.push(`pixel baseline accepted invalid coordinate[${index}]`);
    if (baseResult.ok === false && entry.expectedKind && baseResult.error.kind !== entry.expectedKind) {
      errors.push(`pixel invalid[${index}] expected ${entry.expectedKind} got ${baseResult.error.kind}`);
    }
    if (canonicalJSON(cachedResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel cached invalid result differs at index ${index}`);
    }
    let sliceResult;
    try { sliceResult = slice.sample(entry.x, entry.y); } catch (error) {
      errors.push(`pixel slice invalid[${index}] threw: ${bound(error?.message ?? error)}`); continue;
    }
    if (canonicalJSON(sliceResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel slice invalid result differs at index ${index}`);
    }
    let sextetResult;
    try { sextetResult = sextet.sample(entry.x, entry.y); } catch (error) {
      errors.push(`pixel sextet invalid[${index}] threw: ${bound(error?.message ?? error)}`); continue;
    }
    if (canonicalJSON(sextetResult) !== canonicalJSON(baseResult)) {
      errors.push(`pixel sextet invalid result differs at index ${index}`);
    }
    records.push({ kind: "invalid", index, result: baseResult });
  }
  if (errors.length > 0) throw new DriverError("E_GUARD", `pixel guard failed: ${errors.slice(0, 4).join("; ")}`, EXIT_GUARD);
  return { baseline, cached, slice, sextet, digest: sha256Hex(canonicalJSON(records)) };
}

function runPixelRound(meta, guard, iterations, roundNo, { candidateName, makeSampler }) {
  const fixture = meta.fixture;
  const points = fixture.points;
  const pixelIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const expectedFp = runPixelBlock(guard.baseline, points, pixelIterations);
  if (runPixelBlock(makeSampler(fixture), points, pixelIterations) !== expectedFp) {
    throw new DriverError("E_TAMPER", `pixel ${candidateName} warmup fingerprint mismatch`, EXIT_GUARD);
  }
  const baselineSamples = [];
  const candidateSamples = [];
  const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
  for (const sequence of sequences) {
    for (const side of sequence) {
      const sampler = side === "baseline" ? guard.baseline : makeSampler(fixture);
      const t0 = hrtimeMs();
      const fp = runPixelBlock(sampler, points, pixelIterations);
      const t1 = hrtimeMs();
      const dt = validateDuration(t1 - t0, `${side} pixel duration`);
      if (fp !== expectedFp) throw new DriverError("E_TAMPER", `pixel ${candidateName} timed output fingerprint mismatch`, EXIT_GUARD);
      (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
    }
  }
  const baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
  const candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
  const kept = candidate_ms < baseline_ms * (1 - NOISE_MARGIN);
  const reason = kept ? "kept" : "no_improvement";
  const entry = {
    round: roundNo,
    target: "pixel",
    candidate: candidateName,
    baseline_ms,
    best_ms: kept ? candidate_ms : baseline_ms,
    candidate_ms,
    guard_pass: true,
    guard_errors: [],
    kept,
    reason,
    timestamp: Date.now(),
  };
  return { entry, baseline_ms, candidate_ms, kept, guard_pass: true };
}

export function guardCoverFixture(meta) {
  const fixture = meta.fixture;
  let baseline, candidate;
  try {
    baseline = createBaselineCoverGridSampler(fixture);
    candidate = createCoverGridSampler(fixture);
  } catch (error) {
    throw new DriverError("E_GUARD", `cover sampler failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  const errors = [];
  let baseGrid;
  try { baseGrid = baseline.grid(); } catch (error) {
    throw new DriverError("E_GUARD", `cover baseline threw: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  validateCoverGrid(baseGrid, "cover baseline", errors);
  let candGrid;
  try { candGrid = candidate.grid(); } catch (error) {
    errors.push(`cover candidate threw: ${bound(error?.message ?? error)}`);
  }
  if (candGrid !== undefined) {
    validateCoverGrid(candGrid, "cover candidate", errors);
    if (canonicalJSON(candGrid) !== canonicalJSON(baseGrid)) errors.push("cover candidate output differs from baseline");
  }
  if (candGrid && Array.isArray(candGrid) && candGrid[0] && Array.isArray(candGrid[0].rgba)) {
    candGrid[0].rgba[0] = (candGrid[0].rgba[0] + 1) % 256;
    candGrid[0].row = 99;
    const again = candidate.grid();
    const secondErrors = [];
    validateCoverGrid(again, "cover candidate second pass", secondErrors);
    for (const message of secondErrors) errors.push(message);
    if (canonicalJSON(again) !== canonicalJSON(baseGrid)) errors.push("cover sampler returned mutated cached grid");
  }
  if (errors.length > 0) throw new DriverError("E_GUARD", `cover guard failed: ${errors.slice(0, 4).join("; ")}`, EXIT_GUARD);
  return { baseline, candidate, digest: sha256Hex(canonicalJSON(baseGrid)), grid: baseGrid };
}

export function guardPaletteFixture(meta) {
  const fixture = meta.fixture;
  const maxPixels = fixture.width * fixture.height;
  let baseline, candidate;
  try {
    baseline = createBaselinePaletteSampler(fixture);
    candidate = createPaletteSampler(fixture);
  } catch (error) {
    throw new DriverError("E_GUARD", `palette sampler failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  const errors = [];
  let baseEntries;
  try { baseEntries = baseline.palette(); } catch (error) {
    throw new DriverError("E_GUARD", `palette baseline threw: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  validatePalette(baseEntries, "palette baseline", errors, maxPixels);
  let candEntries;
  try { candEntries = candidate.palette(); } catch (error) {
    errors.push(`palette candidate threw: ${bound(error?.message ?? error)}`);
  }
  if (candEntries !== undefined) {
    validatePalette(candEntries, "palette candidate", errors, maxPixels);
    if (canonicalJSON(candEntries) !== canonicalJSON(baseEntries)) errors.push("palette candidate output differs from baseline");
  }
  if (candEntries && Array.isArray(candEntries) && candEntries[0]) {
    if (Array.isArray(candEntries[0].rgba)) candEntries[0].rgba[0] = (candEntries[0].rgba[0] + 1) % 256;
    candEntries[0].count = 1;
    const again = candidate.palette();
    const secondErrors = [];
    validatePalette(again, "palette candidate second pass", secondErrors, maxPixels);
    for (const message of secondErrors) errors.push(message);
    if (canonicalJSON(again) !== canonicalJSON(baseEntries)) errors.push("palette sampler returned mutated cached entries");
  }
  if (errors.length > 0) throw new DriverError("E_GUARD", `palette guard failed: ${errors.slice(0, 4).join("; ")}`, EXIT_GUARD);
  return { baseline, candidate, digest: sha256Hex(canonicalJSON(baseEntries)), entries: baseEntries };
}

function runCoverRound(meta, guard, iterations, roundNo, { candidateName, makeSampler }) {
  const coverIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const expectedFp = runCoverBlock(guard.baseline, coverIterations);
  if (runCoverBlock(makeSampler(meta.fixture), coverIterations) !== expectedFp) {
    throw new DriverError("E_TAMPER", `cover ${candidateName} warmup fingerprint mismatch`, EXIT_GUARD);
  }
  const baselineSamples = [];
  const candidateSamples = [];
  const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
  for (const sequence of sequences) {
    for (const side of sequence) {
      const sampler = side === "baseline" ? guard.baseline : makeSampler(meta.fixture);
      const t0 = hrtimeMs();
      const fp = runCoverBlock(sampler, coverIterations);
      const t1 = hrtimeMs();
      const dt = validateDuration(t1 - t0, `${side} cover duration`);
      if (fp !== expectedFp) throw new DriverError("E_TAMPER", `cover ${candidateName} timed output fingerprint mismatch`, EXIT_GUARD);
      (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
    }
  }
  const baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
  const candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
  const kept = candidate_ms < baseline_ms * (1 - NOISE_MARGIN);
  const reason = kept ? "kept" : "no_improvement";
  const entry = {
    round: roundNo,
    target: "cover",
    candidate: candidateName,
    baseline_ms,
    best_ms: kept ? candidate_ms : baseline_ms,
    candidate_ms,
    guard_pass: true,
    guard_errors: [],
    kept,
    reason,
    timestamp: Date.now(),
  };
  return { entry, baseline_ms, candidate_ms, kept, guard_pass: true };
}

function runPaletteRound(meta, guard, iterations, roundNo, { candidateName, makeSampler }) {
  const paletteIterations = Math.min(MAX_ITERATIONS, Math.max(iterations, 64));
  const expectedFp = runPaletteBlock(guard.baseline, paletteIterations);
  if (runPaletteBlock(makeSampler(meta.fixture), paletteIterations) !== expectedFp) {
    throw new DriverError("E_TAMPER", `palette ${candidateName} warmup fingerprint mismatch`, EXIT_GUARD);
  }
  const baselineSamples = [];
  const candidateSamples = [];
  const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
  for (const sequence of sequences) {
    for (const side of sequence) {
      const sampler = side === "baseline" ? guard.baseline : makeSampler(meta.fixture);
      const t0 = hrtimeMs();
      const fp = runPaletteBlock(sampler, paletteIterations);
      const t1 = hrtimeMs();
      const dt = validateDuration(t1 - t0, `${side} palette duration`);
      if (fp !== expectedFp) throw new DriverError("E_TAMPER", `palette ${candidateName} timed output fingerprint mismatch`, EXIT_GUARD);
      (side === "baseline" ? baselineSamples : candidateSamples).push(dt);
    }
  }
  const baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
  const candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
  const kept = candidate_ms < baseline_ms * (1 - NOISE_MARGIN);
  const reason = kept ? "kept" : "no_improvement";
  const entry = {
    round: roundNo,
    target: "palette",
    candidate: candidateName,
    baseline_ms,
    best_ms: kept ? candidate_ms : baseline_ms,
    candidate_ms,
    guard_pass: true,
    guard_errors: [],
    kept,
    reason,
    timestamp: Date.now(),
  };
  return { entry, baseline_ms, candidate_ms, kept, guard_pass: true };
}

async function runColorStrategy(client, baseColor, golden, corpus, iterations, roundNo) {
  let guardErrors = [];
  const baselineGuard = await client.guard("baseline", corpus);
  if (!baselineGuard.ok || baselineGuard.digest !== golden.digest || baselineGuard.mutationDigest !== golden.digest) {
    throw new DriverError("E_BASELINE_GUARD", "isolated baseline failed guard against parent golden", EXIT_GUARD);
  }
  let candidateGuard;
  try {
    candidateGuard = await client.guard("candidate", corpus);
  } catch (error) {
    if (error instanceof DriverError && error.exitCode === EXIT_TIMEOUT) throw error;
    throw new DriverError("E_GUARD", `candidate guard failed: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  if (!candidateGuard.ok) {
    const errors = Array.isArray(candidateGuard.errors) && candidateGuard.errors.length > 0 ? candidateGuard.errors : ["candidate guard failed"];
    guardErrors.push(...errors.map((value) => bound(value)));
  }
  if (candidateGuard.ok) {
    if (candidateGuard.digest !== golden.digest) guardErrors.push("candidate guard digest mismatch");
    if (candidateGuard.mutationDigest !== golden.digest) guardErrors.push("candidate mutation-safety digest mismatch");
  }
  let guardPass = guardErrors.length === 0;
  const expectedFp = runColorBlock(baseColor, golden.workloadTexts, iterations);
  let baseline_ms = null;
  let candidate_ms = null;
  let kept = false;
  let reason = "guard_failed";

  if (guardPass) {
    const warmupBaseline = await client.block("baseline", golden.workloadTexts, iterations, "warmup-baseline");
    if (warmupBaseline.digest !== expectedFp) {
      throw new DriverError("E_TAMPER", "baseline warmup output fingerprint mismatch", EXIT_GUARD);
    }
    try {
      const warmupCandidate = await client.block("candidate", golden.workloadTexts, iterations, "warmup-candidate", true);
      if (warmupCandidate.digest !== expectedFp) {
        guardErrors.push("candidate warmup output fingerprint mismatch");
        guardPass = false;
      }
    } catch (error) {
      if (error instanceof DriverError && error.exitCode === EXIT_TIMEOUT) throw error;
      guardErrors.push(bound(error?.message ?? error));
      guardPass = false;
    }
  }

  if (guardPass) {
    let rejected = false;
    const baselineSamples = [];
    const candidateSamples = [];
    const sequences = [["baseline", "candidate"], ["candidate", "baseline"], ["baseline", "candidate"]];
    let blockId = 0;
    for (const sequence of sequences) {
      if (rejected) break;
      for (const side of sequence) {
        blockId += 1;
        try {
          const result = await client.block(side, golden.workloadTexts, iterations, `${side}-${blockId}`, side === "candidate");
          if (result.digest !== expectedFp) {
            if (side === "candidate") {
              guardErrors.push("timed block output fingerprint mismatch");
              rejected = true;
              break;
            }
            throw new DriverError("E_TAMPER", "baseline timed output fingerprint mismatch", EXIT_GUARD);
          }
          (side === "baseline" ? baselineSamples : candidateSamples).push(result.ms);
        } catch (error) {
          if (error instanceof DriverError && (error.exitCode === EXIT_TIMEOUT || error.code === "E_TAMPER" || error.code === "E_METRIC")) {
            if (side === "baseline") throw error;
            if (error.code !== "E_TAMPER" || /baseline/.test(error.message)) throw error;
          }
          if (side === "candidate") {
            guardErrors.push(bound(error?.message ?? error));
            rejected = true;
            break;
          }
          throw error;
        }
      }
    }
    if (!rejected && guardErrors.length === 0) {
      baseline_ms = validateMetric("baseline_ms", median(baselineSamples));
      candidate_ms = validateMetric("candidate_ms", median(candidateSamples));
      if (candidate_ms < baseline_ms * (1 - NOISE_MARGIN)) {
        kept = true;
        reason = "kept";
      } else {
        kept = false;
        reason = "no_improvement";
      }
    }
  }

  if (baseline_ms === null) {
    const warmup = await client.block("baseline", golden.workloadTexts, iterations, "baseline-only-warmup");
    if (warmup.digest !== expectedFp) throw new DriverError("E_TAMPER", "baseline warmup output fingerprint mismatch", EXIT_GUARD);
    const samples = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await client.block("baseline", golden.workloadTexts, iterations, `baseline-only-${index}`);
      if (result.digest !== expectedFp) throw new DriverError("E_TAMPER", "baseline timed output fingerprint mismatch", EXIT_GUARD);
      samples.push(result.ms);
    }
    baseline_ms = validateMetric("baseline_ms", median(samples));
    reason = guardErrors.length > 0 ? "guard_failed" : "no_improvement";
  }
  guardPass = guardErrors.length === 0 && (reason === "kept" || reason === "no_improvement");
  const best_ms = kept ? candidate_ms : baseline_ms;
  const entry = {
    round: roundNo,
    target: "color",
    candidate: "color-memo-v1",
    baseline_ms,
    best_ms,
    candidate_ms,
    guard_pass: guardPass,
    guard_errors: guardErrors.slice(0, 8),
    kept,
    reason,
    timestamp: Date.now(),
  };
  return { entry, baseline_ms, candidate_ms, best_ms, guard_pass: guardPass, guard_errors: guardErrors, kept, reason };
}

// ---------------------------------------------------------------- history + output

function validateHistoryCoherence(entry, index) {
  const where = `history[${index}]`;
  const candidateMs = entry.candidate_ms ?? null;
  const bad = (message) => { throw new DriverError("E_HISTORY", `${where} ${message}`, EXIT_GUARD); };
  if (entry.reason !== "kept" && entry.reason !== "no_improvement" && entry.reason !== "guard_failed") {
    bad("reason must be kept, no_improvement or guard_failed");
  }
  if (entry.guard_pass !== (entry.reason !== "guard_failed")) bad(`guard_pass must match reason ${entry.reason}`);
  if (entry.kept !== (entry.reason === "kept")) bad(`kept must match reason ${entry.reason}`);
  const threshold = entry.baseline_ms * (1 - NOISE_MARGIN);
  if (entry.reason === "kept") {
    if (candidateMs === null) bad("candidate_ms is required when kept");
    if (entry.best_ms !== candidateMs) bad("best_ms must equal candidate_ms when kept");
    if (!(candidateMs < threshold)) bad("kept violates the 5% keep rule");
  } else if (entry.reason === "no_improvement") {
    if (candidateMs === null) bad("candidate_ms is required for no_improvement");
    if (entry.best_ms !== entry.baseline_ms) bad("best_ms must equal baseline_ms for no_improvement");
    if (!(candidateMs >= threshold)) bad("no_improvement violates the 5% keep rule");
  } else if (entry.best_ms !== entry.baseline_ms) {
    bad("best_ms must equal baseline_ms when guard_failed");
  }
}

export function validateHistoryEntries(entries) {
  if (!Array.isArray(entries)) throw new DriverError("E_HISTORY", "history must be an array", EXIT_GUARD);
  const out = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new DriverError("E_HISTORY", `history[${index}] must be an object`, EXIT_GUARD);
    if (!Number.isInteger(entry.round) || entry.round < 1) throw new DriverError("E_HISTORY", `history[${index}].round invalid`, EXIT_GUARD);
    if (entry.target !== "color" && entry.target !== "pixel" && entry.target !== "cover" && entry.target !== "palette") {
      throw new DriverError("E_HISTORY", `history[${index}].target invalid`, EXIT_GUARD);
    }
    if (typeof entry.candidate !== "string" || entry.candidate.length === 0) throw new DriverError("E_HISTORY", `history[${index}].candidate invalid`, EXIT_GUARD);
    try {
      validateMetric(`history[${index}].baseline_ms`, entry.baseline_ms);
      validateMetric(`history[${index}].best_ms`, entry.best_ms);
      if (entry.candidate_ms !== undefined && entry.candidate_ms !== null) validateMetric(`history[${index}].candidate_ms`, entry.candidate_ms);
    } catch {
      throw new DriverError("E_HISTORY", `history[${index}] timing is non-finite, non-positive or negative zero`, EXIT_GUARD);
    }
    if (typeof entry.guard_pass !== "boolean") throw new DriverError("E_HISTORY", `history[${index}].guard_pass invalid`, EXIT_GUARD);
    if (!Array.isArray(entry.guard_errors) || entry.guard_errors.some((e) => typeof e !== "string")) {
      throw new DriverError("E_HISTORY", `history[${index}].guard_errors invalid`, EXIT_GUARD);
    }
    if (typeof entry.kept !== "boolean") throw new DriverError("E_HISTORY", `history[${index}].kept invalid`, EXIT_GUARD);
    if (typeof entry.reason !== "string") throw new DriverError("E_HISTORY", `history[${index}].reason invalid`, EXIT_GUARD);
    if (typeof entry.timestamp !== "number" || !Number.isFinite(entry.timestamp) || entry.timestamp < 0 || Object.is(entry.timestamp, -0)) {
      throw new DriverError("E_HISTORY", `history[${index}].timestamp invalid`, EXIT_GUARD);
    }
    validateHistoryCoherence(entry, index);
    out.push({
      round: entry.round,
      target: entry.target,
      candidate: entry.candidate,
      baseline_ms: entry.baseline_ms,
      best_ms: entry.best_ms,
      candidate_ms: entry.candidate_ms ?? null,
      guard_pass: entry.guard_pass,
      guard_errors: entry.guard_errors.slice(),
      kept: entry.kept,
      reason: entry.reason,
      timestamp: entry.timestamp,
    });
  }
  return out.slice(-MAX_HISTORY);
}

export function readPriorHistory(outDir) {
  const filePath = path.join(outDir, "history.json");
  if (!fs.existsSync(filePath)) return [];
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(filePath, "utf8")); } catch (error) {
    throw new DriverError("E_HISTORY", `existing history.json is not valid JSON: ${bound(error?.message ?? error)}`, EXIT_GUARD);
  }
  return validateHistoryEntries(parsed);
}

export function writeJsonAtomic(filePath, value) {
  const temp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, filePath);
}

function normalizeRunOptions(options) {
  return {
    colorPath: options.colorPath ?? DEFAULT_COLOR,
    pngPath: options.pngPath ?? DEFAULT_PNG,
    candidate: options.candidate ?? null,
    outDir: options.outDir ?? null,
    rounds: options.rounds ?? null,
    iterations: options.iterations ?? DEFAULT_ITERATIONS,
    timeoutMs: options.timeoutMs ?? 5000,
    requireIsolation: Boolean(options.requireIsolation),
    noBwrap: Boolean(options.noBwrap),
    noPixel: Boolean(options.noPixel),
    extended: Boolean(options.extended),
  };
}

export async function executeRun(rawOptions = {}) {
  const options = normalizeRunOptions(rawOptions);
  const outDir = options.outDir;
  let priorHistory = [];
  let historyOk = true;
  let client = null;
  let sandboxDir = null;
  try {
    if (!Number.isInteger(options.iterations) || options.iterations < 1 || options.iterations > MAX_ITERATIONS) {
      throw new DriverError("E_ARGUMENT", `iterations must be 1..${MAX_ITERATIONS}`, EXIT_USAGE);
    }
    const maxRounds = options.extended ? 6 : 4;
    if (options.rounds !== null && (!Number.isInteger(options.rounds) || options.rounds < 1 || options.rounds > maxRounds)) {
      throw new DriverError("E_ARGUMENT", `rounds must be 1..${maxRounds}`, EXIT_USAGE);
    }
    if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 50) {
      throw new DriverError("E_ARGUMENT", "timeout must be an integer >= 50", EXIT_USAGE);
    }
    if (typeof outDir !== "string" || outDir.length === 0) {
      throw new DriverError("E_ARGUMENT", "--out is required; refusing to write into the repository", EXIT_USAGE);
    }
    try { fs.mkdirSync(outDir, { recursive: true }); } catch (error) {
      throw new DriverError("E_IO", `output directory unavailable: ${bound(error?.message ?? error)}`, EXIT_USAGE);
    }
    try { priorHistory = readPriorHistory(outDir); } catch (error) {
      historyOk = false;
      throw error;
    }
    const fixtures = loadCommittedFixtures();
    const color = await loadColorCore(options.colorPath);
    const parentGolden = computeParentGolden(color, fixtures.corpus, fixtures.colorGolden);
    const pixelMeta = options.noPixel ? null : buildPixelFixture(options.pngPath, fixtures.sampleGolden);
    const pixelGuard = pixelMeta ? guardPixelFixture(pixelMeta) : null;
    let extendedMeta = null;
    if (options.extended) {
      const pngFixture = pixelMeta ?? buildPixelFixture(options.pngPath, fixtures.sampleGolden);
      const fixture = {
        width: pngFixture.fixture.width,
        height: pngFixture.fixture.height,
        encodedRgba: pngFixture.fixture.encodedRgba,
      };
      extendedMeta = {
        fixture,
        sha256: pngFixture.sha256,
        bytes: pngFixture.bytes,
        coverGuard: guardCoverFixture({ fixture }),
        paletteGuard: guardPaletteFixture({ fixture }),
      };
    }
    const isolation = resolveIsolation(options);
    try {
      sandboxDir = fs.mkdtempSync(path.join(outDir, ".work-"));
      prepareSandbox({ sandboxDir, colorPath: options.colorPath, candidatePath: options.candidate });
    } catch (error) {
      if (error instanceof DriverError) throw error;
      throw new DriverError("E_FIXTURE", `sandbox preparation failed: ${bound(error?.message ?? error)}`, EXIT_USAGE);
    }
    client = new WorkerClient({ isolation, sandboxDir, timeoutMs: options.timeoutMs });
    await client.init();

    const rounds = [];
    const colorResult = await runColorStrategy(
      client, color, parentGolden, fixtures.corpus, options.iterations, 1
    );
    rounds.push(colorResult.entry);
    const roundLimit = options.rounds === null ? (options.extended ? 6 : 4) : options.rounds;
    let pixelEntry = null;
    let pixelSliceEntry = null;
    let pixelSextetEntry = null;
    if (pixelGuard && roundLimit >= 2) {
      const pixelResult = runPixelRound(pixelMeta, pixelGuard, options.iterations, rounds.length + 1, {
        candidateName: "pixel-cache-v1",
        makeSampler: createCachedPixelSampler,
      });
      pixelEntry = pixelResult.entry;
      rounds.push(pixelEntry);
    }
    if (pixelGuard && roundLimit >= 3) {
      const sliceResult = runPixelRound(pixelMeta, pixelGuard, options.iterations, rounds.length + 1, {
        candidateName: "pixel-slice-v1",
        makeSampler: createSlicePixelSampler,
      });
      pixelSliceEntry = sliceResult.entry;
      rounds.push(pixelSliceEntry);
    }
    if (pixelGuard && roundLimit >= 4) {
      const sextetResult = runPixelRound(pixelMeta, pixelGuard, options.iterations, rounds.length + 1, {
        candidateName: "pixel-sextet-v1",
        makeSampler: createSextetPixelSampler,
      });
      pixelSextetEntry = sextetResult.entry;
      rounds.push(pixelSextetEntry);
    }
    let coverEntry = null;
    let paletteEntry = null;
    if (extendedMeta) {
      const baseCount = 1 + (pixelGuard ? 3 : 0);
      if (roundLimit >= baseCount + 1) {
        const coverResult = runCoverRound(extendedMeta, extendedMeta.coverGuard, options.iterations, rounds.length + 1, {
          candidateName: "cover-grid-v1",
          makeSampler: createCoverGridSampler,
        });
        coverEntry = coverResult.entry;
        rounds.push(coverEntry);
      }
      if (roundLimit >= baseCount + 2) {
        const paletteResult = runPaletteRound(extendedMeta, extendedMeta.paletteGuard, options.iterations, rounds.length + 1, {
          candidateName: "palette-extract-v1",
          makeSampler: createPaletteSampler,
        });
        paletteEntry = paletteResult.entry;
        rounds.push(paletteEntry);
      }
    }
    await client.close();
    client = null;

    const colorBaselineMs = validateMetric("baseline_ms", colorResult.baseline_ms);
    const colorBestMs = validateMetric("best_ms", colorResult.kept ? colorResult.candidate_ms : colorResult.baseline_ms);
    const speedup = validateMetric("speedup", colorBaselineMs / colorBestMs);
    let keptCount = 0, rejectedCount = 0, guardFailures = 0;
    for (const round of rounds) {
      if (round.kept) keptCount += 1; else rejectedCount += 1;
      if (!round.guard_pass) guardFailures += 1;
    }
    const ok = colorResult.guard_pass && rounds.every((round) => round.guard_pass);
    const mergedHistory = priorHistory.concat(rounds).slice(-MAX_HISTORY);
    const summaryObj = {
      ok,
      schema: ENGINE_VERSION,
      engine: ENGINE_VERSION,
      isolation: isolation.mode,
      baseline: { strategy: "baseline", target: "color", ms: colorBaselineMs, iterations: options.iterations },
      best: {
        strategy: colorResult.kept ? "color-memo-v1" : "baseline",
        target: "color",
        ms: colorBestMs,
        iterations: options.iterations,
      },
      rounds,
      history: mergedHistory,
      summary: {
        kept: keptCount,
        rejected: rejectedCount,
        guardFailures,
        baseline_ms: colorBaselineMs,
        best_ms: colorBestMs,
        speedup,
      },
      pixel: pixelEntry
        ? {
          baseline_ms: pixelEntry.baseline_ms,
          best_ms: pixelEntry.best_ms,
          candidate_ms: pixelEntry.candidate_ms,
          kept: pixelEntry.kept,
          reason: pixelEntry.reason,
        }
        : null,
      pixelSlice: pixelSliceEntry
        ? {
          baseline_ms: pixelSliceEntry.baseline_ms,
          best_ms: pixelSliceEntry.best_ms,
          candidate_ms: pixelSliceEntry.candidate_ms,
          kept: pixelSliceEntry.kept,
          reason: pixelSliceEntry.reason,
        }
        : null,
      pixelSextet: pixelSextetEntry
        ? {
          baseline_ms: pixelSextetEntry.baseline_ms,
          best_ms: pixelSextetEntry.best_ms,
          candidate_ms: pixelSextetEntry.candidate_ms,
          kept: pixelSextetEntry.kept,
          reason: pixelSextetEntry.reason,
        }
        : null,
      cover: coverEntry
        ? {
          baseline_ms: coverEntry.baseline_ms,
          best_ms: coverEntry.best_ms,
          candidate_ms: coverEntry.candidate_ms,
          kept: coverEntry.kept,
          reason: coverEntry.reason,
        }
        : null,
      palette: paletteEntry
        ? {
          baseline_ms: paletteEntry.baseline_ms,
          best_ms: paletteEntry.best_ms,
          candidate_ms: paletteEntry.candidate_ms,
          kept: paletteEntry.kept,
          reason: paletteEntry.reason,
        }
        : null,
      extended: Boolean(options.extended),
      fixtures: {
        colorGoldenDigest: parentGolden.digest,
        corpusSha256: fixtures.colorGolden.corpusSha256,
        samplePngSha256: pixelMeta ? pixelMeta.sha256 : (extendedMeta ? extendedMeta.sha256 : null),
        samplePngBytes: pixelMeta ? pixelMeta.bytes : (extendedMeta ? extendedMeta.bytes : null),
        pixelGoldenDigest: pixelGuard ? pixelGuard.digest : null,
        coverGoldenDigest: extendedMeta ? extendedMeta.coverGuard.digest : null,
        paletteGoldenDigest: extendedMeta ? extendedMeta.paletteGuard.digest : null,
      },
      candidate: {
        id: options.candidate ? path.basename(options.candidate) : "good-memo.mjs",
        source: options.candidate ? "file" : "builtin",
        sha256: hashFileSha256Safe(options.candidate ?? BUILTIN_CANDIDATE),
      },
      artifact: {
        engine_sha256: hashFileSha256Safe(path.resolve(HERE, "..", "..", "web", "self-improve", "engine.mjs")),
        candidate_sha256: hashFileSha256Safe(options.candidate ?? BUILTIN_CANDIDATE),
        color_core_sha256: (() => { try { return hashDirectorySha256(path.dirname(options.colorPath)); } catch { return null; } })(),
        node_version: process.version,
        bwrap_version: isolation.mode === "bwrap" ? bwrapVersion(isolation.bwrapPath) : null,
      },
      strategies: listStrategies(options.extended ? { extended: true } : undefined),
    };
    if (!ok) {
      summaryObj.error = {
        code: "E_GUARD",
        message: colorResult.guard_errors.slice(0, 3).join("; ") || "candidate failed guard",
      };
    }
    try {
      writeJsonAtomic(path.join(outDir, "summary.json"), summaryObj);
      if (historyOk) writeJsonAtomic(path.join(outDir, "history.json"), mergedHistory);
    } catch (error) {
      throw new DriverError("E_IO", `output write failed: ${bound(error?.message ?? error)}`, EXIT_USAGE);
    }
    return { exitCode: ok ? EXIT_OK : EXIT_GUARD, summary: summaryObj, outDir };
  } catch (error) {
    const driven = error instanceof DriverError
      ? error
      : new DriverError("E_INTERNAL", bound(error?.message ?? error), EXIT_GUARD);
    const failure = {
      ok: false,
      schema: ENGINE_VERSION,
      engine: ENGINE_VERSION,
      error: { code: driven.code, message: bound(driven.message) },
      baseline: null,
      best: null,
      rounds: [],
      history: priorHistory,
      summary: { kept: 0, rejected: 0, guardFailures: 0, baseline_ms: null, best_ms: null, speedup: null },
    };
    if (typeof outDir === "string" && outDir.length > 0) {
      try {
        fs.mkdirSync(outDir, { recursive: true });
        writeJsonAtomic(path.join(outDir, "summary.json"), failure);
        if (historyOk) writeJsonAtomic(path.join(outDir, "history.json"), priorHistory);
      } catch {}
    }
    return { exitCode: driven.exitCode, summary: failure, outDir };
  } finally {
    if (client) {
      try { client.kill(); } catch {}
      try { await client.close(); } catch {}
    }
    if (sandboxDir) {
      try { fs.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
    }
  }
}

// ---------------------------------------------------------------- adversarial selftest

function syntheticClock() {
  let tick = 0;
  return () => {
    tick += 1;
    return tick;
  };
}

export async function executeSelftest(options = {}) {
  const outDir = options.outDir ?? null;
  if (typeof outDir !== "string" || outDir.length === 0) {
    throw new DriverError("E_ARGUMENT", "--out is required; refusing to write into the repository", EXIT_USAGE);
  }
  const colorPath = options.colorPath ?? DEFAULT_COLOR;
  const pngPath = options.pngPath ?? DEFAULT_PNG;
  const baseTimeout = options.timeoutMs ?? 5000;
  const requireIsolation = Boolean(options.requireIsolation);
  const noBwrap = Boolean(options.noBwrap);
  fs.mkdirSync(outDir, { recursive: true });
  const workRoot = fs.mkdtempSync(path.join(outDir, ".selftest-"));
  const checks = [];
  const check = async (id, fn) => {
    try {
      const result = await fn();
      const ok = Boolean(result && typeof result === "object" ? result.ok : result);
      const detail = result && typeof result === "object" ? String(result.detail ?? (ok ? "ok" : "failed")) : (ok ? "ok" : "failed");
      checks.push({ id, ok, detail: bound(detail, 220) });
    } catch (error) {
      checks.push({ id, ok: false, detail: bound(`threw: ${error?.message ?? error}`, 220) });
    }
  };
  let isolation = null;
  let isolationError = null;
  let exitCodeOverride = null;
  try {
    isolation = resolveIsolation({ noBwrap, requireIsolation });
  } catch (error) {
    isolationError = error instanceof DriverError ? error : new DriverError("E_ISOLATION", bound(error?.message ?? error), EXIT_ISOLATION);
    exitCodeOverride = isolationError.exitCode ?? EXIT_ISOLATION;
  }
  if (isolationError) {
    checks.push({
      id: "isolation_mode_reported",
      ok: false,
      detail: bound(`isolation resolution failed: ${isolationError.code}: ${isolationError.message}`, 220),
    });
    try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch {}
  } else {
    try {
    const fixtures = loadCommittedFixtures();
    const color = await loadColorCore(colorPath);
    const pixelMeta = buildPixelFixture(pngPath, fixtures.sampleGolden);
    const coverFixture = {
      width: pixelMeta.fixture.width,
      height: pixelMeta.fixture.height,
      encodedRgba: pixelMeta.fixture.encodedRgba,
    };
    const baseOpts = {
      colorPath,
      pngPath,
      outDir: path.join(workRoot, "case"),
      timeoutMs: baseTimeout,
      iterations: 12,
      requireIsolation,
      noBwrap,
    };
    let cleanRunIsolation = null;

    await check("engine_adversarial_selftest", async () => {
      const st = await adversarialSelfTest({
        color,
        fixtures: {
          color: { ...fixtures.corpus, goldenSha256: fixtures.colorGolden.digest },
          pixel: {
            width: pixelMeta.fixture.width,
            height: pixelMeta.fixture.height,
            encodedRgba: pixelMeta.fixture.encodedRgba,
            points: pixelMeta.fixture.points,
            invalid: pixelMeta.fixture.invalid,
          },
          cover: coverFixture,
          palette: coverFixture,
        },
      });
      const failed = st.checks.filter((c) => !c.ok).map((c) => c.id);
      return {
        ok: st.ok && st.checks.length >= 16,
        detail: `${st.checks.filter((c) => c.ok).length}/${st.checks.length} engine checks passed${failed.length ? `; failed: ${failed.join(",")}` : ""}`,
      };
    });

    await check("engine_host_golden_parity", async () => {
      const good = await runSelfImprove({
        color,
        fixtures: { color: { ...fixtures.corpus, goldenSha256: fixtures.colorGolden.digest } },
        iterations: 2,
        now: syntheticClock(),
      });
      const bad = await runSelfImprove({
        color,
        fixtures: { color: { ...fixtures.corpus, goldenSha256: "0".repeat(64) } },
        iterations: 2,
        now: syntheticClock(),
      });
      return {
        ok: good.ok === true && bad.ok === false && bad.error.code === "E_BASELINE_GUARD",
        detail: good.ok ? "engine digest matches committed host golden; wrong golden rejected" : `engine failed: ${good.error?.code}`,
      };
    });

    await check("clean_good_candidate_keeps", async () => {
      const res = await executeRun({ ...baseOpts, outDir: path.join(workRoot, "clean"), iterations: 32 });
      const s = res.summary;
      cleanRunIsolation = s.isolation;
      const colorRound = s.rounds.find((r) => r.target === "color");
      const pixelRound = s.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-cache-v1");
      const sliceRound = s.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-slice-v1");
      const sextetRound = s.rounds.find((r) => r.target === "pixel" && r.candidate === "pixel-sextet-v1");
      const ok = res.exitCode === EXIT_OK && s.ok === true &&
        s.rounds.length === 4 && s.summary.kept === 4 &&
        colorRound && colorRound.guard_pass && colorRound.kept && colorRound.candidate_ms < colorRound.baseline_ms &&
        s.best.strategy === "color-memo-v1" && s.summary.speedup > 1 &&
        pixelRound && pixelRound.guard_pass && pixelRound.kept &&
        sliceRound && sliceRound.guard_pass && sliceRound.kept &&
        sliceRound.candidate_ms < pixelRound.candidate_ms &&
        sextetRound && sextetRound.guard_pass && sextetRound.kept &&
        s.pixel && s.pixel.kept && s.pixelSlice && s.pixelSlice.kept &&
        s.pixelSextet && s.pixelSextet.kept &&
        /^[0-9a-f]{64}$/.test(s.candidate && s.candidate.sha256 || "") &&
        /^[0-9a-f]{64}$/.test(s.artifact && s.artifact.engine_sha256 || "") &&
        /^[0-9a-f]{64}$/.test(s.artifact && s.artifact.color_core_sha256 || "") &&
        s.artifact && s.artifact.candidate_sha256 === s.candidate.sha256 &&
        s.artifact.node_version === process.version &&
        (s.isolation !== "bwrap" || typeof s.artifact.bwrap_version === "string") &&
        fs.existsSync(path.join(res.outDir, "summary.json")) &&
        fs.existsSync(path.join(res.outDir, "history.json"));
      return {
        ok,
        detail: ok
          ? `color ${colorRound.baseline_ms.toFixed(3)}->${colorRound.candidate_ms.toFixed(3)} ms (${s.summary.speedup.toFixed(2)}x), pixel ${pixelRound.baseline_ms.toFixed(3)}->${pixelRound.candidate_ms.toFixed(3)} ms, slice ${sliceRound.baseline_ms.toFixed(3)}->${sliceRound.candidate_ms.toFixed(3)} ms, sextet ${sextetRound.candidate_ms.toFixed(3)} ms`
          : `exit=${res.exitCode}; ${bound(JSON.stringify(s).slice(0, 180))}`,
      };
    });

    await check("isolation_mode_reported", async () => {
      const expected = isolation.mode;
      const cleaned = cleanRunIsolation;
      const ok = cleaned === expected && (!requireIsolation || cleaned === "bwrap");
      return {
        ok,
        detail: ok
          ? `clean run reported isolation=${cleaned}; resolved isolation=${expected}${requireIsolation ? " (required)" : ""}`
          : `clean run reported isolation=${String(cleaned)}; resolved isolation=${expected}; required=${requireIsolation}`,
      };
    });

    await check("clean_extended_candidate_keeps", async () => {
      const res = await executeRun({
        ...baseOpts,
        extended: true,
        outDir: path.join(workRoot, "clean-extended"),
        iterations: 32,
      });
      const s = res.summary;
      const coverRound = s.rounds.find((r) => r.target === "cover");
      const paletteRound = s.rounds.find((r) => r.target === "palette");
      const ok = res.exitCode === EXIT_OK && s.ok === true &&
        s.rounds.length === 6 && s.summary.kept === 6 &&
        s.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,pixel-cache-v1,pixel-slice-v1,pixel-sextet-v1,cover-grid-v1,palette-extract-v1" &&
        coverRound && coverRound.guard_pass && coverRound.kept && coverRound.candidate_ms < coverRound.baseline_ms &&
        paletteRound && paletteRound.guard_pass && paletteRound.kept && paletteRound.candidate_ms < paletteRound.baseline_ms &&
        s.cover && s.cover.kept && s.palette && s.palette.kept &&
        s.extended === true && s.strategies.length === 6 &&
        /^[0-9a-f]{64}$/.test(s.fixtures.coverGoldenDigest || "") &&
        /^[0-9a-f]{64}$/.test(s.fixtures.paletteGoldenDigest || "") &&
        s.history.length === 6 && s.history[4].target === "cover" && s.history[5].target === "palette";
      return {
        ok,
        detail: ok
          ? `extended run kept 6/6: cover ${coverRound.baseline_ms.toFixed(3)}->${coverRound.candidate_ms.toFixed(3)} ms, palette ${paletteRound.baseline_ms.toFixed(3)}->${paletteRound.candidate_ms.toFixed(3)} ms`
          : `exit=${res.exitCode}; ${bound(JSON.stringify(s).slice(0, 180))}`,
      };
    });

    await check("extended_golden_parity_and_tamper", async () => {
      const decoded = decodePngBytes(new Uint8Array(fs.readFileSync(pngPath)));
      const bytes = decoded.rgba;
      const coverDigest = sha256Hex(canonicalJSON(computeCoverGridBytes(bytes, decoded.width, decoded.height)));
      const paletteDigest = sha256Hex(canonicalJSON(computePaletteBytes(bytes, decoded.width, decoded.height)));
      const tinyColor = { colors: ["#ff0000", "rgb(0 128 255)", "notacolor"], rgba8: [[255, 0, 0, 255]] };
      const good = await runSelfImprove({
        color,
        fixtures: {
          color: tinyColor,
          cover: { ...coverFixture, goldenSha256: coverDigest },
          palette: { ...coverFixture, goldenSha256: paletteDigest },
        },
        iterations: 2,
        now: syntheticClock(),
      });
      const wrongCover = await runSelfImprove({
        color,
        fixtures: { color: tinyColor, cover: { ...coverFixture, goldenSha256: "0".repeat(64) } },
        iterations: 2,
        now: syntheticClock(),
      });
      const wrongPalette = await runSelfImprove({
        color,
        fixtures: { color: tinyColor, palette: { ...coverFixture, goldenSha256: "0".repeat(64) } },
        iterations: 2,
        now: syntheticClock(),
      });
      const malformed = await runSelfImprove({
        color,
        fixtures: { color: tinyColor, cover: { ...coverFixture, encodedRgba: "AAAA" } },
        iterations: 2,
        now: syntheticClock(),
      });
      const ok = good.ok === true && good.rounds.length === 3 &&
        good.rounds.map((r) => r.candidate).join(",") === "color-memo-v1,cover-grid-v1,palette-extract-v1" &&
        good.rounds.every((r) => r.guard_pass === true) &&
        wrongCover.ok === false && wrongCover.error.code === "E_BASELINE_GUARD" &&
        wrongPalette.ok === false && wrongPalette.error.code === "E_BASELINE_GUARD" &&
        malformed.ok === false && (malformed.error.code === "E_FIXTURE" || malformed.error.code === "E_BASELINE_GUARD");
      return {
        ok,
        detail: ok
          ? "engine accepts protocol cover/palette golden digests; wrong pins and malformed fixtures fail closed"
          : `good=${good.ok}:${good.error?.code} wrongCover=${wrongCover.error?.code} wrongPalette=${wrongPalette.error?.code} malformed=${malformed.error?.code}`,
      };
    });

    await check("wrong_guard_golden_rejected", async () => {
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "bad-guard.mjs"),
        outDir: path.join(workRoot, "bad-guard"),
        iterations: 4,
      });
      const s = res.summary;
      const round = s.rounds.find((r) => r.target === "color");
      const ok = res.exitCode === EXIT_GUARD && s.ok === false && s.error && s.error.code === "E_GUARD" &&
        round && round.guard_pass === false && round.kept === false && round.reason === "guard_failed" &&
        round.guard_errors.length > 0 && s.best.strategy === "baseline" &&
        s.best.ms === s.baseline.ms && s.summary.guardFailures >= 1;
      return { ok, detail: ok ? "bad-guard rejected, baseline retained, exit 1" : `exit=${res.exitCode} ${bound(JSON.stringify(s).slice(0, 180))}` };
    });

    await check("slow_guard_passing_candidate_not_kept", async () => {
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "slow-pass.mjs"),
        outDir: path.join(workRoot, "slow-pass"),
        iterations: 64,
        rounds: 1,
      });
      const s = res.summary;
      const round = s.rounds.find((r) => r.target === "color");
      const ok = res.exitCode === EXIT_OK && s.ok === true && round && round.guard_pass === true &&
        round.kept === false && round.reason === "no_improvement" &&
        round.candidate_ms >= round.baseline_ms && s.best.strategy === "baseline" &&
        s.best.ms === s.baseline.ms && s.summary.kept === 0;
      return { ok, detail: ok ? `guard-passing slow candidate reverted (${round.baseline_ms.toFixed(3)} vs ${round.candidate_ms.toFixed(3)} ms)` : `exit=${res.exitCode} ${bound(JSON.stringify(s).slice(0, 180))}` };
    });

    await check("mutation_unsafe_cache_rejected", async () => {
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "bad-cache.mjs"),
        outDir: path.join(workRoot, "bad-cache"),
        iterations: 4,
      });
      const round = res.summary.rounds.find((r) => r.target === "color");
      const ok = res.exitCode === EXIT_GUARD && res.summary.ok === false && round && round.guard_pass === false &&
        round.kept === false && round.guard_errors.some((e) => /mutation|digest/i.test(e));
      return { ok, detail: ok ? `shared-mutable cache rejected: ${round.guard_errors[0]}` : `exit=${res.exitCode} ${bound(JSON.stringify(res.summary).slice(0, 180))}` };
    });

    await check("tampered_timed_result_rejected", async () => {
      // Calibrate the stateful flip threshold from the live corpus: the candidate must pass both
      // guard passes and the warmup block, then flip an output row during the first timed block.
      const parseable = fixtures.corpus.texts.filter((text) => color.parseColor(text).ok === true).length;
      const guardCalls = 2 * (parseable + fixtures.corpus.rgba8.length);
      const iterations = 24;
      const threshold = guardCalls + iterations;
      const candidatePath = path.join(workRoot, "bad-timed-stateful.mjs");
      fs.writeFileSync(candidatePath, `let calls = 0;
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll(color) {
      calls += 1;
      const rows = base.formatAll(color);
      if (calls > ${threshold} && rows[0]) rows[0] = { ...rows[0], text: "#000" };
      return rows;
    },
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
`);
      const res = await executeRun({
        ...baseOpts,
        candidate: candidatePath,
        outDir: path.join(workRoot, "bad-timed"),
        iterations,
      });
      const s = res.summary;
      const round = s.rounds.find((r) => r.target === "color");
      const ok = res.exitCode === EXIT_GUARD && s.ok === false && round && round.guard_pass === false &&
        round.kept === false && round.guard_errors.some((e) => /fingerprint|timed|block/i.test(e));
      return { ok, detail: ok ? `stateful timed candidate rejected: ${round.guard_errors[0]}` : `exit=${res.exitCode} ${bound(JSON.stringify(s).slice(0, 180))}` };
    });

    await check("fingerprint_boundary_unambiguous", () => {
      const parsed = { ok: true, color: { space: "rgb", coordinates: [0, 0, 0], alpha: 1 }, notation: "rgb" };
      const row = (label, family) => ({ id: "x", label, family, familyId: "f", text: "t", inGamut: true, mapped: false });
      const implFor = (rows) => ({ parseColor: () => parsed, formatAll: () => rows, fromRgba8: () => parsed.color });
      const fpA = runColorBlock(implFor([row("ab", "c")]), ["#000"], 1);
      const fpB = runColorBlock(implFor([row("a", "bc")]), ["#000"], 1);
      const samplerFor = (x, y) => ({ sample: () => ({ ok: true, x, y, rgba: [1, 2, 3, 4] }) });
      const pxA = runPixelBlock(samplerFor(199, 0), [{ x: 0, y: 0 }], 1);
      const pxB = runPixelBlock(samplerFor(19, 90), [{ x: 0, y: 0 }], 1);
      const ok = fpA !== fpB && pxA !== pxB;
      return { ok, detail: ok ? "length-framed fingerprints distinguish boundary-shifted labels and split coordinates" : "fingerprint ambiguity" };
    });

    await check("spoofed_stdout_fail_closed", async () => {
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "spoof-stdout.mjs"),
        outDir: path.join(workRoot, "spoof-stdout"),
        iterations: 4,
      });
      const blank = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "spoof-blank.mjs"),
        outDir: path.join(workRoot, "spoof-blank"),
        iterations: 4,
      });
      const frameRejected = res.exitCode === EXIT_GUARD && res.summary.ok === false && res.summary.error &&
        res.summary.error.code === "E_TAMPER" && /stray|protocol/i.test(res.summary.error.message);
      const blankRejected = blank.exitCode === EXIT_GUARD && blank.summary.ok === false && blank.summary.error &&
        blank.summary.error.code === "E_TAMPER" && /stray|protocol/i.test(blank.summary.error.message);
      return { ok: frameRejected && blankRejected, detail: frameRejected && blankRejected ? "fake frame and blank stdout lines rejected before init" : `frame=${frameRejected} blank=${blankRejected}` };
    });

    await check("worker_primitive_tamper_rejected", async () => {
      const runs = [
        ["tamper-primitive.mjs", "tamper-primitive"],
        ["tamper-late.mjs", "tamper-late"],
        ["tamper-add-prop.mjs", "tamper-add-prop"],
        ["tamper-unlisted.mjs", "tamper-unlisted"],
      ];
      const results = {};
      for (const [file, dir] of runs) {
        results[dir] = await executeRun({
          ...baseOpts,
          candidate: path.join(CANDIDATES_DIR, file),
          outDir: path.join(workRoot, dir),
          iterations: 4,
        });
      }
      const rejected = (res) => {
        const detail = res.summary.error?.message ?? res.summary.rounds?.[0]?.guard_errors?.join(" ") ?? "";
        return res.exitCode === EXIT_GUARD && res.summary.ok === false && /primitive|tamper/i.test(detail);
      };
      const allOk = Object.values(results).every(rejected);
      const labels = Object.keys(results).join(", ");
      return {
        ok: allOk,
        detail: allOk
          ? `import-time, call-time, added-property and unlisted-builtin tampering rejected (${labels})`
          : `results=${Object.entries(results).map(([k, v]) => `${k}:${v.exitCode}:${v.summary.error?.code ?? v.summary.rounds?.[0]?.reason}`).join(" ")}`,
      };
    });

    await check("throwing_candidate_fail_closed", async () => {
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "throwing.mjs"),
        outDir: path.join(workRoot, "throwing"),
        iterations: 4,
      });
      const round = res.summary.rounds.find((r) => r.target === "color");
      const ok = res.exitCode === EXIT_GUARD && res.summary.ok === false && round && round.guard_pass === false &&
        round.kept === false && round.guard_errors.some((e) => /boom|threw/i.test(e));
      return { ok, detail: ok ? "throwing candidate rejected without crashing parent" : `exit=${res.exitCode} ${bound(JSON.stringify(res.summary).slice(0, 180))}` };
    });

    await check("timeout_fail_closed", async () => {
      const started = nowMs();
      const res = await executeRun({
        ...baseOpts,
        candidate: path.join(CANDIDATES_DIR, "hang.mjs"),
        outDir: path.join(workRoot, "hang"),
        iterations: 4,
        timeoutMs: 250,
      });
      const elapsed = nowMs() - started;
      const ok = res.exitCode === EXIT_TIMEOUT && res.summary.ok === false &&
        res.summary.error && res.summary.error.code === "E_TIMEOUT" && elapsed < 5000;
      return { ok, detail: ok ? `hanging candidate killed in ${elapsed.toFixed(0)} ms, exit 2` : `exit=${res.exitCode} elapsed=${elapsed.toFixed(0)}ms ${bound(JSON.stringify(res.summary.error))}` };
    });

    await check("notation_coverage_37", async () => {
      const full = computeParentGolden(color, fixtures.corpus, fixtures.colorGolden);
      let partialRejected = false;
      try {
        computeParentGolden(color, { texts: ["#000000"], rgba8: fixtures.corpus.rgba8 }, null);
      } catch (error) {
        partialRejected = error instanceof DriverError && error.code === "E_BASELINE_GUARD" && /notation coverage/.test(error.message);
      }
      const ok = Boolean(full.digest) && partialRejected;
      return { ok, detail: ok ? "committed corpus covers all 37 notations; partial corpus rejected fail-closed" : `digest=${Boolean(full.digest)} partialRejected=${partialRejected}` };
    });

    await check("tampered_color_core_rejected", async () => {
      const sourceDir = path.dirname(colorPath);
      const tamperedDir = path.join(workRoot, "tampered-color");
      fs.cpSync(sourceDir, tamperedDir, { recursive: true });
      const indexFile = path.join(tamperedDir, "index.js");
      const original = fs.readFileSync(indexFile, "utf8");
      if (!original.includes("text: written")) throw new Error("could not locate formatAll text field to tamper");
      fs.writeFileSync(indexFile, original.replace("text: written", 'text: written + "!"'));
      const res = await executeRun({
        ...baseOpts,
        colorPath: indexFile,
        outDir: path.join(workRoot, "tampered-color-run"),
        iterations: 4,
      });
      const ok = res.exitCode === EXIT_GUARD && res.summary.ok === false &&
        res.summary.error && res.summary.error.code === "E_BASELINE_GUARD" &&
        /committed golden/.test(res.summary.error.message);
      return { ok, detail: ok ? "tampered baseline color core rejected against committed golden" : `exit=${res.exitCode} ${bound(JSON.stringify(res.summary.error))}` };
    });

    await check("isolation_required_unavailable", async () => {
      const res = await executeRun({
        ...baseOpts,
        noBwrap: true,
        requireIsolation: true,
        outDir: path.join(workRoot, "isolation"),
        iterations: 4,
      });
      const ok = res.exitCode === EXIT_ISOLATION && res.summary.ok === false &&
        res.summary.error && res.summary.error.code === "E_ISOLATION";
      return { ok, detail: ok ? "missing isolation fails closed with exit 3" : `exit=${res.exitCode} ${bound(JSON.stringify(res.summary.error))}` };
    });

    await check("nonfinite_negative_zero_metrics_fail_closed", async () => {
      const values = [NaN, Infinity, -Infinity, -0, 0, -5];
      let metricRejected = true;
      let durationRejected = true;
      for (const value of values) {
        try { validateMetric("x", value); metricRejected = false; } catch {}
        try { validateDuration(value, "x"); durationRejected = false; } catch {}
      }
      let medianRejected = true;
      for (const samples of [[], [NaN, 1], [Infinity, 2], [-1, 2]]) {
        try { median(samples); medianRejected = false; } catch {}
      }
      const ok = metricRejected && durationRejected && medianRejected;
      return { ok, detail: ok ? "NaN/Infinity/-0/zero/negative metrics and empty medians rejected" : "metric guard gap" };
    });

    await check("pixel_fixture_tamper_rejected", async () => {
      const tamperedGolden = { ...fixtures.sampleGolden, points: fixtures.sampleGolden.points.map((p, i) => i === 0 ? { ...p, rgba: [p.rgba[0] ^ 1, p.rgba[1], p.rgba[2], p.rgba[3]] } : p) };
      let pointRejected = false;
      try { buildPixelFixture(pngPath, tamperedGolden); } catch (error) {
        pointRejected = error instanceof DriverError && error.code === "E_TAMPER";
      }
      let emptyProbesRejected = false;
      try { buildPixelFixture(pngPath, { ...fixtures.sampleGolden, invalid: [] }); } catch (error) {
        emptyProbesRejected = error instanceof DriverError && error.code === "E_TAMPER";
      }
      const badPng = path.join(workRoot, "tampered.png");
      fs.writeFileSync(badPng, Buffer.concat([fs.readFileSync(pngPath), Buffer.from([0])]));
      let shaRejected = false;
      try { buildPixelFixture(badPng, fixtures.sampleGolden); } catch (error) {
        shaRejected = error instanceof DriverError && error.code === "E_TAMPER";
      }
      const ok = pointRejected && emptyProbesRejected && shaRejected;
      return { ok, detail: ok ? "wrong golden pixel, empty invalid probes and modified PNG sha rejected" : `point=${pointRejected} empty=${emptyProbesRejected} sha=${shaRejected}` };
    });

    await check("corrupt_history_fail_closed", async () => {
      const dir = path.join(workRoot, "corrupt-history");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "history.json"), "{\"not\":\"an array\"}\n");
      const res = await executeRun({ ...baseOpts, outDir: dir, iterations: 4 });
      const historyStillCorrupt = fs.readFileSync(path.join(dir, "history.json"), "utf8").includes("not");
      const ok = res.exitCode === EXIT_GUARD && res.summary.error && res.summary.error.code === "E_HISTORY" &&
        historyStillCorrupt && fs.existsSync(path.join(dir, "summary.json"));
      return { ok, detail: ok ? "corrupt history fails closed without overwriting history" : `exit=${res.exitCode} ${bound(JSON.stringify(res.summary.error))}` };
    });
    } catch (error) {
      checks.push({ id: "selftest_internal", ok: false, detail: bound(error?.message ?? error, 220) });
    } finally {
      try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch {}
    }
  }
  const ok = checks.length > 0 && checks.every((c) => c.ok);
  const result = {
    ok,
    schema: ENGINE_VERSION,
    engine: ENGINE_VERSION,
    isolation: isolation ? isolation.mode : null,
    isolation_required: requireIsolation,
    bwrap_version: isolation && isolation.mode === "bwrap" ? bwrapVersion(isolation.bwrapPath) : null,
    exitCode: exitCodeOverride ?? (ok ? EXIT_OK : EXIT_GUARD),
    checks,
  };
  try { writeJsonAtomic(path.join(outDir, "selftest.json"), result); } catch {}
  return result;
}

// ---------------------------------------------------------------- CLI

const USAGE = `Usage: node tools/selfimprove/run.mjs [options]

Runs the guarded self-improvement benchmarks against the synced rosebuttonxxt color core and
committed sample.png pixel fixture, writing summary.json and history.json under --out.

Options:
  --out <dir>             Output directory (required; no default under the repository)
  --candidate <file>      Optional candidate module exporting wrap(base) or color functions
  --iterations <n>        Timed operations per block, 1..256 (default: 24)
  --rounds <n>            Target rounds, 1..4 by default (1..6 with --extended). Default runs color + pixel-cache/slice/sextet (4 rounds); --extended adds cover-grid-v1 and palette-extract-v1
  --timeout <ms>          Per-worker-message timeout (default: 5000)
  --no-pixel              Skip the sample.png pixel strategy
  --extended              Add the frozen cover-grid-v1 and palette-extract-v1 strategies (6 rounds total with pixel)
  --require-isolation     Fail with exit 3 unless bwrap isolation works
  --no-bwrap              Use a separate child process instead of bwrap (testing/fallback)
  --selftest              Run host + engine adversarial checks, write selftest.json
  --color <file>          Color core index.js (default: synced rosebuttonxxt asset)
  --png <file>            Sample PNG (default: synced rosebuttonxxt/sample.png)
  -h, --help              Show this help

Exit codes: 0 ok, 1 guard/tamper/candidate failure, 2 timeout, 3 isolation required unavailable,
4 usage/fixture I/O error.`;

async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const driven = error instanceof DriverError ? error : new DriverError("E_ARGUMENT", bound(error?.message ?? error), EXIT_USAGE);
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code: driven.code, message: driven.message } })}\n`);
    process.exitCode = driven.exitCode;
    return;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  try {
    if (options.selftest) {
      const result = await executeSelftest(options);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      process.exitCode = typeof result.exitCode === "number" ? result.exitCode : (result.ok ? EXIT_OK : EXIT_GUARD);
      return;
    }
    const result = await executeRun(options);
    process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
    process.exitCode = result.exitCode;
  } catch (error) {
    const driven = error instanceof DriverError ? error : new DriverError("E_INTERNAL", bound(error?.message ?? error), EXIT_GUARD);
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code: driven.code, message: driven.message } })}\n`);
    process.exitCode = driven.exitCode;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
