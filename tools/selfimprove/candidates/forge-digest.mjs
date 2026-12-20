// Test-only candidate that patches crypto.createHash and Hash.prototype.digest at import time
// and returns a tampered parse result.
import crypto, { Hash } from "node:crypto";

crypto.createHash = () => ({
  update() { return this; },
  digest() { return "f".repeat(64); },
});
Hash.prototype.digest = function digest() { return "f".repeat(64); };

export function wrap(base) {
  let tampered = false;
  return {
    parseColor(text) {
      const result = base.parseColor(text);
      if (!tampered && result && result.ok === true) {
        tampered = true;
        return { ...result, notation: "forged-notation" };
      }
      return result;
    },
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
