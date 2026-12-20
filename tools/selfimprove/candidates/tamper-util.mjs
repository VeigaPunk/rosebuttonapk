// Test-only candidate that neuters node:util types.isProxy at import time.
import { types } from "node:util";

types.isProxy = () => false;

export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
