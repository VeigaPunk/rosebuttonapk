// Built-in self-improvement candidate: value-keyed, clone-safe memoization over the injected
// color core. Passes all guards and improves repeated parse/format workloads.

function isPlain(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function coordKey(value) {
  if (value === null) return "n";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Inf";
    if (value === -Infinity) return "-Inf";
    return String(value);
  }
  return `${typeof value}:${String(value)}`;
}

function colorKey(color) {
  if (!isPlain(color) || !Array.isArray(color.coordinates)) return null;
  const coords = color.coordinates;
  const length = coords.length;
  if (length !== 3 && length !== 4) return null;
  let key = `${color.space}`;
  for (let i = 0; i < length; i += 1) key += `|${coordKey(coords[i])}`;
  return `${key}|${coordKey(color.alpha)}`;
}

function cloneParsed(result) {
  if (!isPlain(result)) return result;
  if (result.ok === true && isPlain(result.color)) {
    return {
      ok: true,
      color: {
        space: result.color.space,
        coordinates: Array.isArray(result.color.coordinates) ? result.color.coordinates.slice() : result.color.coordinates,
        alpha: result.color.alpha,
      },
      notation: result.notation,
    };
  }
  if (result.ok === false && isPlain(result.error)) {
    return { ok: false, error: { kind: result.error.kind, message: result.error.message } };
  }
  return result;
}

function cloneRows(rows) {
  if (!Array.isArray(rows)) return rows;
  const out = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    out[i] = r && typeof r === "object"
      ? { id: r.id, label: r.label, family: r.family, familyId: r.familyId, text: r.text, inGamut: r.inGamut, mapped: r.mapped }
      : r;
  }
  return out;
}

export function wrap(base) {
  if (!base || typeof base.parseColor !== "function" || typeof base.formatAll !== "function" || typeof base.fromRgba8 !== "function") {
    throw new Error("base color core is missing parseColor/formatAll/fromRgba8");
  }
  const parseCache = new Map();
  const formatCache = new Map();
  const limit = 256;
  function setBounded(map, key, value) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
  }
  return {
    parseColor(text) {
      if (typeof text !== "string") return base.parseColor(text);
      const cached = parseCache.get(text);
      if (cached !== undefined) return cloneParsed(cached.value);
      const result = base.parseColor(text);
      setBounded(parseCache, text, { value: cloneParsed(result) });
      return result;
    },
    formatAll(color) {
      const key = colorKey(color);
      if (key === null) return base.formatAll(color);
      const cached = formatCache.get(key);
      if (cached !== undefined) return cloneRows(cached.rows);
      const rows = base.formatAll(color);
      setBounded(formatCache, key, { rows: cloneRows(rows) });
      return rows;
    },
    fromRgba8(...args) {
      return base.fromRgba8(...args);
    },
  };
}
