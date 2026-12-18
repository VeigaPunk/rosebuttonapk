// Test-only candidate that adds a property to a worker builtin prototype at import time.
Object.prototype.injectedByCandidate = true;
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
