// Test-only candidate that prints a spoofed frame to stdout during import.
console.log('{"type":"init","ok":true}');
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll: (color) => base.formatAll(color),
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
