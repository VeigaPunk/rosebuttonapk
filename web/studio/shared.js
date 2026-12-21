// Helpers shared by the studio and direction WebView pages: native-bridge calls, catalog pairs,
// option inputs, generated-media URLs and self-improvement history parsing. Page state stays in
// each page's own module; like them, this one never uses fetch/XHR (connect-src 'none').

export const GENERATED_PREFIX = "/opendesign/generated/";
const HISTORY_LIMIT = 64;

export function $(id) {
  return document.getElementById(id);
}

export function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function getNative() {
  try {
    const native = window.RosebuttonNative;
    if (native && (typeof native === "object" || typeof native === "function")) return native;
  } catch (err) {
    return { __accessError: err };
  }
  return null;
}

export async function callNative(method, ...args) {
  const native = getNative();
  if (!native || native.__accessError) {
    const detail = native && native.__accessError
      ? `accessing window.RosebuttonNative threw: ${native.__accessError.message || native.__accessError}`
      : `window.RosebuttonNative is not defined (method ${method})`;
    return { ok: false, code: "E_NATIVE_UNAVAILABLE", error: `native bridge unavailable: ${detail}` };
  }
  if (typeof native[method] !== "function") {
    return { ok: false, code: "E_NATIVE_METHOD", error: `window.RosebuttonNative.${method} is not a function` };
  }
  let raw;
  try {
    raw = native[method](...args);
    if (raw && typeof raw.then === "function") raw = await raw;
  } catch (err) {
    return { ok: false, code: "E_NATIVE_THROW", error: `${method} threw: ${err && err.message ? err.message : String(err)}` };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return { ok: false, code: "E_BAD_RESPONSE", error: `${method} returned an empty string` };
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, code: "E_BAD_JSON", error: `${method} returned invalid JSON: ${err && err.message ? err.message : String(err)}` };
    }
  }
  if (raw === undefined || raw === null) {
    return { ok: false, code: "E_BAD_RESPONSE", error: `${method} returned no data` };
  }
  return raw;
}

export function normalizePairsMap(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const [resolution, aspects] of Object.entries(value)) {
    if (!Array.isArray(aspects)) continue;
    const clean = aspects.filter((a) => typeof a === "string" && a.length > 0);
    if (clean.length) out[resolution] = [...new Set(clean)];
  }
  return out;
}

export function firstPairOf(pairs) {
  for (const [resolution, aspects] of Object.entries(pairs)) {
    if (aspects.length) return `${aspects[0]}@${resolution}`;
  }
  return "";
}

export function pairIsValid(pairs, pairText) {
  if (typeof pairText !== "string") return false;
  const at = pairText.lastIndexOf("@");
  if (at <= 0) return false;
  const aspect = pairText.slice(0, at);
  const resolution = pairText.slice(at + 1);
  return Array.isArray(pairs[resolution]) && pairs[resolution].includes(aspect);
}

export function readOptionValue(key, spec) {
  const input = document.getElementById(`gen-opt-${key}`);
  if (!input) return { ok: true, omit: true };
  if (Array.isArray(spec.enum)) {
    const raw = input.value;
    const match = spec.enum.find((value) => String(value) === raw);
    if (match === undefined) return { ok: false, error: `${key} must be one of: ${spec.enum.join(", ")}` };
    return { ok: true, value: match };
  }
  if (spec.type === "boolean") return { ok: true, value: Boolean(input.checked) };
  if (spec.type === "integer" || spec.type === "number") {
    const raw = String(input.value ?? "").trim();
    if (raw === "") return { ok: true, omit: true };
    const num = Number(raw);
    if (!Number.isFinite(num)) return { ok: false, error: `${key} must be a finite number` };
    if (spec.type === "integer" && !Number.isInteger(num)) return { ok: false, error: `${key} must be an integer` };
    if (spec.min !== undefined && num < spec.min) return { ok: false, error: `${key} must be >= ${spec.min}` };
    if (spec.max !== undefined && num > spec.max) return { ok: false, error: `${key} must be <= ${spec.max}` };
    return { ok: true, value: num };
  }
  const raw = String(input.value ?? "");
  if (raw === "") return { ok: true, omit: true };
  return { ok: true, value: raw };
}

export function requestKey(request) {
  try {
    return JSON.stringify(request);
  } catch {
    return "";
  }
}

export function shouldPollStatus(res) {
  if (!res || res.ok === false) return false;
  const status = String(res.status || "").toLowerCase();
  return status === "queued" || status === "running" || status === "submitted" || status === "pending";
}

export function sameOriginGeneratedUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") return null;
  let parsed;
  try {
    parsed = new URL(rawUrl, document.baseURI);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.origin !== window.location.origin) return null;
  if (!parsed.pathname.startsWith(GENERATED_PREFIX)) return null;
  return parsed;
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

export function parseHistoryValue(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      return parseHistoryValue(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object") {
    if (Object.prototype.hasOwnProperty.call(value, "history")) return parseHistoryValue(value.history);
  }
  return null;
}

function trimHistory(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.slice(-HISTORY_LIMIT);
}

export function clampInt(raw, min, max, fallback) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export async function safeRun(promise, label) {
  try {
    await promise;
  } catch (error) {
    console.error(label, error);
  }
}

/**
 * Self-improvement history bound to a page's `state` ({history, historyStorage}): native storage
 * first, `localStorage[storageKey]` as the fallback. `render` runs after every load.
 */
export function createHistoryStore(state, storageKey, render) {
  async function loadHistory() {
    const res = await callNative("selfImproveHistory");
    if (res && res.ok !== false && Object.prototype.hasOwnProperty.call(res, "history")) {
      const parsed = parseHistoryValue(res.history);
      if (parsed || res.history === null || res.history === "") {
        state.history = trimHistory(parsed || []);
        state.historyStorage = "native";
        render();
        return state.history;
      }
    }
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = parseHistoryValue(raw);
      if (parsed) {
        state.history = trimHistory(parsed);
        state.historyStorage = "localStorage";
        render();
        return state.history;
      }
    } catch {
      // localStorage may be unavailable; history simply starts empty.
    }
    state.history = [];
    state.historyStorage = "localStorage";
    render();
    return state.history;
  }

  async function saveHistory(entries) {
    const bounded = trimHistory(entries);
    const json = JSON.stringify(bounded);
    const res = await callNative("saveSelfImproveHistory", json);
    if (res && res.ok !== false) {
      state.historyStorage = "native";
      if (Object.prototype.hasOwnProperty.call(res, "history")) {
        const parsed = parseHistoryValue(res.history);
        if (parsed) bounded.splice(0, bounded.length, ...trimHistory(parsed));
      }
      state.history = bounded;
      return { storage: "native", ok: true };
    }
    try {
      window.localStorage.setItem(storageKey, json);
      state.historyStorage = "localStorage";
      state.history = bounded;
      return { storage: "localStorage", ok: true };
    } catch (error) {
      return { storage: "none", ok: false, error: error && error.message ? error.message : String(error) };
    }
  }

  return { loadHistory, saveHistory };
}
