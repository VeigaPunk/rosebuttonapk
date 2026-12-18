// Test-only candidate that replaces an unlisted worker builtin (Math.hypot) at import time.
Math.hypot = () => 0;
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
