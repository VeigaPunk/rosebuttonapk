// Test-only candidate: wraps every parseColor result in a Proxy so guard validators must reject it.
export function wrap(base) {
  return {
    parseColor(text) {
      return new Proxy(base.parseColor(text), {});
    },
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
