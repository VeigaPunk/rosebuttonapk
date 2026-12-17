// Test-only bad candidate: changes one guarded output field (row text).
export function wrap(base) {
  return {
    parseColor: (text) => base.parseColor(text),
    formatAll(color) {
      const rows = base.formatAll(color);
      if (rows[0]) rows[0] = { ...rows[0], text: "#000" };
      return rows;
    },
    fromRgba8: (...args) => base.fromRgba8(...args),
  };
}
