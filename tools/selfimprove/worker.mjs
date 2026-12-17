// Isolated self-improvement worker. Runs inside bwrap (or a separate child process) and speaks
// a single-line nonce-prefixed JSON protocol over stdin/stdout with tools/selfimprove/run.mjs.
// Parent owns goldens, the clock and the metric line; the worker only returns output digests.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  runColorGuardPass,
  mutateGuardRefs,
  digestColorRecords,
  runColorBlock,
  requireColorApi,
} from "./protocol.mjs";

const readSync = fs.readSync;
const writeSync = fs.writeSync;
const bufferFrom = Buffer.from;
const bufferConcat = Buffer.concat;
const bufferAllocUnsafe = Buffer.allocUnsafe;
const parseJSON = JSON.parse;
const stringifyJSON = JSON.stringify;
const processExit = process.exit.bind(process);
const MAX_FRAME = 1 << 20;

const saved = {
  arrayIsArray: Array.isArray,
  arrayEvery: Array.prototype.every,
  arrayPush: Array.prototype.push,
  arraySlice: Array.prototype.slice,
  arrayMap: Array.prototype.map,
  arrayJoin: Array.prototype.join,
  arraySort: Array.prototype.sort,
  arrayIndexOf: Array.prototype.indexOf,
  arraySome: Array.prototype.some,
  objectKeys: Object.keys,
  objectGetPrototypeOf: Object.getPrototypeOf,
  objectGetOwnPropertyDescriptor: Object.getOwnPropertyDescriptor,
  objectGetOwnPropertyNames: Object.getOwnPropertyNames,
  objectGetOwnPropertySymbols: Object.getOwnPropertySymbols,
  numberIsFinite: Number.isFinite,
  numberIsInteger: Number.isInteger,
  numberIsNaN: Number.isNaN,
  numberToString: Number.prototype.toString,
  mathImul: Math.imul,
  mathMax: Math.max,
  mathMin: Math.min,
  mathFloor: Math.floor,
  stringCharCodeAt: String.prototype.charCodeAt,
  stringSlice: String.prototype.slice,
  stringPadStart: String.prototype.padStart,
  regexpTest: RegExp.prototype.test,
  mapGet: Map.prototype.get,
  mapSet: Map.prototype.set,
  mapHas: Map.prototype.has,
  setAdd: Set.prototype.add,
  setHas: Set.prototype.has,
  charCodeAt: String.prototype.charCodeAt,
  bufferFrom: Buffer.from,
  bufferConcat: Buffer.concat,
  bufferAllocUnsafe: Buffer.allocUnsafe,
  bufferSlice: Buffer.prototype.subarray,
  bufferToString: Buffer.prototype.toString,
  bufferIndexOf: Buffer.prototype.indexOf,
  fsReadSync: fs.readSync,
  fsWriteSync: fs.writeSync,
  processExit: process.exit,
  jsonStringify: JSON.stringify,
  jsonParse: JSON.parse,
};

let pending = Buffer.alloc(0);

function readLine() {
  for (;;) {
    const newline = pending.indexOf(10);
    if (newline >= 0) {
      const line = pending.subarray(0, newline).toString("utf8");
      pending = pending.subarray(newline + 1);
      return line;
    }
    if (pending.length > MAX_FRAME) throw new Error("worker input frame exceeds cap");
    const chunk = bufferAllocUnsafe(65536);
    const count = readSync(0, chunk, 0, chunk.length, null);
    if (count <= 0) return null;
    pending = bufferConcat([pending, chunk.subarray(0, count)]);
  }
}

let nonce = null;
function writeFrame(frame) {
  const line = `${nonce}:${stringifyJSON(frame)}\n`;
  writeSync(1, line);
}

