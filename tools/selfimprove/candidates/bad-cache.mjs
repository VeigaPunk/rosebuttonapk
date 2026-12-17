// Test-only mutation-unsafe candidate: returns shared cached rows/results without cloning.
export function wrap(base) {
  const parseCache = new Map();
  const formatCache = new Map();
  return {
    parseColor(text) {
      if (parseCache.has(text)) return parseCache.get(text);
      const result = base.parseColor(text);
      parseCache.set(text, result);
      return result;
    },
    formatAll(color) {
      const key = JSON.stringify(color);
      if (formatCache.has(key)) return formatCache.get(key);
      const rows = base.formatAll(color);
      formatCache.set(key, rows);
      return rows;
    },
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
