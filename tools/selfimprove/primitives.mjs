// Worker primitive-descriptor snapshots, ported from the rosebutton-agent autoresearch
// substrate. Captured before the base color core and candidate module are imported; any
// replacement, added property, removed property or accessor/attribute change on the snapshotted
// builtins/prototypes (or listed globals) is reported as a tamper reason. Zero dependencies.

import crypto, { Hash as CryptoHash } from "node:crypto";
import { types as utilTypes } from "node:util";

const reflectOwnKeys = Reflect.ownKeys;
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const getPrototypeOf = Object.getPrototypeOf;
const objectIs = Object.is;
const symbolToString = Symbol.prototype.toString;
const reflectApply = Reflect.apply;

function descriptorLabel(key) {
  if (typeof key === "string") return key;
  try {
    return reflectApply(symbolToString, key, []);
  } catch {
    return "<symbol>";
  }
}

function sameDescriptor(left, right) {
  if (
    left.configurable !== right.configurable
    || left.enumerable !== right.enumerable
    || left.writable !== right.writable
  ) {
    return false;
  }
  const leftData = "value" in left;
  const rightData = "value" in right;
  if (leftData !== rightData) return false;
  if (leftData) return objectIs(left.value, right.value);
  return left.get === right.get && left.set === right.set;
}

const snapshots = [];

function snapshotObject(label, object) {
  const keys = reflectOwnKeys(object);
  const descriptors = [];
  for (let index = 0; index < keys.length; index += 1) {
    const descriptor = getOwnPropertyDescriptor(object, keys[index]);
    if (descriptor !== undefined) descriptors.push(descriptor);
  }
  snapshots.push({ label, object, prototype: getPrototypeOf(object), keys, descriptors });
}

const typedArrayPrototype = getPrototypeOf(Uint8Array.prototype);

const SNAPSHOT_TARGETS = [
  ["Object", Object],
  ["Object.prototype", Object.prototype],
  ["Function.prototype", Function.prototype],
  ["Array", Array],
  ["Array.prototype", Array.prototype],
  ["Number", Number],
  ["Number.prototype", Number.prototype],
  ["String", String],
  ["String.prototype", String.prototype],
  ["Boolean", Boolean],
  ["Boolean.prototype", Boolean.prototype],
  ["Symbol", Symbol],
  ["Symbol.prototype", Symbol.prototype],
  ["BigInt", BigInt],
  ["BigInt.prototype", BigInt.prototype],
  ["Math", Math],
  ["JSON", JSON],
  ["Reflect", Reflect],
  ["RegExp", RegExp],
  ["RegExp.prototype", RegExp.prototype],
  ["Date", Date],
  ["Date.prototype", Date.prototype],
  ["Map", Map],
  ["Map.prototype", Map.prototype],
  ["Set", Set],
  ["Set.prototype", Set.prototype],
  ["WeakMap", WeakMap],
  ["WeakMap.prototype", WeakMap.prototype],
  ["WeakSet", WeakSet],
  ["WeakSet.prototype", WeakSet.prototype],
  ["Promise", Promise],
  ["Promise.prototype", Promise.prototype],
  ["Error", Error],
  ["Error.prototype", Error.prototype],
  ["TypeError", TypeError],
  ["RangeError", RangeError],
  ["SyntaxError", SyntaxError],
  ["ArrayBuffer", ArrayBuffer],
  ["ArrayBuffer.prototype", ArrayBuffer.prototype],
  ["DataView", DataView],
  ["DataView.prototype", DataView.prototype],
  ["Uint8Array", Uint8Array],
  ["Uint8Array.prototype", Uint8Array.prototype],
  ["Uint8ClampedArray", Uint8ClampedArray],
  ["Uint8ClampedArray.prototype", Uint8ClampedArray.prototype],
  ["Uint16Array", Uint16Array],
  ["Uint16Array.prototype", Uint16Array.prototype],
  ["Uint32Array", Uint32Array],
  ["Uint32Array.prototype", Uint32Array.prototype],
  ["Int8Array", Int8Array],
  ["Int8Array.prototype", Int8Array.prototype],
  ["Int16Array", Int16Array],
  ["Int16Array.prototype", Int16Array.prototype],
  ["Int32Array", Int32Array],
  ["Int32Array.prototype", Int32Array.prototype],
  ["Float32Array", Float32Array],
  ["Float32Array.prototype", Float32Array.prototype],
  ["Float64Array", Float64Array],
  ["Float64Array.prototype", Float64Array.prototype],
  ["Buffer", Buffer],
  ["Buffer.prototype", Buffer.prototype],
  ["performance", globalThis.performance],
  ["crypto", crypto],
  ["createHash", crypto.createHash],
  ["Hash", CryptoHash],
  ["Hash.prototype", CryptoHash.prototype],
  ["util.types", utilTypes],
  ["util.types.isProxy", utilTypes.isProxy],
];

