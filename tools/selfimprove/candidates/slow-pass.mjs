// Test-only guard-passing but slower candidate: computes every output twice. It must pass all
// guards and still be rejected for lack of improvement, reverting to baseline.
export function wrap(base) {
  return {
    parseColor(text) {
      base.parseColor(text);
      return base.parseColor(text);
    },
    formatAll(color) {
      base.formatAll(color);
      return base.formatAll(color);
    },
    fromRgba8(...args) {
      base.fromRgba8(...args);
      return base.fromRgba8(...args);
    },
  };
}
