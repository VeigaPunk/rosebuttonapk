// Test-only throwing candidate.
export function wrap(base) {
  return {
    parseColor() { throw new Error("candidate boom"); },
    formatAll() { throw new Error("candidate boom"); },
    fromRgba8() { throw new Error("candidate boom"); },
  };
}
