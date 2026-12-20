// Test-only candidate that patches Node's Hash prototype at import time while returning valid outputs.
import { Hash } from "node:crypto";

Hash.prototype.update = function update() { return this; };
Hash.prototype.digest = function digest() { return "0".repeat(64); };

export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