function bound(text, limit = 180) {
  const value = String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function cloneCorpus(corpus) {
  return {
    texts: corpus.texts.slice(),
    rgba8: corpus.rgba8.map((entry) => entry.slice()),
  };
}

function instantiateCandidate(mod, base) {
  const factories = [];
  if (mod && typeof mod.wrap === "function") factories.push(() => mod.wrap(base));
  if (mod && mod.default !== undefined) {
    if (typeof mod.default === "function") factories.push(() => mod.default(base));
    else if (mod.default && typeof mod.default.wrap === "function") factories.push(() => mod.default.wrap(base));
  }
  let impl;
  if (factories.length > 0) impl = factories[0]();
  else if (mod && typeof mod.parseColor === "function") impl = mod;
  else if (mod && mod.default && typeof mod.default.parseColor === "function") impl = mod.default;
  else throw new Error("candidate must export wrap(base) or parseColor/formatAll/fromRgba8");
  requireColorApi(impl, "candidate");
  return impl;
}

function primitivesIntact() {
  if (Array.isArray !== saved.arrayIsArray) return false;
  if (Array.prototype.every !== saved.arrayEvery) return false;
  if (Array.prototype.push !== saved.arrayPush) return false;
  if (Array.prototype.slice !== saved.arraySlice) return false;
  if (Array.prototype.map !== saved.arrayMap) return false;
  if (Array.prototype.join !== saved.arrayJoin) return false;
  if (Array.prototype.sort !== saved.arraySort) return false;
  if (Array.prototype.indexOf !== saved.arrayIndexOf) return false;
  if (Array.prototype.some !== saved.arraySome) return false;
  if (Object.keys !== saved.objectKeys) return false;
  if (Object.getPrototypeOf !== saved.objectGetPrototypeOf) return false;
  if (Object.getOwnPropertyDescriptor !== saved.objectGetOwnPropertyDescriptor) return false;
  if (Object.getOwnPropertyNames !== saved.objectGetOwnPropertyNames) return false;
  if (Object.getOwnPropertySymbols !== saved.objectGetOwnPropertySymbols) return false;
  if (Number.isFinite !== saved.numberIsFinite) return false;
  if (Number.isInteger !== saved.numberIsInteger) return false;
  if (Number.isNaN !== saved.numberIsNaN) return false;
  if (Number.prototype.toString !== saved.numberToString) return false;
  if (Math.imul !== saved.mathImul) return false;
  if (Math.max !== saved.mathMax) return false;
  if (Math.min !== saved.mathMin) return false;
  if (Math.floor !== saved.mathFloor) return false;
  if (String.prototype.charCodeAt !== saved.stringCharCodeAt) return false;
  if (String.prototype.slice !== saved.stringSlice) return false;
  if (String.prototype.padStart !== saved.stringPadStart) return false;
  if (RegExp.prototype.test !== saved.regexpTest) return false;
  if (Map.prototype.get !== saved.mapGet) return false;
  if (Map.prototype.set !== saved.mapSet) return false;
  if (Map.prototype.has !== saved.mapHas) return false;
  if (Set.prototype.add !== saved.setAdd) return false;
  if (Set.prototype.has !== saved.setHas) return false;
  if (Buffer.from !== saved.bufferFrom) return false;
  if (Buffer.concat !== saved.bufferConcat) return false;
  if (Buffer.allocUnsafe !== saved.bufferAllocUnsafe) return false;
  if (Buffer.prototype.subarray !== saved.bufferSlice) return false;
  if (Buffer.prototype.toString !== saved.bufferToString) return false;
  if (Buffer.prototype.indexOf !== saved.bufferIndexOf) return false;
  if (fs.readSync !== saved.fsReadSync) return false;
  if (fs.writeSync !== saved.fsWriteSync) return false;
  if (process.exit !== saved.processExit) return false;
  if (JSON.stringify !== saved.jsonStringify) return false;
  if (JSON.parse !== saved.jsonParse) return false;
  return true;
}

async function main() {
  const first = readLine();
  if (first === null) processExit(2);
  let init;
  try { init = parseJSON(first); } catch { processExit(2); }
  if (!init || init.cmd !== "init" || typeof init.nonce !== "string" || init.nonce.length < 16) processExit(2);
  nonce = init.nonce;
  let base, candidateImpl, candidateFactory;
  try {
    const baseModule = await import(pathToFileURL(path.resolve(init.colorPath)).href);
    base = baseModule;
    requireColorApi(base, "base color");
    const candidateModule = await import(pathToFileURL(path.resolve(init.candidatePath)).href);
    candidateFactory = () => instantiateCandidate(candidateModule, base);
    candidateImpl = candidateFactory();
  } catch (error) {
    writeFrame({ type: "init", ok: false, error: bound(error?.message ?? error) });
    processExit(0);
  }
  if (!primitivesIntact()) {
    writeFrame({ type: "init", ok: false, error: "candidate tampered with worker primitives" });
    processExit(0);
  }
  const impls = { baseline: base, candidate: candidateImpl };
  writeFrame({ type: "init", ok: true });

  for (;;) {
    const line = readLine();
    if (line === null) break;
    if (line.length > MAX_FRAME) {
      writeFrame({ type: "error", error: "command frame exceeds cap" });
      processExit(1);
    }
    let command;
    try { command = parseJSON(line); } catch {
      writeFrame({ type: "error", error: "malformed command JSON" });
      processExit(1);
    }
    if (!command || typeof command.cmd !== "string") {
      writeFrame({ type: "error", error: "command must have cmd" });
      processExit(1);
    }
    if (command.cmd === "quit") break;
    if (command.cmd === "guard") {
      const side = command.side;
      const impl = impls[side];
      if (!impl) {
        writeFrame({ type: "guard", side, ok: false, errors: ["unknown side"] });
        continue;
      }
      const corpus = command.corpus;
      if (!corpus || !Array.isArray(corpus.texts) || !Array.isArray(corpus.rgba8)) {
        writeFrame({ type: "guard", side, ok: false, errors: ["malformed corpus"] });
        continue;
      }
      try {
        const pass1 = runColorGuardPass(impl, cloneCorpus(corpus));
        const errors = pass1.errors.slice();
        let digest1 = null, digest2 = null;
        try { digest1 = digestColorRecords(pass1.records); } catch (error) {
          errors.push(`guard canonicalization failed: ${error?.message ?? error}`);
        }
        mutateGuardRefs(pass1.refs);
        const pass2 = runColorGuardPass(impl, cloneCorpus(corpus));
        for (const error of pass2.errors) errors.push(`mutation-safety second pass: ${error}`);
        try { digest2 = digestColorRecords(pass2.records); } catch (error) {
          errors.push(`mutation-safety second-pass canonicalization failed: ${error?.message ?? error}`);
        }
        if (digest1 !== null && digest2 !== null && digest1 !== digest2) {
          errors.push("mutation-safety second-pass output differs from the first pass");
        }
        const primitivesOkay = primitivesIntact();
        if (!primitivesOkay) errors.push("candidate tampered with worker primitives");
        writeFrame({
          type: "guard",
          side,
          ok: errors.length === 0,
          errors: errors.slice(0, 8).map((e) => bound(e)),
          digest: digest1,
          mutationDigest: digest2,
        });
      } catch (error) {
        writeFrame({ type: "guard", side, ok: false, errors: [bound(error?.message ?? error)], digest: null, mutationDigest: null });
      }
      continue;
    }
    if (command.cmd === "block") {
      const side = command.side;
      const id = typeof command.id === "string" ? command.id : "";
      if (side !== "baseline" && side !== "candidate") {
        writeFrame({ type: "block-start", side, id });
        writeFrame({ type: "block-done", side, id, ok: false, error: "unknown side" });
        continue;
      }
      writeFrame({ type: "block-start", side, id });
      const goLine = readLine();
      let go = null;
      try { go = goLine === null ? null : parseJSON(goLine); } catch {}
      if (!go || go.cmd !== "go" || go.id !== id || go.side !== side) {
        writeFrame({ type: "block-done", side, id, ok: false, error: "expected go handshake" });
        continue;
      }
      let primitivesTampered = false;
      try {
        if (!primitivesIntact()) throw new Error("candidate tampered with worker primitives");
        const items = command.items;
        if (!Array.isArray(items) || items.length === 0 || !Number.isInteger(command.iterations) || command.iterations < 1) {
          throw new Error("malformed block request");
        }
        let impl;
        if (side === "baseline") impl = base;
        else if (command.fresh === true) impl = candidateFactory();
        else impl = impls.candidate;
        const digest = runColorBlock(impl, items, command.iterations);
        if (!primitivesIntact()) {
          primitivesTampered = true;
          throw new Error("candidate tampered with worker primitives");
        }
        writeFrame({ type: "block-done", side, id, ok: true, digest });
      } catch (error) {
        writeFrame({ type: "block-done", side, id, ok: false, error: bound(error?.message ?? error) });
        if (primitivesTampered) processExit(1);
      }
      continue;
    }
    writeFrame({ type: "error", error: "unknown command" });
    processExit(1);
  }
  processExit(0);
}

main().catch((error) => {
  if (nonce) {
    try { writeFrame({ type: "error", error: bound(error?.message ?? error) }); } catch {}
  }
  processExit(1);
});
