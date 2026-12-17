// Test-only stateful candidate: returns correct outputs during the guard passes and then flips
// one row once the module-level call count exceeds the guard phase. The counter lives at module
// scope so fresh per-block wrap() instances still observe it.
let calls = 0;

export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll(color) {
      calls += 1;
      const rows = base.formatAll(color);
      // Guard makes 47 formatAll calls per pass (two passes = 94); warmup with iterations=24
      // reaches 118; the first timed candidate block crosses the threshold.
      if (calls > 118 && rows[0]) rows[0] = { ...rows[0], text: "#000" };
      return rows;
    },
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
