// Test-only timeout candidate: never returns from formatAll.
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll() { for (;;) {} },
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