if (typedArrayPrototype !== null && typeof typedArrayPrototype === "object") {
  SNAPSHOT_TARGETS.push(["%TypedArray%.prototype", typedArrayPrototype]);
}
if (typeof BigInt64Array !== "undefined") {
  SNAPSHOT_TARGETS.push(["BigInt64Array", BigInt64Array], ["BigInt64Array.prototype", BigInt64Array.prototype]);
}
if (typeof BigUint64Array !== "undefined") {
  SNAPSHOT_TARGETS.push(["BigUint64Array", BigUint64Array], ["BigUint64Array.prototype", BigUint64Array.prototype]);
}
if (globalThis.performance) {
  const performancePrototype = getPrototypeOf(globalThis.performance);
  if (performancePrototype !== null && typeof performancePrototype === "object") {
    SNAPSHOT_TARGETS.push(["Performance.prototype", performancePrototype]);
  }
}

for (const [label, object] of SNAPSHOT_TARGETS) {
  if (object !== undefined && object !== null) snapshotObject(label, object);
}

const GLOBAL_NAMES = [
  "Object",
  "Function",
  "Array",
  "Number",
  "String",
  "Boolean",
  "Symbol",
  "BigInt",
  "Math",
  "JSON",
  "Reflect",
  "RegExp",
  "Date",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Error",
  "ArrayBuffer",
  "DataView",
  "Uint8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Uint32Array",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "Buffer",
  "performance",
  "process",
];

const globalSnapshots = [];
for (const name of GLOBAL_NAMES) {
  // Node defines lazy globals (Buffer, performance, process, ...) as accessor properties:
  // capture both the descriptor and the materialized value identity.
  const descriptor = getOwnPropertyDescriptor(globalThis, name);
  const value = descriptor === undefined ? undefined : globalThis[name];
  globalSnapshots.push({ name, descriptor: descriptor ?? null, value });
}

const expectedPerformance = globalThis.performance;
const expectedNow = expectedPerformance ? expectedPerformance.now : undefined;

/** Returns a reason string when any snapshotted builtin/prototype/global was modified, else null. */
export function verifyPrimitives() {
  if (globalThis.performance !== expectedPerformance) return "global performance object was replaced";
  if (expectedPerformance && expectedPerformance.now !== expectedNow) return "performance.now was overridden";

  for (const entry of globalSnapshots) {
    const current = getOwnPropertyDescriptor(globalThis, entry.name);
    if (!entry.descriptor) {
      if (current !== undefined) return `global ${entry.name} was added`;
      continue;
    }
    if (!current || !sameDescriptor(current, entry.descriptor)) {
      return `global ${entry.name} descriptor was modified`;
    }
    if (!objectIs(globalThis[entry.name], entry.value)) {
      return `global ${entry.name} was replaced`;
    }
  }

  for (const snapshot of snapshots) {
    if (!objectIs(getPrototypeOf(snapshot.object), snapshot.prototype)) {
      return `${snapshot.label} prototype was changed`;
    }
    const currentKeys = reflectOwnKeys(snapshot.object);
    if (currentKeys.length !== snapshot.keys.length) {
      return `${snapshot.label} properties were changed`;
    }
    for (let index = 0; index < snapshot.keys.length; index += 1) {
      const key = snapshot.keys[index];
      if (currentKeys[index] !== key) {
        return `${snapshot.label}.${descriptorLabel(key)} was changed`;
      }
      const current = getOwnPropertyDescriptor(snapshot.object, key);
      const expected = snapshot.descriptors[index];
      if (current === undefined || !sameDescriptor(current, expected)) {
        return `${snapshot.label}.${descriptorLabel(key)} was modified`;
      }
    }
  }
  return null;
}
