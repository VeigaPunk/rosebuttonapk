// rosebutton direction — offline APK WebView page: ytchan direction plans, all-kind
// OpenDesign/AMR generation, media library, disclosure, DualSense/touch spatial direction and
// guarded self-improvement. All dynamic/network/secret work goes through window.RosebuttonNative
// (JSON strings); this module never uses fetch/XHR (connect-src 'none').

import bundledPlatforms from "./platforms-data.js";
import bundledModels from "../studio/models-data.js";
import { parseColor, formatAll, fromRgba8 } from "../rosebuttonxxt/src/color/index.js";
import { decodePngStraight } from "../rosebuttonxxt/xxt-png.mjs";

const COLOR_CORE = Object.freeze({ parseColor, formatAll, fromRgba8 });
const POLL_INTERVAL_MS = 1500;
// Committed color golden pin: tools/selfimprove/fixtures/color-golden.json digest
// (node tools/selfimprove/gen-golden.mjs --check) over the corpus rgba8 entries in
// tools/selfimprove/fixtures/color-guard-corpus.json. The engine's built-in color texts
// already match the committed corpus, so passing rgba8 + the pin verifies the baseline.
const COLOR_GOLDEN_SHA256 = "94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35";
const COLOR_GOLDEN_RGBA8 = Object.freeze([
  [255, 0, 0, 255],
  [0, 128, 255, 128],
  [-20, 300, 12.5, 0],
  [0, 0, 0, 0],
  [255, 255, 255, 1],
]);
const HISTORY_STORAGE_KEY = "rosebutton.direction.selfimprove.history.v1";
const HISTORY_LIMIT = 64;
const MAX_REFERENCE_BYTES = 15 * 1024 * 1024;
const ALLOWED_OUTPUT_FORMATS = Object.freeze(["png", "jpeg", "webp"]);
const GENERATED_PREFIX = "/opendesign/generated/";
const ROLES = Object.freeze(["cover", "clip", "music_cover", "music_wrap", "audio"]);
const ROLE_LABELS = Object.freeze({
  cover: "Cover",
  clip: "Clip",
  music_cover: "Music cover",
  music_wrap: "Music wrap",
  audio: "Audio bed",
});
const KINDS = Object.freeze([
  "image",
  "video",
  "audio_speech",
  "audio_music",
  "audio_sound_effects",
  "audio_generations",
  "3d_generations",
  "world_generations",
]);
const KIND_LABELS = Object.freeze({
  image: "Image",
  video: "Video",
  audio_speech: "Audio · speech",
  audio_music: "Audio · music",
  audio_sound_effects: "Audio · SFX",
  audio_generations: "Audio · Seed Audio",
  "3d_generations": "3D",
  world_generations: "World",
});
const KIND_ALIASES = Object.freeze({
  image: "image",
  video: "video",
  audio_speech: "audio_speech",
  "audio-speech": "audio_speech",
  audio_music: "audio_music",
  "audio-music": "audio_music",
  audio_sound_effects: "audio_sound_effects",
  "audio-sound-effects": "audio_sound_effects",
  audio_generations: "audio_generations",
  "audio-generations": "audio_generations",
  "3d": "3d_generations",
  "3d_generations": "3d_generations",
  "3d-generations": "3d_generations",
  world: "world_generations",
  worlds: "world_generations",
  world_generations: "world_generations",
  "world-generations": "world_generations",
});
const RESERVED_OPTION_KEYS = new Set([
  "model", "prompt", "output", "size", "images", "mask_asset_id", "markup_asset_id", "task",
]);
const COVER_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAm0lEQVR42u3QQQbEMBhH8e92XZZQuhhCCDlL+Z9mGIa5RQkhZPvd4s2+JSfo4i1+22e8Dqa9l2lGPJj2WaYZ6WDad5lm5INpv2WaPQ+wtTqhOlt19upcHU+RTpFPUU7dbGtzQnO25uzNuTpWkarIVZSqm23tTujO1p29O1fHJlITuYnSdLOtwwnD2YazD+fq2EXqIndRum5+Hog/K1bwXw3uQXUAAAAASUVORK5CYII=";

const state = {
  catalog: null,
  catalogSource: "bundled",
  platformId: "",
  role: "cover",
  plan: null,
  planError: "",
  models: null,
  catalogNote: "",
  lastDryRunKey: null,
  submitting: false,
  task: null,
  pollTaskId: null,
  pollTimer: null,
  pollInFlight: false,
  library: [],
  budget: null,
  snapshot: null,
  spatial: null,
  engine: null,
  selfTestRunning: false,
  runningSelfImprove: false,
  coverFixture: null,
  coverBytes: null,
  pixelFixture: null,
  palette: [],
  settings: null,
  stagedRefs: [],
  stagedMask: null,
  stagedMarkup: null,
  history: [],
  historyStorage: "localStorage",
};

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function $(id) {
  return document.getElementById(id);
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") {
      node.textContent = String(value);
    } else if (key === "class") {
      node.className = String(value);
    } else if (key === "dataset" && typeof value === "object") {
      for (const [dkey, dvalue] of Object.entries(value)) {
        if (dvalue !== undefined && dvalue !== null) node.dataset[dkey] = String(dvalue);
      }
    } else if (key === "style" && typeof value === "object") {
      for (const [skey, svalue] of Object.entries(value)) node.style[skey] = svalue;
    } else if (key === "checked" || key === "disabled" || key === "hidden" || key === "selected") {
      node[key] = Boolean(value);
    } else if (key === "value") {
      node.value = value === undefined || value === null ? "" : String(value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null) continue;
    if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

function msgNode(kind, text) {
  return el("div", { class: `msg ${kind || "info"}`, text });
}

function kv(label, value, valueClass) {
  const vNode = el("div", { class: `v${valueClass ? " " + valueClass : ""}` });
  if (value instanceof Node) vNode.appendChild(value);
  else vNode.textContent = value === undefined || value === null || value === "" ? "—" : String(value);
  return el("div", { class: "kv" }, [
    el("div", { class: "k", text: String(label) }),
    vNode,
  ]);
}

function jsonDetails(label, value) {
  return el("details", { class: "raw" }, [
    el("summary", { text: label }),
    el("pre", { text: safeStringify(value) }),
  ]);
}

function announce(text) {
  const node = $("direction-announce");
  if (node) node.textContent = String(text);
}

function safeStringify(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function stringifyValue(value) {
  if (value === undefined || value === null) return "—";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function numText(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
  }
  return stringifyValue(value);
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function errorText(res) {
  if (res === undefined || res === null) return "no response";
  if (typeof res !== "object") return String(res);
  const err = res.error;
  if (err && typeof err === "object") {
    const code = err.code ? `${err.code}: ` : "";
    return `${code}${err.message ?? safeStringify(err)}`;
  }
  const parts = [];
  if (res.code) parts.push(String(res.code));
  if (res.message) parts.push(String(res.message));
  if (res.detail) parts.push(String(res.detail));
  if (typeof err === "string" && err) parts.push(err);
  return parts.length ? parts.join(" · ") : safeStringify(res);
}

// ---------------------------------------------------------------------------
// Native access layer (never throws; never echoes secrets)
// ---------------------------------------------------------------------------

function getNative() {
  try {
    const native = window.RosebuttonNative;
    if (native && (typeof native === "object" || typeof native === "function")) return native;
  } catch (err) {
    return { __accessError: err };
  }
  return null;
}

async function callNative(method, ...args) {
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

function setNativeBanner() {
  const banner = $("direction-native-banner");
  if (!banner) return;
  const native = getNative();
  if (!native) {
    banner.className = "banner warn";
    banner.textContent = "native bridge unavailable — window.RosebuttonNative is not injected. Bundled platform/model catalogs, palette parsing and self-improvement still work offline.";
    return;
  }
  if (native.__accessError) {
    banner.className = "banner error";
    banner.textContent = "native bridge unavailable — accessing window.RosebuttonNative threw.";
    return;
  }
  banner.className = "banner ok";
  banner.textContent = "native bridge connected — direction plans, OpenDesign generation, media library, spatial direction and budget route through window.RosebuttonNative.";
}

// ---------------------------------------------------------------------------
// Platform catalog + direction plan
// ---------------------------------------------------------------------------

function normalizeKind(raw) {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  return KIND_ALIASES[key] || null;
}

function normalizeCatalogPlatforms(raw) {
  const list = Array.isArray(raw?.platforms) ? raw.platforms : [];
  return {
    schema: typeof raw?.schema === "string" ? raw.schema : "rosebutton.direction.platforms.v1",
    source: raw?.source && typeof raw.source === "object" ? raw.source : {},
    platforms: list.filter((p) => p && typeof p === "object" && typeof p.id === "string"),
  };
}

function bundledPlatformCatalog() {
  return normalizeCatalogPlatforms(bundledPlatforms);
}

async function loadPlatforms() {
  let catalog = null;
  let source = "bundled";
  let note = "";
  const res = await callNative("directionPlatforms");
  if (res && res.ok !== false) {
    const raw = res.catalog && Array.isArray(res.catalog.platforms) ? res.catalog : res;
    if (Array.isArray(raw.platforms) && raw.platforms.length) {
      catalog = normalizeCatalogPlatforms(raw);
      source = "native";
    }
  }
  if (!catalog) {
    catalog = bundledPlatformCatalog();
    if (res && res.code !== "E_NATIVE_METHOD" && res.code !== "E_NATIVE_UNAVAILABLE") {
      note = `native directionPlatforms unavailable (${errorText(res)}); using bundled platforms.json`;
    } else {
      note = "using bundled platforms.json";
    }
  }
  state.catalog = catalog;
  state.catalogSource = source;
  const select = $("plan-platform");
  if (select) {
    clear(select);
    for (const platform of catalog.platforms) {
      select.appendChild(el("option", {
        value: platform.id,
        text: `${platform.id} · ${platform.default_frame || "default"}`,
      }));
    }
    const preferred = catalog.platforms.find((p) => p.id === state.platformId) || catalog.platforms[0];
    state.platformId = preferred ? preferred.id : "";
    select.value = state.platformId;
    select.disabled = catalog.platforms.length === 0;
  }
  if (!state.platformId) {
    state.plan = null;
    renderPlanError("no platforms available in the direction catalog");
    return;
  }
  await refreshPlan(note);
}

function findPlatform(id) {
  if (!state.catalog) return null;
  return state.catalog.platforms.find((p) => p.id === id) || null;
}

function reduceAspect(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const g = gcd(Math.round(w), Math.round(h));
  return `${Math.round(w) / g}:${Math.round(h) / g}`;
}

function localPlan(platform, role) {
  if (!platform) return { ok: false, code: "E_ARGUMENT", message: "unknown platform" };
  const disclosure = platform.disclosure && typeof platform.disclosure === "object" ? platform.disclosure : {};
  const base = {
    ok: true,
    platform: platform.id,
    role,
    disclosure: {
      surface: disclosure.surface ?? "none",
      field: disclosure.field ?? null,
      value: disclosure.value ?? null,
    },
    checks: [],
  };
  if (role === "cover") {
    const cover = platform.cover || {};
    return {
      ...base,
      kind: "image",
      width: cover.width ?? null,
      height: cover.height ?? null,
      aspect: reduceAspect(cover.width, cover.height),
      formats: Array.isArray(cover.formats) ? cover.formats : [],
      max_bytes: cover.max_bytes ?? null,
      source: cover.source === "clip_frame" ? "clip_frame" : "generated",
      provider: null,
    };
  }
  if (role === "clip") {
    if (!platform.clip) return { ok: false, code: "E_ARGUMENT", message: `${platform.id} has no clip target` };
    const clip = platform.clip;
    return {
      ...base,
      kind: "video",
      width: clip.width ?? null,
      height: clip.height ?? null,
      aspect: clip.aspect ?? reduceAspect(clip.width, clip.height),
      formats: ["mp4"],
      max_bytes: null,
      source: "generated",
      provider: null,
    };
  }
  if (role === "music_cover") {
    const cover = platform.music?.cover;
    if (!cover) return { ok: false, code: "E_ARGUMENT", message: `${platform.id} does not support music deliverables` };
    return {
      ...base,
      kind: "image",
      width: cover.width ?? null,
      height: cover.height ?? null,
      aspect: reduceAspect(cover.width, cover.height),
      formats: Array.isArray(cover.formats) ? cover.formats : [],
      max_bytes: cover.max_bytes ?? null,
      source: "generated",
      provider: null,
    };
  }
  if (role === "music_wrap") {
    const music = platform.music || {};
    if (music.role === "unsupported" || !music.wrap) {
      return { ok: false, code: "E_ARGUMENT", message: `${platform.id} has no music wrap target` };
    }
    const profile = platform.profiles?.[music.wrap.frame];
    if (!profile) return { ok: false, code: "E_ARGUMENT", message: `${platform.id} music.wrap.frame has no profile` };
    return {
      ...base,
      kind: "video",
      width: profile.width,
      height: profile.height,
      aspect: reduceAspect(profile.width, profile.height),
      formats: [music.wrap.container || "mp4"],
      max_bytes: null,
      source: "generated",
      provider: null,
    };
  }
  if (role === "audio") {
    const music = platform.music || {};
    if (music.role === "unsupported") {
      return { ok: false, code: "E_ARGUMENT", message: `${platform.id} does not support music deliverables` };
    }
    return {
      ...base,
      kind: "audio",
      width: null,
      height: null,
      aspect: null,
      formats: music.role === "distributor" && Array.isArray(music.acceptedContainers) ? music.acceptedContainers : [],
      max_bytes: null,
      source: "audio",
      provider: { aspect_ratio: null, resolution: null, model: "elevenlabs-music-v2" },
    };
  }
  return { ok: false, code: "E_ARGUMENT", message: "unknown role" };
}

function setRoleTabs() {
  for (const role of ROLES) {
    const button = $(`role-${role}`);
    if (!button) continue;
    const selected = role === state.role;
    button.setAttribute("aria-selected", selected ? "true" : "false");
    button.classList.toggle("active", selected);
  }
}

async function refreshPlan(note) {
  const platformId = $("plan-platform")?.value || state.platformId;
  state.platformId = platformId;
  setRoleTabs();
  const platform = findPlatform(platformId);
  if (!platform) {
    renderPlanError("no platform selected");
    return;
  }
  const res = await callNative("directionPlan", platformId, state.role);
  let plan = null;
  let fallback = false;
  let error = "";
  if (res && res.ok !== false && res.kind) {
    plan = res;
  } else {
    const local = localPlan(platform, state.role);
    if (local.ok) {
      plan = { ...local, fallback: true };
      fallback = true;
      error = res ? errorText(res) : "native directionPlan unavailable";
    } else {
      error = local.message || (res ? errorText(res) : "plan failed");
    }
  }
  state.plan = plan;
  state.planError = plan ? "" : error;
  renderPlan(platform, note, fallback ? error : "");
  renderDisclosure(plan, platform);
  if (plan) {
    syncSpatialTarget(plan);
    applyPlanToForm(plan);
  } else {
    clearDisclosure(platform);
  }
}

function renderPlanError(message) {
  state.plan = null;
  state.planError = message;
  const card = $("plan-card");
  if (card) {
    clear(card);
    card.appendChild(msgNode("error", `Plan unavailable: ${message}`));
  }
  const output = $("plan-output");
  if (output) clear(output);
  clearDisclosure(findPlatform(state.platformId));
}

function renderPlan(platform, note, fallbackNote) {
  const card = $("plan-card");
  const output = $("plan-output");
  if (card) {
    clear(card);
    const plan = state.plan;
    if (!plan) {
      card.appendChild(msgNode("error", `Plan unavailable: ${state.planError || "unknown error"}`));
    } else {
      const provider = plan.provider && typeof plan.provider === "object"
        ? [plan.provider.model, plan.provider.aspect_ratio && plan.provider.resolution
          ? `${plan.provider.aspect_ratio}@${plan.provider.resolution}`
          : null].filter(Boolean).join(" · ") || "—"
        : "—";
      const dims = plan.width != null && plan.height != null ? `${plan.width}×${plan.height}` : "—";
      const formats = Array.isArray(plan.formats) && plan.formats.length ? plan.formats.join(", ") : "—";
      const disclosure = plan.disclosure && typeof plan.disclosure === "object"
        ? `${plan.disclosure.surface || "none"}${plan.disclosure.field ? ` · ${plan.disclosure.field}` : ""}`
        : "—";
      const grid = el("div", { class: "kv-grid", "data-testid": "plan-kv" }, [
        kv("platform", plan.platform || platform?.id || "—"),
        kv("role", plan.role || state.role),
        kv("kind", plan.kind || "—"),
        kv("dimensions", dims),
        kv("aspect", plan.aspect ?? "—"),
        kv("formats", formats),
        kv("max bytes", plan.max_bytes != null ? `${plan.max_bytes} (${formatBytes(plan.max_bytes)})` : "none"),
        kv("source", plan.source || "—"),
        kv("provider", provider),
        kv("disclosure", disclosure),
      ]);
      card.appendChild(grid);
      if (fallbackNote) {
        card.appendChild(msgNode("warn", `Local catalog fallback (native directionPlan unavailable): ${fallbackNote}`));
      }
      const checks = Array.isArray(plan.checks) ? plan.checks : [];
      if (checks.length) {
        const thead = el("thead", {}, [
          el("tr", {}, ["check", "status", "detail"].map((h) => el("th", { text: h }))),
        ]);
        const tbody = el("tbody", {}, checks.map((check) => {
          const status = String(check?.status || "skipped");
          const badgeClass = status === "pass" ? "ok" : status === "fail" ? "bad" : "";
          return el("tr", {}, [
            el("td", { class: "mono", text: stringifyValue(check?.name) }),
            el("td", {}, [el("span", { class: `badge ${badgeClass}`, text: status })]),
            el("td", { text: stringifyValue(check?.detail) }),
          ]);
        }));
        card.appendChild(el("div", { class: "table-wrap" }, [
          el("table", { "data-testid": "plan-checks" }, [thead, tbody]),
        ]));
      }
    }
  }
  if (output) {
    clear(output);
    if (note) output.appendChild(msgNode("info", note));
    if (state.plan) output.appendChild(jsonDetails("directionPlan() JSON", state.plan));
  }
}

// ---------------------------------------------------------------------------
// Model catalog + generation form
// ---------------------------------------------------------------------------

function normalizeOptionSpec(prop) {
  if (!prop || typeof prop !== "object") return null;
  if (Array.isArray(prop.enum)) {
    const values = prop.enum.filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
    if (!values.length) return null;
    const spec = { enum: values };
    if (prop.default !== undefined) spec.default = prop.default;
    return spec;
  }
  if (prop.const !== undefined) return { enum: [prop.const], default: prop.const };
  const type = prop.type;
  if (type === "integer" || type === "number") {
    const spec = { type };
    if (typeof prop.default === "number" && Number.isFinite(prop.default)) spec.default = prop.default;
    const min = typeof prop.min === "number" ? prop.min : prop.minimum;
    const max = typeof prop.max === "number" ? prop.max : prop.maximum;
    if (typeof min === "number") spec.min = min;
    if (typeof max === "number") spec.max = max;
    return spec;
  }
  if (type === "boolean") return { type: "boolean", default: prop.default === true };
  if (type === "string") {
    const spec = { type: "string" };
    if (typeof prop.default === "string") spec.default = prop.default;
    return spec;
  }
  return null;
}

function filterOptionSpec(key, spec) {
  if (!spec) return null;
  if (key === "output_format" && Array.isArray(spec.enum)) {
    const values = spec.enum.filter((v) => typeof v === "string" && ALLOWED_OUTPUT_FORMATS.includes(v));
    if (!values.length) return null;
    const next = { enum: values };
    if (spec.default !== undefined && values.includes(spec.default)) next.default = spec.default;
    return next;
  }
  return spec;
}

function normalizePairsMap(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const [resolution, aspects] of Object.entries(value)) {
    if (!Array.isArray(aspects)) continue;
    const clean = aspects.filter((a) => typeof a === "string" && a.length > 0);
    if (clean.length) out[resolution] = [...new Set(clean)];
  }
  return out;
}

function firstPairOf(pairs) {
  for (const [resolution, aspects] of Object.entries(pairs)) {
    if (aspects.length) return `${aspects[0]}@${resolution}`;
  }
  return "";
}

function normalizeModel(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? raw.model ?? "").trim();
  if (!id) return null;
  const kind = normalizeKind(raw.kind || "image");
  if (!kind) return null;
  const caps = raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {};
  let pairs = normalizePairsMap(raw.pairs);
  if (!Object.keys(pairs).length && Array.isArray(caps.profiles?.generations?.profiles)) {
    for (const p of caps.profiles.generations.profiles) {
      if (!p || typeof p.aspect_ratio !== "string" || typeof p.resolution !== "string") continue;
      if (!Array.isArray(pairs[p.resolution])) pairs[p.resolution] = [];
      if (!pairs[p.resolution].includes(p.aspect_ratio)) pairs[p.resolution].push(p.aspect_ratio);
    }
  }
  let defaultPair = typeof raw.defaultPair === "string" ? raw.defaultPair : "";
  if (!defaultPair && caps.profiles?.generations?.default) {
    const d = caps.profiles.generations.default;
    if (typeof d.aspect_ratio === "string" && typeof d.resolution === "string") {
      defaultPair = `${d.aspect_ratio}@${d.resolution}`;
    }
  }
  if (defaultPair && !pairIsValid(pairs, defaultPair)) defaultPair = "";
  if (!defaultPair) defaultPair = firstPairOf(pairs);
  const options = {};
  if (raw.options && typeof raw.options === "object") {
    for (const [key, prop] of Object.entries(raw.options)) {
      const spec = filterOptionSpec(key, normalizeOptionSpec(prop));
      if (spec) options[key] = spec;
    }
  }
  const editExtraOptions = {};
  if (raw.editExtraOptions && typeof raw.editExtraOptions === "object") {
    for (const [key, prop] of Object.entries(raw.editExtraOptions)) {
      const spec = normalizeOptionSpec(prop);
      if (spec) editExtraOptions[key] = spec;
    }
  }
  const editPairsOmitted = Array.isArray(raw.editPairsOmitted)
    ? raw.editPairsOmitted.filter((v) => typeof v === "string")
    : [];
  const durationsRaw = Array.isArray(raw.durations)
    ? raw.durations
    : (Array.isArray(caps.durations) ? caps.durations : (Array.isArray(caps.durations?.values) ? caps.durations.values : []));
  const resolutionsRaw = Array.isArray(raw.resolutions)
    ? raw.resolutions
    : (Array.isArray(caps.resolutions) ? caps.resolutions : (Array.isArray(caps.resolutions?.values) ? caps.resolutions.values : []));
  const ratiosRaw = Array.isArray(raw.ratios)
    ? raw.ratios
    : (Array.isArray(caps.ratios) ? caps.ratios : (Array.isArray(caps.ratios?.values) ? caps.ratios.values : []));
  const voicesRaw = Array.isArray(raw.voices) ? raw.voices : [];
  const voices = voicesRaw
    .map((v) => (typeof v === "string" ? v : (v && typeof v === "object" ? String(v.id ?? v.name ?? "") : "")))
    .filter((v) => v.length > 0);
  const operations = Array.isArray(raw.operations)
    ? raw.operations.filter((v) => typeof v === "string" && v.length > 0)
    : [];
  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    kind,
    entitled: raw.entitled !== false,
    price: typeof raw.price === "string" ? raw.price : (typeof raw.pricing?.display === "string" ? raw.pricing.display : ""),
    priceTiers: Array.isArray(raw.priceTiers) ? raw.priceTiers.filter((t) => t && typeof t === "object") : [],
    maxFileBytes: Number.isFinite(raw.maxFileBytes) ? raw.maxFileBytes : (Number.isFinite(raw.limits?.max_file_bytes) ? raw.limits.max_file_bytes : null),
    maxInputImages: Number.isFinite(raw.maxInputImages) ? raw.maxInputImages : (Number.isFinite(caps.max_input_images) ? caps.max_input_images : null),
    sizes: Array.isArray(raw.sizes) ? raw.sizes.filter((s) => typeof s === "string") : Object.keys(pairs),
    pairs,
    defaultPair,
    options,
    editExtraOptions,
    editPairsOmitted,
    voices,
    operations,
    durations: durationsRaw,
    resolutions: resolutionsRaw.filter((v) => typeof v === "string"),
    ratios: ratiosRaw.filter((v) => typeof v === "string"),
    capabilities: caps,
    endpoints: Array.isArray(raw.endpoints) ? raw.endpoints.filter((e) => typeof e === "string") : [],
    description: typeof raw.description === "string" ? raw.description : "",
  };
}

function pairIsValid(pairs, pairText) {
  if (typeof pairText !== "string") return false;
  const at = pairText.lastIndexOf("@");
  if (at <= 0) return false;
  const aspect = pairText.slice(0, at);
  const resolution = pairText.slice(at + 1);
  return Array.isArray(pairs[resolution]) && pairs[resolution].includes(aspect);
}

function bundledModelCatalog() {
  const list = Array.isArray(bundledModels?.models) ? bundledModels.models : [];
  return list.map(normalizeModel).filter(Boolean);
}

function normalizeCatalogModels(rawList) {
  const models = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawList) ? rawList : []) {
    const model = normalizeModel(raw);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return models;
}

async function loadSettings() {
  const res = await callNative("settings");
  if (res && res.ok !== false && typeof res === "object") {
    state.settings = res;
  } else {
    state.settings = null;
  }
  if (state.models) {
    const preferred = state.settings?.openDesign?.model;
    if (typeof preferred === "string" && preferred) {
      const models = modelsForSelectedKind();
      if (models.some((m) => m.id === preferred && m.entitled)) populateModelSelect(preferred);
    }
  }
}

async function loadCatalog(refresh = false) {
  let models = null;
  let source = "bundled-local";
  let note = "";
  const res = await callNative("openDesignCatalog", Boolean(refresh));
  if (res && res.ok !== false && Array.isArray(res.models)) {
    const normalized = normalizeCatalogModels(res.models);
    if (normalized.length) {
      models = normalized;
      source = typeof res.source === "string" ? res.source : "native";
      if (res.offline) note = typeof res.warning === "string" ? res.warning : "catalog offline";
    }
  }
  if (!models) {
    models = bundledModelCatalog();
    if (refresh && res && res.ok === false) {
      note = `catalog refresh failed (${errorText(res)}); using bundled models.json`;
    } else if (res && res.code !== "E_NATIVE_METHOD" && res.code !== "E_NATIVE_UNAVAILABLE") {
      note = `native openDesignCatalog unavailable (${errorText(res)}); using bundled models.json`;
    } else {
      note = "using bundled models.json";
    }
  }
  const byKind = {};
  for (const model of models) {
    if (!byKind[model.kind]) byKind[model.kind] = [];
    byKind[model.kind].push(model);
  }
  state.models = { models, byKind, source, note };
  state.catalogNote = note;
  const catalogNote = $("gen-catalog-note");
  if (catalogNote) catalogNote.textContent = `${source}${note ? ` · ${note}` : ""}`;
  populateKindSelect();
  if (state.plan) applyPlanToForm(state.plan);
}

function availableKinds() {
  if (!state.models) return [];
  return KINDS.filter((kind) => (state.models.byKind[kind] || []).length > 0);
}

function populateKindSelect() {
  const select = $("gen-kind");
  if (!select) return;
  const previous = select.value;
  clear(select);
  const kinds = availableKinds();
  for (const kind of kinds) {
    select.appendChild(el("option", {
      value: kind,
      text: `${KIND_LABELS[kind] || kind} (${state.models.byKind[kind].length})`,
    }));
  }
  const preferred = kinds.includes(previous) ? previous : (kinds.includes("image") ? "image" : kinds[0] || "");
  select.value = preferred;
  select.disabled = kinds.length === 0;
  populateModelSelect();
}

function modelsForSelectedKind() {
  const kind = $("gen-kind")?.value || "";
  return state.models?.byKind?.[kind] || [];
}

function selectedModel() {
  const select = $("gen-model");
  if (!select || !state.models) return null;
  const kind = $("gen-kind")?.value || "";
  return (state.models.byKind[kind] || []).find((m) => m.id === select.value) || null;
}

function populateModelSelect(preferredId) {
  const select = $("gen-model");
  if (!select) return;
  const previous = preferredId || select.value;
  clear(select);
  const models = modelsForSelectedKind();
  if (!models.length) {
    select.appendChild(el("option", { value: "", text: "no models for this kind" }));
    select.disabled = true;
    onModelChanged();
    return;
  }
  select.disabled = false;
  for (const model of models) {
    select.appendChild(el("option", {
      value: model.id,
      text: `${model.name} — ${model.id}${model.entitled ? "" : " (not entitled)"}`,
      disabled: !model.entitled,
    }));
  }
  const settingsModel = state.settings?.openDesign?.model;
  const wanted = models.find((m) => m.id === previous && m.entitled)
    || models.find((m) => m.id === settingsModel && m.entitled)
    || models.find((m) => m.id === bundledModels?.defaultModel && m.entitled)
    || models.find((m) => m.entitled)
    || models[0];
  select.value = wanted ? wanted.id : "";
  onModelChanged();
}

function renderModelMeta() {
  const meta = $("gen-model-meta");
  if (!meta) return;
  const model = selectedModel();
  if (!model) {
    meta.textContent = "Select a kind and model from the bundled catalog.";
    return;
  }
  const parts = [
    `${KIND_LABELS[model.kind] || model.kind}`,
    `price: ${model.price || "—"}`,
    `max bytes: ${model.maxFileBytes != null ? formatBytes(model.maxFileBytes) : "—"}`,
    model.maxInputImages != null ? `max inputs: ${model.maxInputImages}` : null,
    model.kind === "image" && model.defaultPair ? `default pair: ${model.defaultPair}` : null,
    model.voices.length ? `voices: ${model.voices.length}` : null,
    model.operations.length ? `operations: ${model.operations.length}` : null,
    model.entitled ? "entitled" : "not entitled",
  ].filter(Boolean);
  meta.textContent = parts.join(" · ");
}

function fillSelect(select, values, preferred, format) {
  if (!select) return;
  clear(select);
  for (const value of values) {
    const text = format ? format(value) : String(value);
    select.appendChild(el("option", { value: String(value), text }));
  }
  const wanted = values.find((v) => String(v) === String(preferred));
  if (wanted !== undefined) select.value = String(wanted);
  else if (values.length) select.value = String(values[0]);
}

function showKindBlock(id, visible) {
  const node = $(id);
  if (node) node.hidden = !visible;
}

function populateImagePairFields(model) {
  const resSelect = $("gen-resolution");
  const aspectSelect = $("gen-aspect");
  if (!resSelect || !aspectSelect) return;
  const resolutions = Object.keys(model.pairs || {});
  fillSelect(resSelect, resolutions, "");
  const defaultPair = model.defaultPair || "";
  const at = defaultPair.lastIndexOf("@");
  const defaultResolution = at > 0 ? defaultPair.slice(at + 1) : "";
  const defaultAspect = at > 0 ? defaultPair.slice(0, at) : "";
  if (resolutions.includes(defaultResolution)) resSelect.value = defaultResolution;
  populateAspectSelect(model, defaultAspect);
}

function populateAspectSelect(model, preferredAspect) {
  const aspectSelect = $("gen-aspect");
  const resSelect = $("gen-resolution");
  if (!aspectSelect || !resSelect) return;
  const aspects = model && model.pairs && Array.isArray(model.pairs[resSelect.value]) ? model.pairs[resSelect.value] : [];
  fillSelect(aspectSelect, aspects, preferredAspect || "");
}

function populateVideoFields(model) {
  const ratioSelect = $("gen-video-ratio");
  const resolutionSelect = $("gen-video-resolution");
  const durationSelect = $("gen-video-duration");
  const audioBox = $("gen-generate-audio");
  const caps = model.capabilities || {};
  const ratioDefault = caps.ratios?.default ?? "";
  const resolutionDefault = caps.resolutions?.default ?? "";
  const durationDefault = caps.durations?.default ?? "";
  fillSelect(ratioSelect, model.ratios, ratioDefault);
  fillSelect(resolutionSelect, model.resolutions, resolutionDefault);
  const durations = model.durations.filter((d) => typeof d === "number" || typeof d === "string");
  fillSelect(durationSelect, durations, durationDefault, (v) => (Number(v) === -1 ? "auto (-1)" : String(v)));
  if (audioBox) audioBox.checked = false;
}

function populateAudioFields(model) {
  const voiceSelect = $("gen-voice");
  if (!voiceSelect) return;
  if (model.voices.length) fillSelect(voiceSelect, model.voices, "");
  else {
    clear(voiceSelect);
    voiceSelect.appendChild(el("option", { value: "", text: "(voice required; none published)" }));
  }
}

function populateSpatialFields(model) {
  const opSelect = $("gen-operation");
  if (!opSelect) return;
  if (model.operations.length) fillSelect(opSelect, model.operations, "");
  else {
    clear(opSelect);
    opSelect.appendChild(el("option", { value: "", text: "(no operations published)" }));
  }
}

function optionDefaultValue(spec) {
  if (spec && Object.prototype.hasOwnProperty.call(spec, "default")) return spec.default;
  if (spec && Array.isArray(spec.enum) && spec.enum.length) return spec.enum[0];
  if (spec && spec.type === "boolean") return false;
  if (spec && (spec.type === "integer" || spec.type === "number")) {
    return spec.min !== undefined ? spec.min : "";
  }
  return "";
}

function buildOptionControls(model) {
  const host = $("gen-options");
  if (!host) return;
  clear(host);
  const kind = model ? model.kind : "";
  const showOptions = kind === "image" || kind === "video";
  host.hidden = !showOptions;
  if (!model || !showOptions) return;
  for (const [key, spec] of Object.entries(model.options || {})) {
    if (RESERVED_OPTION_KEYS.has(key)) continue;
    const inputId = `gen-opt-${key}`;
    const def = optionDefaultValue(spec);
    if (Array.isArray(spec.enum)) {
      const select = el("select", {
        id: inputId,
        "data-option-key": key,
        "data-testid": `gen-option-${key}`,
      });
      for (const value of spec.enum) {
        select.appendChild(el("option", { value: String(value), text: String(value) }));
      }
      select.value = String(def);
      host.appendChild(el("div", { class: "field" }, [
        el("label", { for: inputId, text: key }),
        select,
      ]));
    } else if (spec.type === "boolean") {
      const checkbox = el("input", {
        id: inputId,
        type: "checkbox",
        checked: def === true,
        "data-option-key": key,
        "data-testid": `gen-option-${key}`,
      });
      host.appendChild(el("label", { class: "check-label", for: inputId }, [
        checkbox,
        el("span", { text: key }),
      ]));
    } else if (spec.type === "integer" || spec.type === "number") {
      const input = el("input", {
        id: inputId,
        type: "number",
        step: spec.type === "integer" ? "1" : "any",
        value: def === "" ? "" : String(def),
        min: spec.min !== undefined ? String(spec.min) : undefined,
        max: spec.max !== undefined ? String(spec.max) : undefined,
        "data-option-key": key,
        "data-testid": `gen-option-${key}`,
      });
      host.appendChild(el("div", { class: "field" }, [
        el("label", {
          for: inputId,
          text: `${key}${spec.min !== undefined || spec.max !== undefined ? ` (${spec.min ?? "…"}..${spec.max ?? "…"})` : ""}`,
        }),
        input,
      ]));
    } else {
      const input = el("input", {
        id: inputId,
        type: "text",
        value: def === undefined || def === null ? "" : String(def),
        spellcheck: "false",
        autocomplete: "off",
        "data-option-key": key,
        "data-testid": `gen-option-${key}`,
      });
      host.appendChild(el("div", { class: "field" }, [
        el("label", { for: inputId, text: key }),
        input,
      ]));
    }
  }
}

function readOptionValue(key, spec) {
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

function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 3) return "";
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return "";
}

function editModeOn() {
  return Boolean($("gen-edit-toggle")?.checked);
}

function updateEditControls(model) {
  const kind = model ? model.kind : "";
  const isImage = kind === "image";
  showKindBlock("gen-edit-fields", isImage);
  const active = isImage && editModeOn();
  const panel = $("gen-edit-panel");
  if (panel) panel.hidden = !active;
  const extras = model && model.editExtraOptions && typeof model.editExtraOptions === "object"
    ? model.editExtraOptions
    : {};
  const maskLabel = $("gen-mask-label");
  if (maskLabel) maskLabel.hidden = !(active && Object.prototype.hasOwnProperty.call(extras, "mask_asset_id"));
  const markupLabel = $("gen-markup-label");
  if (markupLabel) markupLabel.hidden = !(active && Object.prototype.hasOwnProperty.call(extras, "markup_asset_id"));
  const taskField = $("gen-task-field");
  const taskSelect = $("gen-task");
  const taskSpec = extras.task;
  const taskValues = taskSpec && Array.isArray(taskSpec.enum)
    ? taskSpec.enum.filter((v) => typeof v === "string" || typeof v === "number")
    : [];
  if (taskField) taskField.hidden = !(active && Boolean(taskSpec) && taskValues.length > 0);
  if (taskSelect) {
    const previous = taskSelect.value;
    clear(taskSelect);
    if (taskValues.length) {
      taskSelect.appendChild(el("option", { value: "", text: "(none)" }));
      for (const value of taskValues) {
        taskSelect.appendChild(el("option", { value: String(value), text: String(value) }));
      }
      const def = taskSpec && typeof taskSpec.default === "string" && taskValues.map(String).includes(taskSpec.default)
        ? taskSpec.default
        : String(taskValues[0]);
      taskSelect.value = previous && taskValues.map(String).includes(previous) ? previous : def;
    }
  }
  renderStagedRefs();
}

function renderStagedRefs() {
  const host = $("gen-ref-list");
  if (!host) return;
  clear(host);
  const items = [];
  for (const ref of state.stagedRefs) items.push({ role: "reference", ref });
  if (state.stagedMask) items.push({ role: "mask", ref: state.stagedMask });
  if (state.stagedMarkup) items.push({ role: "markup", ref: state.stagedMarkup });
  if (!items.length) {
    host.appendChild(msgNode("empty", "no staged references yet"));
    return;
  }
  for (const { role, ref } of items) {
    const digest = typeof ref.sha256 === "string" && ref.sha256 ? `${ref.sha256.slice(0, 12)}…` : "—";
    const row = el("div", { class: "staged-ref", "data-role": role, "data-testid": "gen-ref-item" }, [
      el("span", { class: "mono", text: `${role}: ${ref.name || ref.id || "image"}` }),
      el("span", { class: "hint", text: ` · ${ref.mime || "?"} · ${formatBytes(Number(ref.bytes))} · ${ref.id || "—"} · sha256 ${digest}` }),
    ]);
    const remove = el("button", { type: "button", text: "Remove", "data-testid": "gen-ref-remove" });
    remove.addEventListener("click", () => {
      if (role === "reference") state.stagedRefs = state.stagedRefs.filter((r) => r !== ref);
      else if (role === "mask") state.stagedMask = null;
      else state.stagedMarkup = null;
      renderStagedRefs();
      onFormChanged();
    });
    row.appendChild(remove);
    host.appendChild(row);
  }
}

async function stageImageFile(file, role) {
  const name = file && file.name ? file.name : "image";
  if (!file) return;
  if (file.size > MAX_REFERENCE_BYTES) {
    showGenMessage("error", `reference staging failed: ${name} is ${file.size} bytes, exceeding the 15 MiB (${MAX_REFERENCE_BYTES} byte) limit`);
    return;
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    showGenMessage("error", `reference staging failed: could not read ${name}`);
    return;
  }
  const mime = sniffImageMime(bytes);
  if (!mime) {
    showGenMessage("error", `reference staging failed: ${name} is not a PNG, JPEG or WebP image`);
    return;
  }
  if (role === "reference") {
    const model = selectedModel();
    const maxRefs = model && Number.isFinite(model.maxInputImages) ? model.maxInputImages : null;
    if (maxRefs != null && state.stagedRefs.length >= maxRefs) {
      showGenMessage("error", `reference staging failed: ${model.id} accepts at most ${maxRefs} image references`);
      return;
    }
  }
  showGenMessage("info", `staging ${name} via native openDesignStageReference…`);
  const res = await callNative("openDesignStageReference", bytesToBase64(bytes), name, mime);
  if (!res || res.ok === false || typeof res.path !== "string" || !res.path) {
    showGenMessage("error", `reference staging failed: ${errorText(res)}`);
    announce("Reference staging failed");
    return;
  }
  const staged = {
    id: typeof res.id === "string" ? res.id : "",
    path: res.path,
    bytes: Number.isFinite(res.bytes) ? res.bytes : bytes.length,
    mime: typeof res.mime === "string" && res.mime ? res.mime : mime,
    sha256: typeof res.sha256 === "string" ? res.sha256 : "",
    name,
  };
  if (role === "reference") state.stagedRefs.push(staged);
  else if (role === "mask") state.stagedMask = staged;
  else state.stagedMarkup = staged;
  renderStagedRefs();
  showGenMessage("ok", `staged ${role} ${staged.id || staged.name}`);
  announce(`Staged ${role}`);
  onFormChanged();
}

async function onRefFileChange(role, input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  try {
    await stageImageFile(file, role);
  } finally {
    if (input) input.value = "";
  }
}

function onModelChanged() {
  const model = selectedModel();
  const kind = model ? model.kind : "";
  showKindBlock("gen-image-fields", kind === "image");
  showKindBlock("gen-video-fields", kind === "video");
  showKindBlock("gen-audio-fields", kind === "audio_speech");
  showKindBlock("gen-spatial-fields", kind === "3d_generations" || kind === "world_generations");
  if (model) {
    if (kind === "image") populateImagePairFields(model);
    else if (kind === "video") populateVideoFields(model);
    else if (kind === "audio_speech") populateAudioFields(model);
    else if (kind === "3d_generations" || kind === "world_generations") populateSpatialFields(model);
  }
  updateEditControls(model);
  buildOptionControls(model);
  renderModelMeta();
  onFormChanged();
}

function onFormChanged() {
  state.lastDryRunKey = null;
  const dryOut = $("gen-dryrun-output");
  if (dryOut) clear(dryOut);
  const confirmBox = $("gen-confirm");
  if (confirmBox) confirmBox.checked = false;
  updateGenerateButton();
}

function promptRequiredForKind(kind) {
  return kind !== "3d_generations" && kind !== "world_generations";
}

function hasActiveTask() {
  if (state.pollTaskId) return true;
  const status = String(state.task?.status || "").toLowerCase();
  return status === "queued" || status === "running" || status === "submitted" || status === "pending";
}

function updateGenerateButton() {
  const button = $("gen-generate");
  if (!button) return;
  const confirmBox = $("gen-confirm");
  const prompt = $("gen-prompt");
  const model = selectedModel();
  const promptOk = !promptRequiredForKind(model?.kind || "") || Boolean(prompt && prompt.value.trim().length > 0);
  const confirmOk = Boolean(confirmBox && confirmBox.checked);
  const ready = !state.submitting && !hasActiveTask() && promptOk && confirmOk && Boolean(model && model.entitled);
  button.disabled = !ready;
}

function applyPlanToForm(plan) {
  if (!plan || !state.models) return;
  const targetKind = plan.kind === "audio" ? "audio_music" : normalizeKind(plan.kind);
  if (!targetKind) return;
  const kindSelect = $("gen-kind");
  if (kindSelect && availableKinds().includes(targetKind)) {
    kindSelect.value = targetKind;
  }
  const models = modelsForSelectedKind();
  if (!models.length) {
    populateModelSelect();
    return;
  }
  const settingsModel = state.settings?.openDesign?.model;
  const settingsPreferred = typeof settingsModel === "string" && models.some((m) => m.id === settingsModel && m.entitled)
    ? settingsModel
    : "";
  const preferredId = settingsPreferred || (plan.provider && typeof plan.provider.model === "string" ? plan.provider.model : "");
  populateModelSelect(preferredId);
  const model = selectedModel();
  if (!model) return;
  if (model.kind === "image" && plan.provider && typeof plan.provider === "object") {
    const resSelect = $("gen-resolution");
    const aspectSelect = $("gen-aspect");
    if (resSelect && aspectSelect && plan.provider.resolution && plan.provider.aspect_ratio) {
      if (Array.isArray(model.pairs[plan.provider.resolution]) && model.pairs[plan.provider.resolution].includes(plan.provider.aspect_ratio)) {
        resSelect.value = plan.provider.resolution;
        populateAspectSelect(model, plan.provider.aspect_ratio);
      }
    } else if (plan.aspect && model.pairs) {
      const resolution = Object.keys(model.pairs).find((res) => model.pairs[res].includes(plan.aspect));
      if (resolution) {
        resSelect.value = resolution;
        populateAspectSelect(model, plan.aspect);
      }
    }
  } else if (model.kind === "video") {
    const ratioSelect = $("gen-video-ratio");
    const resolutionSelect = $("gen-video-resolution");
    if (ratioSelect && plan.aspect && model.ratios.includes(plan.aspect)) ratioSelect.value = plan.aspect;
    if (resolutionSelect && plan.provider && typeof plan.provider.resolution === "string"
      && model.resolutions.includes(plan.provider.resolution)) {
      resolutionSelect.value = plan.provider.resolution;
    }
  }
  onFormChanged();
}

function buildRequest(includeConfirm) {
  const model = selectedModel();
  if (!model) return { ok: false, error: "select a model first" };
  if (!model.entitled) return { ok: false, error: `${model.id} is not entitled for submission` };
  const promptInput = $("gen-prompt");
  const prompt = promptInput ? promptInput.value : "";
  if (promptRequiredForKind(model.kind) && !prompt.trim()) {
    return { ok: false, error: "enter a prompt first" };
  }
  const request = { kind: model.kind, model: model.id };
  if (prompt.trim() || model.kind === "image") request.prompt = prompt;
  if (model.kind === "image") {
    const resolution = $("gen-resolution")?.value || "";
    const aspect = $("gen-aspect")?.value || "";
    if (Object.keys(model.pairs).length) {
      const allowed = Array.isArray(model.pairs[resolution]) ? model.pairs[resolution] : [];
      if (!resolution || !allowed.includes(aspect)) {
        return { ok: false, error: `illegal aspect_ratio/resolution pair: ${aspect || "?"}@${resolution || "?"}` };
      }
      request.output = { aspect_ratio: aspect, resolution };
    }
    if (editModeOn()) {
      const extras = model.editExtraOptions && typeof model.editExtraOptions === "object" ? model.editExtraOptions : {};
      const refs = state.stagedRefs.map((ref) => ref.path).filter((path) => typeof path === "string" && path.length > 0);
      if (!refs.length) return { ok: false, error: "edit mode requires at least one staged reference image" };
      if (Number.isFinite(model.maxInputImages) && refs.length > model.maxInputImages) {
        return { ok: false, error: `too many image references (max ${model.maxInputImages})` };
      }
      const omitted = new Set(Array.isArray(model.editPairsOmitted) ? model.editPairsOmitted : []);
      if (resolution && aspect && omitted.has(`${resolution}/${aspect}`)) {
        return { ok: false, error: `pair ${aspect}@${resolution} is not published for image edits on ${model.id}` };
      }
      request.references = refs;
      if (state.stagedMask) {
        if (!Object.prototype.hasOwnProperty.call(extras, "mask_asset_id")) {
          return { ok: false, error: `${model.id} does not publish mask_asset_id` };
        }
        request.mask = state.stagedMask.path;
      }
      if (state.stagedMarkup) {
        if (!Object.prototype.hasOwnProperty.call(extras, "markup_asset_id")) {
          return { ok: false, error: `${model.id} does not publish markup_asset_id` };
        }
        request.markup = state.stagedMarkup.path;
      }
      if (Object.prototype.hasOwnProperty.call(extras, "task")) {
        const taskSpec = extras.task;
        const taskRaw = $("gen-task")?.value || "";
        if (taskRaw) {
          const allowed = taskSpec && Array.isArray(taskSpec.enum) ? taskSpec.enum.map(String) : [];
          if (allowed.length && !allowed.includes(taskRaw)) return { ok: false, error: `task must be one of: ${allowed.join(", ")}` };
          request.task = taskRaw;
        }
      }
    }
  } else if (model.kind === "video") {
    const ratio = $("gen-video-ratio")?.value || "";
    const resolution = $("gen-video-resolution")?.value || "";
    const durationRaw = $("gen-video-duration")?.value || "";
    if (model.ratios.length && !ratio) return { ok: false, error: "select a video ratio" };
    if (model.resolutions.length && !resolution) return { ok: false, error: "select a video resolution" };
    if (model.durations.length && durationRaw === "") return { ok: false, error: "select a video duration" };
    if (ratio) request.ratio = ratio;
    if (resolution) request.resolution = resolution;
    if (durationRaw !== "") {
      const duration = Number(durationRaw);
      if (!Number.isFinite(duration) || !Number.isInteger(duration)) return { ok: false, error: "duration must be an integer" };
      request.duration = duration;
    }
    if ($("gen-generate-audio")?.checked) request.generateAudio = true;
  } else if (model.kind === "audio_speech") {
    const voice = $("gen-voice")?.value || "";
    if (!voice) return { ok: false, error: "select a voice" };
    request.voice = voice;
  } else if (model.kind === "3d_generations" || model.kind === "world_generations") {
    const operation = $("gen-operation")?.value || "";
    if (!operation) return { ok: false, error: "select an operation" };
    request.operation = operation;
  }
  const showOptions = model.kind === "image" || model.kind === "video";
  if (showOptions) {
    for (const [key, spec] of Object.entries(model.options || {})) {
      if (RESERVED_OPTION_KEYS.has(key)) continue;
      const read = readOptionValue(key, spec);
      if (!read.ok) return read;
      if (!read.omit) request[key] = read.value;
    }
  }
  if (includeConfirm) request.confirm = true;
  return { ok: true, request };
}

function requestKey(request) {
  try {
    return JSON.stringify(request);
  } catch {
    return "";
  }
}

function showGenMessage(kind, text) {
  const out = $("gen-output");
  if (!out) return;
  clear(out);
  out.appendChild(msgNode(kind, text));
}

function renderDryRun(res, sentRequest) {
  const out = $("gen-dryrun-output");
  if (!out) return;
  clear(out);
  if (!res || res.ok === false) {
    out.appendChild(msgNode("error", `Dry run failed: ${errorText(res)}`));
    out.appendChild(jsonDetails("Raw dry-run error", res));
    state.lastDryRunKey = null;
    return;
  }
  state.lastDryRunKey = requestKey(sentRequest);
  out.appendChild(msgNode("ok", `Dry run ready: ${stringifyValue(res.kind)} ${stringifyValue(res.model)} → ${stringifyValue(res.route)}`));
  out.appendChild(el("div", { class: "kv-grid" }, [
    kv("kind", stringifyValue(res.kind)),
    kv("model", stringifyValue(res.model)),
    kv("route", stringifyValue(res.route)),
    kv("estimated_usd", res.estimated_usd != null ? `$${numText(res.estimated_usd)}` : "—"),
    kv("price", stringifyValue(res.price)),
    kv("uploads", Array.isArray(res.uploads) ? String(res.uploads.length) : "0"),
  ]));
  out.appendChild(jsonDetails("Dry-run request body", {
    route: res.route,
    body: res.body,
    uploads: res.uploads,
    estimated_usd: res.estimated_usd,
    price: res.price,
  }));
}

async function onDryRun() {
  const built = buildRequest(false);
  if (!built.ok) {
    showGenMessage("error", built.error);
    return;
  }
  const dryBtn = $("gen-dry-run");
  if (dryBtn) dryBtn.disabled = true;
  showGenMessage("info", "building free local dry-run…");
  let res;
  try {
    res = await callNative("openDesignDryRun", JSON.stringify(built.request));
  } finally {
    if (dryBtn) dryBtn.disabled = false;
  }
  renderDryRun(res, built.request);
  showGenMessage(res && res.ok !== false ? "ok" : "error", res && res.ok !== false
    ? "dry-run built; no request was sent to the provider"
    : `dry run failed: ${errorText(res)}`);
  announce(res && res.ok !== false ? "Dry run ready" : "Dry run failed");
}

// ---------------------------------------------------------------------------
// Submit + task polling
// ---------------------------------------------------------------------------

function shouldPollStatus(res) {
  if (!res || res.ok === false) return false;
  const status = String(res.status || "").toLowerCase();
  return status === "queued" || status === "running" || status === "submitted" || status === "pending";
}

function stopPolling() {
  state.pollTaskId = null;
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function schedulePoll(delay) {
  if (!state.pollTaskId) return;
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  state.pollTimer = setTimeout(() => {
    state.pollTimer = null;
    void pollTaskOnce();
  }, delay);
}

function extractTaskResponse(res, taskId) {
  const base = { task_id: res && res.task_id ? res.task_id : taskId, status: res && res.status ? res.status : "unknown" };
  if (!res || typeof res !== "object") return { ...base, ok: false, error: errorText(res) };
  if (res.ok === false) return { ...base, ok: false, code: res.code, error: errorText(res) };
  return {
    ok: true,
    task_id: base.task_id,
    status: base.status,
    kind: res.kind || "",
    assets: Array.isArray(res.assets) ? res.assets : [],
    subtitles: Array.isArray(res.subtitles) ? res.subtitles : [],
    error: res.error && typeof res.error === "object" ? res.error : (res.error ? { message: String(res.error) } : null),
  };
}

function renderTask() {
  const panel = $("gen-task-panel");
  if (!panel) return;
  clear(panel);
  if (!state.task) {
    panel.hidden = true;
    updateGenerateButton();
    return;
  }
  panel.hidden = false;
  const task = state.task;
  panel.appendChild(msgNode(task.status === "failed" ? "error" : (task.status === "succeeded" ? "ok" : "info"),
    `task ${task.task_id || "—"} · status ${task.status}${task.kind ? ` · kind ${task.kind}` : ""}`));
  panel.appendChild(el("div", { class: "kv-grid" }, [
    kv("task_id", task.task_id || "—"),
    kv("status", task.status || "—"),
    kv("kind", task.kind || "—"),
    kv("submitted_at", task.submitted_at || "—"),
    kv("error", task.error ? errorText(task.error) : "—"),
  ]));
  updateGenerateButton();
}

function applyTaskStatus(res, taskId) {
  const next = extractTaskResponse(res, taskId);
  state.task = {
    task_id: next.task_id,
    status: next.status,
    kind: next.kind || (state.task ? state.task.kind : ""),
    submitted_at: state.task ? state.task.submitted_at : undefined,
    error: next.error || (next.ok === false ? { message: next.error, code: next.code } : null),
  };
  if (next.ok === false) {
    showGenMessage("error", `Task status failed: ${errorText(res)}`);
  } else if (next.status === "failed") {
    showGenMessage("error", `Task failed: ${next.error ? errorText(next.error) : "no error detail"}`);
  } else if (next.status === "succeeded") {
    showGenMessage("ok", `Task ${next.task_id} succeeded with ${next.assets.length} asset(s).`);
    renderTaskAssets(next.assets);
    void refreshLibrary();
    void refreshBudget();
  } else {
    showGenMessage("info", `Task ${next.task_id} status: ${next.status}`);
  }
  renderTask();
}

async function pollTaskOnce() {
  const taskId = state.pollTaskId || (state.task && state.task.task_id);
  if (!taskId) return;
  if (state.pollInFlight) {
    if (state.pollTaskId) schedulePoll(POLL_INTERVAL_MS);
    return;
  }
  if (document.hidden && state.pollTaskId) {
    schedulePoll(POLL_INTERVAL_MS);
    return;
  }
  state.pollInFlight = true;
  let res;
  try {
    res = await callNative("openDesignTaskStatus", taskId);
  } finally {
    state.pollInFlight = false;
  }
  applyTaskStatus(res, taskId);
  if (state.pollTaskId && shouldPollStatus(res)) {
    schedulePoll(POLL_INTERVAL_MS);
  } else if (state.pollTaskId) {
    stopPolling();
    renderTask();
  }
}

function startTaskFromSubmit(res) {
  stopPolling();
  const results = $("gen-results");
  if (results) clear(results);
  const confirmBox = $("gen-confirm");
  if (confirmBox) confirmBox.checked = false;
  state.task = {
    task_id: res.task_id,
    status: res.status || "queued",
    kind: res.kind || "",
    submitted_at: res.submitted_at,
    error: null,
  };
  state.pollTaskId = res.task_id || null;
  renderTask();
  updateGenerateButton();
  if (state.pollTaskId) schedulePoll(300);
}

async function onGenerate() {
  const confirmBox = $("gen-confirm");
  if (!confirmBox || !confirmBox.checked) {
    showGenMessage("error", "tick the paid confirmation checkbox before generating");
    return;
  }
  const built = buildRequest(true);
  if (!built.ok) {
    showGenMessage("error", built.error);
    return;
  }
  if (state.submitting) return;
  state.submitting = true;
  updateGenerateButton();
  const generateBtn = $("gen-generate");
  if (generateBtn) generateBtn.disabled = true;
  showGenMessage("info", "submitting paid generation (single attempt; no auto-retry)…");
  let res;
  try {
    res = await callNative("openDesignSubmit", JSON.stringify(built.request));
  } finally {
    state.submitting = false;
    updateGenerateButton();
  }
  if (!res || res.ok === false) {
    showGenMessage("error", `Generate failed: ${errorText(res)}`);
    const out = $("gen-output");
    if (out && res && typeof res === "object") out.appendChild(jsonDetails("Raw submit error", res));
    announce("Paid submit failed");
    return;
  }
  showGenMessage("ok", `submitted task ${stringifyValue(res.task_id)} (${stringifyValue(res.status)})`);
  startTaskFromSubmit(res);
  void refreshBudget();
  announce("Paid submit accepted");
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

function renderBudget(res) {
  const host = $("budget-status");
  if (!host) return;
  clear(host);
  if (!res || res.ok === false) {
    host.appendChild(msgNode("error", `Budget unavailable: ${errorText(res)}`));
    if (res && typeof res === "object") host.appendChild(jsonDetails("Raw budget error", res));
    return;
  }
  state.budget = res;
  const budget = Number(res.budget_usd);
  const spent = Number(res.spent_usd);
  const remaining = Number.isFinite(budget) && Number.isFinite(spent) ? Math.max(0, budget - spent) : null;
  const input = $("budget-usd");
  if (input && document.activeElement !== input && Number.isFinite(budget)) input.value = String(budget);
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("budget_usd", Number.isFinite(budget) ? `$${budget.toFixed(2)}` : stringifyValue(res.budget_usd)),
    kv("spent_usd", Number.isFinite(spent) ? `$${spent.toFixed(2)}` : stringifyValue(res.spent_usd)),
    kv("remaining_usd", remaining != null ? `$${remaining.toFixed(2)}` : "—"),
  ]));
  const ledger = Array.isArray(res.ledger) ? res.ledger : [];
  if (!ledger.length) {
    host.appendChild(msgNode("empty", "no paid submissions recorded in the budget ledger yet"));
  } else {
    const thead = el("thead", {}, [
      el("tr", {}, ["at", "kind", "model", "estimated_usd", "status", "task_id", "idempotency_key"].map((h) => el("th", { text: h }))),
    ]);
    const tbody = el("tbody", {}, ledger.slice(-20).reverse().map((entry) => el("tr", {}, [
      el("td", { class: "mono", text: stringifyValue(entry?.at) }),
      el("td", { class: "mono", text: stringifyValue(entry?.kind) }),
      el("td", { class: "mono", text: stringifyValue(entry?.model) }),
      el("td", { text: typeof entry?.estimated_usd === "number" ? `$${entry.estimated_usd.toFixed(4)}` : stringifyValue(entry?.estimated_usd) }),
      el("td", { text: stringifyValue(entry?.status) }),
      el("td", { class: "mono", text: stringifyValue(entry?.task_id) }),
      el("td", { class: "mono", text: stringifyValue(entry?.idempotency_key) }),
    ])));
    host.appendChild(el("div", { class: "table-wrap" }, [
      el("table", { "data-testid": "budget-ledger" }, [thead, tbody]),
    ]));
  }
  host.appendChild(jsonDetails("openDesignBudget() JSON", res));
}

async function refreshBudget() {
  const res = await callNative("openDesignBudget");
  if (res && res.ok === false && (res.code === "E_NATIVE_METHOD" || res.code === "E_NATIVE_UNAVAILABLE")) {
    const host = $("budget-status");
    if (host) {
      clear(host);
      host.appendChild(msgNode("empty", "native openDesignBudget not present; budget panel unavailable"));
    }
    return;
  }
  renderBudget(res);
}

async function onSaveBudget() {
  const input = $("budget-usd");
  const value = Number(input ? input.value : NaN);
  if (!Number.isFinite(value) || value < 0) {
    const host = $("budget-status");
    if (host) {
      clear(host);
      host.appendChild(msgNode("error", "budget_usd must be a non-negative number"));
    }
    return;
  }
  const res = await callNative("openDesignSaveBudget", JSON.stringify({ budget_usd: value }));
  if (!res || res.ok === false) {
    const host = $("budget-status");
    if (host) {
      clear(host);
      host.appendChild(msgNode("error", `Saving budget failed: ${errorText(res)}`));
    }
    return;
  }
  renderBudget(res);
  announce("Budget saved");
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

function sameOriginGeneratedUrl(rawUrl) {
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

function previewNode(kind, mime, url, id) {
  const parsed = sameOriginGeneratedUrl(url);
  if (!parsed) {
    return msgNode("error", "media URL is not a same-origin /opendesign/generated/ URL; preview blocked");
  }
  const mimeText = String(mime || "").toLowerCase();
  if (kind === "image" || mimeText.startsWith("image/")) {
    const img = el("img", {
      class: "result-preview",
      src: parsed.href,
      alt: `Generated image ${id || ""}`,
      loading: "lazy",
      "data-testid": "media-preview-image",
    });
    img.addEventListener("error", () => {
      img.replaceWith(msgNode("error", "image preview failed to load"));
    });
    return img;
  }
  if (kind === "video" || mimeText.startsWith("video/")) {
    return el("video", {
      class: "preview-media",
      src: parsed.href,
      controls: true,
      preload: "metadata",
      playsinline: true,
      "data-testid": "media-preview-video",
    });
  }
  if (kind === "audio" || mimeText.startsWith("audio/")) {
    return el("audio", {
      class: "preview-media",
      src: parsed.href,
      controls: true,
      preload: "metadata",
      "data-testid": "media-preview-audio",
    });
  }
  return msgNode("info", "3D/world asset — no inline preview; use Save or Share to export");
}

function renderTaskAssets(assets) {
  const host = $("gen-results");
  if (!host) return;
  clear(host);
  if (!Array.isArray(assets) || !assets.length) {
    host.appendChild(msgNode("empty", "no generated assets reported"));
    return;
  }
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") continue;
    const id = String(asset.id ?? "");
    const item = el("div", { class: "result-item", dataset: { assetId: id }, "data-testid": `gen-result-${id}` });
    item.appendChild(previewNode(asset.kind, asset.mime, asset.url, id));
    item.appendChild(el("div", { class: "kv-grid" }, [
      kv("id", id || "—"),
      kv("kind", stringifyValue(asset.kind)),
      kv("mime", stringifyValue(asset.mime)),
      kv("bytes", formatBytes(asset.bytes)),
      kv("width × height", `${numText(asset.width)} × ${numText(asset.height)}`),
      kv("sha256", stringifyValue(asset.sha256), "break"),
    ]));
    const actions = el("div", { class: "result-actions" });
    const status = el("div", { class: "output-stack" });
    const saveBtn = el("button", { type: "button", text: "Save", "data-testid": "gen-save", disabled: !id });
    const shareBtn = el("button", { type: "button", text: "Share", "data-testid": "gen-share", disabled: !id });
    saveBtn.addEventListener("click", () => { void exportMedia(id, "save", status); });
    shareBtn.addEventListener("click", () => { void exportMedia(id, "share", status); });
    actions.append(saveBtn, shareBtn);
    item.append(actions, status);
    host.appendChild(item);
  }
}

async function exportMedia(id, action, host) {
  if (!host) return;
  clear(host);
  if (!id) {
    host.appendChild(msgNode("error", "missing media id"));
    return;
  }
  host.appendChild(msgNode("info", `openDesignExportMedia(${id}, ${action})…`));
  const res = await callNative("openDesignExportMedia", id, action);
  clear(host);
  if (!res || res.ok === false) {
    host.appendChild(msgNode("error", `export failed: ${errorText(res)}`));
    return;
  }
  if (res.shared === true) host.appendChild(msgNode("ok", "share intent opened"));
  else host.appendChild(msgNode("ok", `saved: ${stringifyValue(res.uri)} · sidecar: ${stringifyValue(res.sidecar_uri)}`));
  host.appendChild(jsonDetails("Export response", res));
}

async function onLibraryMeta(id, host) {
  if (!host) return;
  clear(host);
  host.appendChild(msgNode("info", `openDesignMediaMeta(${id})…`));
  const res = await callNative("openDesignMediaMeta", id);
  clear(host);
  if (!res || res.ok === false) {
    host.appendChild(msgNode("error", `metadata failed: ${errorText(res)}`));
    return;
  }
  const media = res.media && typeof res.media === "object" ? res.media : {};
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("id", media.id ?? id),
    kv("kind", stringifyValue(media.kind)),
    kv("mime", stringifyValue(media.mime)),
    kv("bytes", formatBytes(media.bytes)),
    kv("dimensions", media.width != null && media.height != null ? `${media.width}×${media.height}` : "—"),
    kv("duration_seconds", media.duration_seconds != null ? numText(media.duration_seconds) : "—"),
    kv("sha256", stringifyValue(media.sha256), "break"),
    kv("model", stringifyValue(media.model)),
    kv("sidecar", res.sidecar ? "present" : "absent"),
  ]));
  host.appendChild(jsonDetails("openDesignMediaMeta() JSON", res));
}

function renderVerifyChecks(res) {
  const wrap = el("div", { class: "output-stack" });
  const ok = res && res.ok === true;
  wrap.appendChild(msgNode(ok ? "ok" : "error", ok
    ? `portable verify passed for ${stringifyValue(res.platform)} / ${stringifyValue(res.role)}`
    : `portable verify failed for ${stringifyValue(res?.platform)} / ${stringifyValue(res?.role)}${res?.message ? `: ${res.message}` : ""}`));
  wrap.appendChild(el("div", { class: "kv-grid" }, [
    kv("platform", stringifyValue(res?.platform)),
    kv("role", stringifyValue(res?.role)),
    kv("portable", res?.portable === true ? "true" : stringifyValue(res?.portable)),
    kv("host_authoritative", res?.host_authoritative === true ? "true" : stringifyValue(res?.host_authoritative)),
  ]));
  const checks = Array.isArray(res?.checks) ? res.checks : [];
  if (checks.length) {
    const thead = el("thead", {}, [
      el("tr", {}, ["check", "status", "detail"].map((h) => el("th", { text: h }))),
    ]);
    const tbody = el("tbody", {}, checks.map((check) => {
      const status = String(check?.status || "skipped");
      const badgeClass = status === "pass" ? "ok" : status === "fail" ? "bad" : "";
      return el("tr", {}, [
        el("td", { class: "mono", text: stringifyValue(check?.name) }),
        el("td", {}, [el("span", { class: `badge ${badgeClass}`, text: status })]),
        el("td", { text: stringifyValue(check?.detail) }),
      ]);
    }));
    wrap.appendChild(el("div", { class: "table-wrap" }, [
      el("table", { "data-testid": "verify-checks" }, [thead, tbody]),
    ]));
  }
  return wrap;
}

async function onLibraryVerify(id, host) {
  if (!host) return;
  clear(host);
  host.appendChild(msgNode("info", `openDesignMediaVerify(${id}, ${state.platformId})…`));
  const res = await callNative("openDesignMediaVerify", id, state.platformId);
  clear(host);
  if (!res || typeof res !== "object") {
    host.appendChild(msgNode("error", `verify failed: ${errorText(res)}`));
    return;
  }
  host.appendChild(renderVerifyChecks(res));
  host.appendChild(jsonDetails("openDesignMediaVerify() JSON", res));
}

function normalizeRoleFor(meta) {
  const kind = String(meta?.kind || "");
  if (kind === "image") return state.role === "cover" || state.role === "music_cover" ? state.role : "cover";
  if (kind === "video") return state.role === "clip" || state.role === "music_wrap" ? state.role : "clip";
  if (kind === "audio") return "audio";
  return state.role;
}

function renderNormalizeResult(host, res, id) {
  if (!host) return;
  clear(host);
  host.appendChild(msgNode("ok", `normalized ${stringifyValue(res.kind)} ${stringifyValue(res.id ?? id)} (${numText(res.width)}×${numText(res.height)}, ${formatBytes(res.bytes)})`));
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("id", stringifyValue(res.id ?? id)),
    kv("kind", stringifyValue(res.kind)),
    kv("width", numText(res.width)),
    kv("height", numText(res.height)),
    kv("bytes", formatBytes(res.bytes)),
    kv("sha256", stringifyValue(res.sha256), "break"),
    kv("postprocess", Array.isArray(res.postprocess) ? res.postprocess.join(", ") : stringifyValue(res.postprocess)),
  ]));
  host.appendChild(jsonDetails("openDesignNormalizeMedia() JSON", res));
}

async function onLibraryNormalize(id, meta, host) {
  if (!host) return;
  clear(host);
  const role = normalizeRoleFor(meta);
  const focalX = state.spatial?.focal?.x;
  const focalY = state.spatial?.focal?.y;
  const options = meta?.kind === "image"
    ? {
        fit: "cover",
        allowUpscale: false,
        focalX: Number.isFinite(focalX) ? focalX : 0.5,
        focalY: Number.isFinite(focalY) ? focalY : 0.5,
      }
    : {};
  host.appendChild(msgNode("info", `openDesignNormalizeMedia(${id}, ${state.platformId}, ${role})…`));
  const res = await callNative("openDesignNormalizeMedia", id, state.platformId, role, JSON.stringify(options));
  if (!res || res.ok === false) {
    clear(host);
    host.appendChild(msgNode("error", `normalize failed: ${errorText(res)}`));
    host.appendChild(jsonDetails("Raw normalize error", res));
    return;
  }
  // Refresh first so a normalized/replaced library row cannot wipe the result we report.
  await refreshLibrary();
  const targetHost = document.querySelector(`[data-testid="library-item-output-${id}"]`)
    || (res.id ? document.querySelector(`[data-testid="library-item-output-${res.id}"]`) : null)
    || host;
  renderNormalizeResult(targetHost, res, id);
}

function renderLibrary() {
  const host = $("library-list");
  if (!host) return;
  clear(host);
  const media = Array.isArray(state.library) ? state.library : [];
  if (!media.length) {
    host.appendChild(msgNode("empty", "no generated media stored yet"));
    return;
  }
  for (const meta of media) {
    if (!meta || typeof meta !== "object") continue;
    const id = String(meta.id ?? "");
    const item = el("div", {
      class: "result-item",
      dataset: { mediaId: id, kind: String(meta.kind || "") },
      "data-testid": `library-item-${id}`,
    });
    item.appendChild(previewNode(meta.kind, meta.mime, meta.url, id));
    item.appendChild(el("div", { class: "kv-grid" }, [
      kv("id", id || "—"),
      kv("kind", stringifyValue(meta.kind)),
      kv("mime", stringifyValue(meta.mime)),
      kv("bytes", formatBytes(meta.bytes)),
      kv("width × height", meta.width != null && meta.height != null ? `${meta.width}×${meta.height}` : "—"),
      kv("duration_seconds", meta.duration_seconds != null ? numText(meta.duration_seconds) : "—"),
      kv("model", stringifyValue(meta.model)),
      kv("created_at", stringifyValue(meta.created_at)),
      kv("sha256", stringifyValue(meta.sha256), "break"),
    ]));
    if (meta.prompt) item.appendChild(el("p", { class: "hint", text: String(meta.prompt) }));
    const status = el("div", { class: "output-stack", id: `library-item-output-${id}`, "data-testid": `library-item-output-${id}` });
    const actions = el("div", { class: "result-actions" }, [
      el("button", { type: "button", id: `library-save-${id}`, "data-testid": `library-save-${id}`, text: "Save", disabled: !id }),
      el("button", { type: "button", id: `library-share-${id}`, "data-testid": `library-share-${id}`, text: "Share", disabled: !id }),
      el("button", { type: "button", id: `library-meta-${id}`, "data-testid": `library-meta-${id}`, text: "Metadata", disabled: !id }),
      el("button", { type: "button", id: `library-verify-${id}`, "data-testid": `library-verify-${id}`, text: "Verify", disabled: !id }),
      el("button", { type: "button", id: `library-normalize-${id}`, "data-testid": `library-normalize-${id}`, text: "Normalize", disabled: !id }),
    ]);
    actions.children[0].addEventListener("click", () => { void exportMedia(id, "save", status); });
    actions.children[1].addEventListener("click", () => { void exportMedia(id, "share", status); });
    actions.children[2].addEventListener("click", () => { void onLibraryMeta(id, status); });
    actions.children[3].addEventListener("click", () => { void onLibraryVerify(id, status); });
    actions.children[4].addEventListener("click", () => { void onLibraryNormalize(id, meta, status); });
    item.append(actions, status);
    host.appendChild(item);
  }
}

async function refreshLibrary() {
  const button = $("library-refresh");
  if (button) button.disabled = true;
  try {
    const res = await callNative("openDesignMediaList");
    const host = $("library-list");
    if (!res || res.ok === false) {
      state.library = [];
      if (host) {
        clear(host);
        if (res && (res.code === "E_NATIVE_METHOD" || res.code === "E_NATIVE_UNAVAILABLE")) {
          host.appendChild(msgNode("empty", "generated media library unavailable (native openDesignMediaList not present)"));
        } else {
          host.appendChild(msgNode("error", `media list failed: ${errorText(res)}`));
        }
      }
      return;
    }
    state.library = Array.isArray(res.media) ? res.media : [];
    renderLibrary();
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Disclosure
// ---------------------------------------------------------------------------

function clearDisclosure(platform) {
  const panel = $("disclosure-panel");
  const note = $("disclosure-note");
  if (panel) {
    clear(panel);
    if (platform?.disclosure) panel.appendChild(msgNode("empty", "select a valid role to see its disclosure"));
  }
  if (note) clear(note);
}

function renderDisclosure(plan, platform) {
  const panel = $("disclosure-panel");
  const noteHost = $("disclosure-note");
  if (!panel || !noteHost) return;
  clear(panel);
  clear(noteHost);
  const planDisclosure = plan?.disclosure && typeof plan.disclosure === "object" ? plan.disclosure : null;
  const platformDisclosure = platform?.disclosure && typeof platform.disclosure === "object" ? platform.disclosure : null;
  const disclosure = planDisclosure || platformDisclosure
    ? {
        ...(platformDisclosure || {}),
        ...(planDisclosure || {}),
        evidence: planDisclosure?.evidence ?? platformDisclosure?.evidence ?? null,
      }
    : null;
  if (!disclosure) {
    panel.appendChild(msgNode("empty", "no disclosure metadata available"));
    return;
  }
  const surface = String(disclosure.surface || "none");
  const field = disclosure.field;
  const value = disclosure.value;
  panel.append(
    kv("platform", platform?.id || state.platformId || "—"),
    kv("role", plan?.role || state.role),
    kv("surface", surface),
    kv("field", field == null ? "—" : String(field)),
    kv("value", value == null ? "—" : String(value)),
    kv("evidence", disclosure.evidence == null ? "—" : String(disclosure.evidence)),
  );
  if (surface === "api") {
    noteHost.appendChild(msgNode("info", `API disclosure: ${field ?? "field"} = ${value == null ? "—" : String(value)}`));
  } else if (surface === "web") {
    noteHost.appendChild(msgNode("warn", `Web disclosure required: ${field ?? "operator declaration"} = ${value == null ? "—" : String(value)} · operator_required`));
  } else {
    noteHost.appendChild(msgNode("warn", "No platform disclosure surface; emit synthetic_media metadata with operator_required"));
  }
  noteHost.appendChild(jsonDetails("Disclosure JSON", disclosure));
}

// ---------------------------------------------------------------------------
// Spatial direction
// ---------------------------------------------------------------------------

function buildSpatialGrid() {
  const grid = $("spatial-grid");
  if (!grid) return;
  clear(grid);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const button = el("button", {
        type: "button",
        id: `spatial-cell-${row}-${col}`,
        "data-testid": `spatial-cell-${row}-${col}`,
        "data-row": String(row),
        "data-col": String(col),
        "aria-label": `Touch cell row ${row + 1} column ${col + 1}`,
        text: `R${row + 1}C${col + 1}`,
      });
      button.addEventListener("click", () => {
        const nx = (col + 0.5) / 3;
        const ny = (row + 0.5) / 3;
        const xInput = $("spatial-touch-x");
        const yInput = $("spatial-touch-y");
        if (xInput) xInput.value = nx.toFixed(3);
        if (yInput) yInput.value = ny.toFixed(3);
        for (const other of grid.querySelectorAll("button")) other.classList.toggle("active", other === button);
        void runSpatial({ touch: { norm_x: nx, norm_y: ny }, mode: "touch" });
      });
      grid.appendChild(button);
    }
  }
}

function syncSpatialTarget(plan) {
  const width = Number(plan?.width);
  const height = Number(plan?.height);
  if (Number.isFinite(width) && width > 0) {
    const w = $("spatial-width");
    if (w) w.value = String(Math.round(width));
  }
  if (Number.isFinite(height) && height > 0) {
    const h = $("spatial-height");
    if (h) h.value = String(Math.round(height));
  }
}

function readSpatialTarget() {
  const w = Number($("spatial-width")?.value);
  const h = Number($("spatial-height")?.value);
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) {
    return { ok: false, error: "target width and height must be positive integers" };
  }
  return { ok: true, width: w, height: h };
}

function renderSnapshot() {
  const host = $("spatial-snapshot-output");
  if (!host) return;
  clear(host);
  if (!state.snapshot) {
    host.appendChild(msgNode("empty", "no DualSense snapshot loaded; touch fallback still works"));
    return;
  }
  const snap = state.snapshot;
  const pose = snap.pose && typeof snap.pose === "object" ? snap.pose : {};
  host.appendChild(msgNode("ok", "DualSense spatial snapshot loaded"));
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("reports", numText(snap.reports)),
    kv("transport", stringifyValue(snap.transport)),
    kv("rate_hz", numText(snap.rate_hz)),
    kv("pitch_deg", numText(pose.pitch_deg)),
    kv("roll_deg", numText(pose.roll_deg)),
    kv("tilt", stringifyValue(pose.tilt)),
    kv("nav", stringifyValue(snap.nav)),
    kv("touches", Array.isArray(snap.touches) ? String(snap.touches.length) : "0"),
  ]));
  host.appendChild(jsonDetails("Spatial snapshot JSON", snap));
}

async function onSnapshot() {
  const host = $("spatial-snapshot-output");
  if (host) {
    clear(host);
    host.appendChild(msgNode("info", "reading native spatial() snapshot…"));
  }
  const res = await callNative("spatial");
  if (res && res.ok === true && res.spatial && typeof res.spatial === "object") {
    state.snapshot = res.spatial;
    renderSnapshot();
    if (res.text) host?.appendChild(msgNode("info", String(res.text)));
    announce("DualSense snapshot loaded");
    return;
  }
  state.snapshot = null;
  if (host) {
    clear(host);
    if (res && res.code === "E_NO_DATA") {
      host.appendChild(msgNode("warn", "no DualSense frames yet; use the touch fallback below"));
    } else if (res && (res.code === "E_NATIVE_METHOD" || res.code === "E_NATIVE_UNAVAILABLE")) {
      host.appendChild(msgNode("empty", "native spatial snapshot unavailable; touch fallback still works"));
    } else {
      host.appendChild(msgNode("error", `snapshot failed: ${errorText(res)}`));
      host.appendChild(jsonDetails("Raw snapshot response", res));
    }
  }
}

function renderSpatial(res) {
  const host = $("spatial-output");
  if (!host) return;
  clear(host);
  if (!res || res.ok === false) {
    host.appendChild(msgNode("error", `directionSpatial failed: ${errorText(res)}`));
    if (res && typeof res === "object") host.appendChild(jsonDetails("Raw spatial error", res));
    return;
  }
  const spatial = res.spatial && typeof res.spatial === "object" ? res.spatial : null;
  if (!spatial) {
    host.appendChild(msgNode("error", "directionSpatial returned no spatial block"));
    host.appendChild(jsonDetails("Raw spatial response", res));
    return;
  }
  state.spatial = spatial;
  host.appendChild(msgNode("ok", `spatial direction source: ${stringifyValue(spatial.source)}`));
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("focal x", numText(spatial.focal?.x)),
    kv("focal y", numText(spatial.focal?.y)),
    kv("crop", spatial.crop ? `${spatial.crop.x},${spatial.crop.y} ${spatial.crop.w}×${spatial.crop.h}` : "—"),
    kv("zoom", numText(spatial.zoom)),
    kv("nav", stringifyValue(spatial.nav)),
    kv("pan", spatial.pan ? `dx ${numText(spatial.pan.dx)} · dy ${numText(spatial.pan.dy)}` : "—"),
    kv("grid", spatial.grid ? `col ${spatial.grid.col} · row ${spatial.grid.row}` : "—"),
    kv("source", stringifyValue(spatial.source)),
  ]));
  host.appendChild(jsonDetails("directionSpatial() JSON", res));
}

async function ensureSnapshot() {
  if (state.snapshot && typeof state.snapshot === "object") return true;
  const res = await callNative("spatial");
  if (res && res.ok === true && res.spatial && typeof res.spatial === "object") {
    state.snapshot = res.spatial;
    renderSnapshot();
    return true;
  }
  state.snapshot = null;
  return false;
}

async function runSpatial(options = {}) {
  const target = readSpatialTarget();
  if (!target.ok) {
    renderSpatial({ ok: false, code: "E_ARGUMENT", message: target.error });
    return;
  }
  // Omit the snapshot key when no snapshot was read so native back-fills the live snapshot.
  const input = {
    target: { width: target.width, height: target.height },
  };
  if (state.snapshot && typeof state.snapshot === "object") input.snapshot = state.snapshot;
  if (options.touch) input.touch = options.touch;
  if (options.mode) input.mode = options.mode;
  const host = $("spatial-output");
  if (host) {
    clear(host);
    host.appendChild(msgNode("info", "computing directionSpatial…"));
  }
  const res = await callNative("directionSpatial", JSON.stringify(input));
  renderSpatial(res);
  if (res && res.ok) announce("Spatial direction computed");
}

async function onRunDualsense() {
  const selected = $("spatial-mode")?.value || "auto";
  const mode = selected === "touch" ? "auto" : selected;
  await ensureSnapshot();
  await runSpatial({ mode });
}

async function onRunTouch() {
  const nx = Number($("spatial-touch-x")?.value);
  const ny = Number($("spatial-touch-y")?.value);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
    renderSpatial({ ok: false, code: "E_ARGUMENT", message: "touch norm_x and norm_y must be finite numbers" });
    return;
  }
  const selected = $("spatial-mode")?.value || "auto";
  const mode = selected === "dualsense" ? "touch" : selected;
  await runSpatial({ touch: { norm_x: nx, norm_y: ny }, mode });
}

// ---------------------------------------------------------------------------
// Self-improvement
// ---------------------------------------------------------------------------

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function fallbackCoverBytes() {
  const width = 16;
  const height = 16;
  const bytes = new Uint8Array(width * height * 4);
  const palette = [
    [255, 92, 138, 255],
    [255, 179, 71, 255],
    [79, 214, 232, 255],
    [95, 211, 141, 255],
    [11, 12, 15, 255],
    [141, 149, 168, 255],
  ];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const band = (x < 8 ? 0 : 1) + (y < 8 ? 0 : 2);
      const color = palette[band];
      bytes[offset] = Math.min(255, color[0] + (x % 4) * 3);
      bytes[offset + 1] = Math.min(255, color[1] + (y % 4) * 3);
      bytes[offset + 2] = color[2];
      bytes[offset + 3] = color[3];
    }
  }
  return bytes;
}

function paletteFromBytes(bytes, width, height) {
  const counts = new Map();
  const total = width * height;
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    const key = ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const entries = [];
  for (const [key, count] of counts) entries.push({ key, count });
  entries.sort((a, b) => b.count - a.count || a.key - b.key);
  return entries.slice(0, 8).map(({ key, count }) => ({
    rgba: [(key >>> 24) & 255, (key >>> 16) & 255, (key >>> 8) & 255, key & 255],
    count,
  }));
}

function hexOf(rgba) {
  const hex = (n) => n.toString(16).padStart(2, "0");
  const base = `#${hex(rgba[0])}${hex(rgba[1])}${hex(rgba[2])}`;
  return rgba[3] === 255 ? base : `${base}${hex(rgba[3])}`;
}

function renderPalette() {
  const host = $("si-palette");
  const rawHost = $("si-color-raw");
  if (!host) return;
  clear(host);
  if (rawHost) clear(rawHost);
  if (!state.palette.length) {
    host.appendChild(msgNode("empty", "palette unavailable"));
    return;
  }
  for (const entry of state.palette) {
    const hex = hexOf(entry.rgba);
    let rows = [];
    let parsedNotation = "";
    try {
      const parsed = parseColor(hex);
      if (parsed && parsed.ok) {
        parsedNotation = parsed.notation || "";
        rows = formatAll(parsed.color);
      } else {
        rows = formatAll(fromRgba8(entry.rgba[0], entry.rgba[1], entry.rgba[2], entry.rgba[3]));
      }
    } catch {
      rows = [];
    }
    const rgbRow = rows.find((row) => row.id === "rgb");
    const oklchRow = rows.find((row) => row.id === "oklch");
    const swatch = el("div", { class: "swatch" });
    swatch.style.background = `rgba(${entry.rgba[0]}, ${entry.rgba[1]}, ${entry.rgba[2]}, ${(entry.rgba[3] / 255).toFixed(3)})`;
    host.appendChild(el("div", { class: "palette-item", "data-testid": "si-palette-item" }, [
      swatch,
      el("div", { class: "palette-text" }, [
        el("div", { class: "palette-hex", text: `${hex} · ${entry.count} px` }),
        el("div", { class: "palette-sub", text: `${rgbRow?.text || ""} · ${oklchRow?.text || ""}` }),
        el("div", { class: "palette-sub", text: `parseColor: ${parsedNotation || "—"}` }),
      ]),
    ]));
  }
  const dominant = state.palette[0];
  if (rawHost && dominant) {
    const hex = hexOf(dominant.rgba);
    let rows = [];
    let parsed = null;
    try {
      parsed = parseColor(hex);
      if (parsed && parsed.ok) rows = formatAll(parsed.color);
    } catch {
      rows = [];
    }
    rawHost.appendChild(msgNode("info", `dominant ${hex} · parseColor ${parsed && parsed.ok ? parsed.notation : "unrecognized"} · ${rows.length} notations`));
    if (rows.length) {
      const list = el("div", { class: "notation-list", "data-testid": "si-color-notations" }, rows.slice(0, 12).map((row) => el("div", { class: "notation-row" }, [
        el("div", { class: "n-label", text: row.label }),
        el("div", { class: "n-value", text: row.text || "—" }),
      ])));
      rawHost.appendChild(el("details", { class: "raw" }, [
        el("summary", { text: `All ${rows.length} color notations (showing first 12)` }),
        list,
      ]));
    }
  }
}

function buildPixelFixture(bytes, width, height, encodedRgba) {
  const coords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [Math.floor(width / 2), Math.floor(height / 2)],
    [width - 1, height - 1],
  ];
  const points = coords.map(([x, y]) => {
    const offset = (y * width + x) * 4;
    return { x, y, rgba: [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]] };
  });
  return {
    width,
    height,
    encodedRgba,
    points,
    invalid: [
      { x: -1, y: 0, kind: "out_of_bounds" },
      { x: width, y: 0, kind: "out_of_bounds" },
      { x: 0, y: height, kind: "out_of_bounds" },
      { x: 0.5, y: 0, kind: "invalid_coordinate" },
      { x: "1", y: 0, kind: "invalid_coordinate" },
    ],
  };
}

async function loadCoverFixture() {
  let bytes = null;
  let fixture = null;
  let via = "fallback";
  try {
    const pngBytes = base64ToBytes(COVER_PNG_BASE64);
    const decoded = await decodePngStraight(pngBytes, { maxPixels: 4096 });
    if (decoded && decoded.width === 16 && decoded.height === 16) {
      bytes = new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength);
      fixture = { width: 16, height: 16, encodedRgba: bytesToBase64(bytes) };
      via = "PNG via xxt-png.mjs";
    }
  } catch {
    bytes = null;
    fixture = null;
  }
  if (!bytes || !fixture) {
    bytes = fallbackCoverBytes();
    fixture = { width: 16, height: 16, encodedRgba: bytesToBase64(bytes) };
    via = "inline RGBA fallback";
  }
  state.coverBytes = bytes;
  state.coverFixture = fixture;
  state.pixelFixture = buildPixelFixture(bytes, 16, 16, fixture.encodedRgba);
  state.palette = paletteFromBytes(bytes, 16, 16);
  const badge = $("si-fixture");
  if (badge) {
    badge.textContent = `fixture: 16×16 · ${via}`;
    badge.className = "badge ok";
  }
  renderPalette();
}

function buildSelfImproveFixtures() {
  const fixtures = {
    color: {
      rgba8: COLOR_GOLDEN_RGBA8.map((entry) => entry.slice()),
      goldenSha256: COLOR_GOLDEN_SHA256,
    },
  };
  if (state.pixelFixture) fixtures.pixel = state.pixelFixture;
  if (state.coverFixture) {
    fixtures.cover = state.coverFixture;
    fixtures.palette = state.coverFixture;
  }
  return fixtures;
}

function parseHistoryValue(value) {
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

function renderHistory() {
  const host = $("si-history");
  const badge = $("si-storage");
  if (badge) badge.textContent = `history storage: ${state.historyStorage}`;
  if (!host) return;
  clear(host);
  const entries = state.history;
  if (!entries.length) {
    host.appendChild(msgNode("empty", "no self-improvement history yet"));
    return;
  }
  const thead = el("thead", {}, [
    el("tr", {}, ["round", "target", "candidate", "baseline_ms", "best_ms", "guard", "kept", "reason", "guard_errors", "timestamp"].map((h) => el("th", { text: h }))),
  ]);
  const tbody = el("tbody", {}, entries.slice(-20).reverse().map((entry) => el("tr", {}, [
    el("td", { text: numText(entry.round) }),
    el("td", { class: "mono", text: stringifyValue(entry.target) }),
    el("td", { class: "mono", text: stringifyValue(entry.candidate) }),
    el("td", { text: numText(entry.baseline_ms) }),
    el("td", { text: numText(entry.best_ms) }),
    el("td", { text: entry.guard_pass === true ? "pass" : "fail" }),
    el("td", { text: entry.kept === true ? "kept" : "rejected" }),
    el("td", { text: stringifyValue(entry.reason) }),
    el("td", { text: Array.isArray(entry.guard_errors) && entry.guard_errors.length ? entry.guard_errors.map(stringifyValue).join("; ") : "—" }),
    el("td", { class: "mono", text: stringifyValue(entry.timestamp) }),
  ])));
  host.appendChild(el("div", { class: "table-wrap" }, [
    el("table", { "data-testid": "si-history-table" }, [thead, tbody]),
  ]));
  if (state.historyStorage === "localStorage") {
    host.appendChild(msgNode("info", "history is persisted in localStorage fallback (native selfImproveHistory/saveSelfImproveHistory unavailable)"));
  }
}

async function loadHistory() {
  const res = await callNative("selfImproveHistory");
  if (res && res.ok !== false && Object.prototype.hasOwnProperty.call(res, "history")) {
    const parsed = parseHistoryValue(res.history);
    if (parsed || res.history === null || res.history === "") {
      state.history = trimHistory(parsed || []);
      state.historyStorage = "native";
      renderHistory();
      return state.history;
    }
  }
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    const parsed = parseHistoryValue(raw);
    if (parsed) {
      state.history = trimHistory(parsed);
      state.historyStorage = "localStorage";
      renderHistory();
      return state.history;
    }
  } catch {
    // localStorage may be unavailable; history simply starts empty.
  }
  state.history = [];
  state.historyStorage = "localStorage";
  renderHistory();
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
    window.localStorage.setItem(HISTORY_STORAGE_KEY, json);
    state.historyStorage = "localStorage";
    state.history = bounded;
    return { storage: "localStorage", ok: true };
  } catch (error) {
    return { storage: "none", ok: false, error: error && error.message ? error.message : String(error) };
  }
}

async function loadSelfImproveEngine() {
  const badge = $("si-engine");
  const runBtn = $("si-run");
  const advBtn = $("si-adversarial");
  const host = $("si-strategies");
  try {
    // Lazy literal dynamic import: the rest of the page still works if the optional engine asset is absent.
    const mod = await import("../self-improve/engine.mjs");
    if (!mod || typeof mod.runSelfImprove !== "function" || typeof mod.listStrategies !== "function" || typeof mod.adversarialSelfTest !== "function") {
      throw new Error("engine module is missing required exports (runSelfImprove/listStrategies/adversarialSelfTest)");
    }
    state.engine = mod;
    if (badge) {
      badge.textContent = `engine: ${typeof mod.ENGINE_VERSION === "string" ? mod.ENGINE_VERSION : "ready"}`;
      badge.className = "badge ok";
    }
    if (runBtn) runBtn.disabled = false;
    if (advBtn) advBtn.disabled = false;
    if (host) {
      clear(host);
      const strategies = typeof mod.listStrategies === "function" ? mod.listStrategies({ extended: true }) : [];
      if (Array.isArray(strategies) && strategies.length) {
        const thead = el("thead", {}, [
          el("tr", {}, ["strategy", "target", "label"].map((h) => el("th", { text: h }))),
        ]);
        const tbody = el("tbody", {}, strategies.map((strategy) => el("tr", {}, [
          el("td", { class: "mono", text: stringifyValue(strategy?.id) }),
          el("td", { class: "mono", text: stringifyValue(strategy?.target) }),
          el("td", { text: stringifyValue(strategy?.label) }),
        ])));
        host.appendChild(el("div", { class: "table-wrap" }, [
          el("table", { "data-testid": "si-strategies-table" }, [thead, tbody]),
        ]));
      }
    }
  } catch (error) {
    state.engine = null;
    const message = error && error.message ? error.message : String(error);
    if (badge) {
      badge.textContent = `engine: unavailable — ${message}`;
      badge.className = "badge error";
    }
    if (runBtn) runBtn.disabled = true;
    if (advBtn) advBtn.disabled = true;
    if (host) {
      clear(host);
      host.appendChild(msgNode("error", `Self-improvement engine module (../self-improve/engine.mjs) could not be loaded: ${message}`));
    }
  }
}

function clampInt(raw, min, max, fallback) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function renderSelfTest(res) {
  const host = $("si-selftest");
  if (!host) return;
  clear(host);
  if (!res || typeof res !== "object") {
    host.appendChild(msgNode("error", `adversarialSelfTest failed: ${errorText(res)}`));
    host.dataset.ok = "false";
    return;
  }
  const ok = res.ok === true;
  host.dataset.ok = String(ok);
  const checks = Array.isArray(res.checks) ? res.checks : [];
  const skipped = checks.filter((check) => /^skipped\b/i.test(String(check?.detail || "")));
  const okText = skipped.length
    ? `Adversarial self-test passed with ${skipped.length} skipped check(s): ${skipped.map((check) => stringifyValue(check?.id)).join(", ")}.`
    : "Adversarial self-test passed (fails closed on all checks).";
  host.appendChild(msgNode(ok ? (skipped.length ? "warn" : "ok") : "error", ok
    ? okText
    : "Adversarial self-test reported failures."));
  if (checks.length) {
    const thead = el("thead", {}, [
      el("tr", {}, ["check", "ok", "detail"].map((h) => el("th", { text: h }))),
    ]);
    const tbody = el("tbody", {}, checks.map((check) => el("tr", { "data-check-id": stringifyValue(check?.id) }, [
      el("td", { class: "mono", text: stringifyValue(check?.id) }),
      el("td", { text: check?.ok === true ? "pass" : "fail" }),
      el("td", { text: stringifyValue(check?.detail) }),
    ])));
    host.appendChild(el("div", { class: "table-wrap" }, [
      el("table", { "data-testid": "si-selftest-table" }, [thead, tbody]),
    ]));
  }
}

async function onAdversarialSelfTest() {
  if (!state.engine || state.selfTestRunning) return;
  state.selfTestRunning = true;
  const adv = $("si-adversarial");
  const run = $("si-run");
  if (adv) adv.disabled = true;
  if (run) run.disabled = true;
  const host = $("si-selftest");
  if (host) {
    clear(host);
    host.appendChild(msgNode("info", "running adversarial self-test…"));
  }
  try {
    if (!state.coverFixture || !state.pixelFixture) await loadCoverFixture();
    const options = { color: COLOR_CORE, fixtures: buildSelfImproveFixtures() };
    const res = await state.engine.adversarialSelfTest(options);
    renderSelfTest(res);
    announce(res && res.ok ? "Adversarial self-test passed" : "Adversarial self-test failed");
  } catch (error) {
    renderSelfTest({ ok: false, checks: [{ id: "exception", ok: false, detail: error && error.message ? error.message : String(error) }] });
  } finally {
    state.selfTestRunning = false;
    if (adv) adv.disabled = false;
    if (run) run.disabled = false;
  }
}

function renderSelfImproveSummary(result) {
  const host = $("si-summary");
  const roundsHost = $("si-rounds-list");
  if (!host) return;
  clear(host);
  if (!result || result.ok === false) {
    host.dataset.ok = "false";
    host.appendChild(msgNode("error", `Self-improvement failed closed: ${errorText(result)}`));
    if (result && typeof result === "object") host.appendChild(jsonDetails("Raw failure", result));
    if (roundsHost) clear(roundsHost);
    return;
  }
  host.dataset.ok = "true";
  const summary = result.summary && typeof result.summary === "object" ? result.summary : {};
  const baseline = result.baseline && typeof result.baseline === "object" ? result.baseline : {};
  const best = result.best && typeof result.best === "object" ? result.best : {};
  host.appendChild(msgNode("ok", `Self-improvement finished: kept=${numText(summary.kept)}, rejected=${numText(summary.rejected)}, guardFailures=${numText(summary.guardFailures)}`));
  const rounds = Array.isArray(result.rounds) ? result.rounds : [];
  if (rounds.length) {
    const ran = rounds.map((round) => `${stringifyValue(round.candidate)} (${stringifyValue(round.target)}, ${round.kept === true ? "kept" : "reverted"})`).join(", ");
    host.appendChild(msgNode("info", `strategies ran (${rounds.length}): ${ran}`));
  }
  host.appendChild(el("div", { class: "kv-grid" }, [
    kv("schema", stringifyValue(result.schema)),
    kv("baseline.strategy", stringifyValue(baseline.strategy)),
    kv("baseline.ms", numText(baseline.ms)),
    kv("best.strategy", stringifyValue(best.strategy)),
    kv("best.ms", numText(best.ms)),
    kv("speedup", typeof summary.speedup === "number" ? `${summary.speedup.toFixed(3)}×` : stringifyValue(summary.speedup)),
    kv("kept", numText(summary.kept)),
    kv("rejected", numText(summary.rejected)),
    kv("guardFailures", numText(summary.guardFailures)),
  ]));
  if (roundsHost) {
    clear(roundsHost);
    if (!rounds.length) {
      roundsHost.appendChild(msgNode("empty", "no rounds recorded"));
    } else {
      const thead = el("thead", {}, [
        el("tr", {}, ["round", "target", "candidate", "baseline_ms", "best_ms", "guard", "kept", "reason", "guard_errors"].map((h) => el("th", { text: h }))),
      ]);
      const tbody = el("tbody", {}, rounds.map((round) => el("tr", {}, [
        el("td", { text: numText(round.round) }),
        el("td", { class: "mono", text: stringifyValue(round.target) }),
        el("td", { class: "mono", text: stringifyValue(round.candidate) }),
        el("td", { text: numText(round.baseline_ms) }),
        el("td", { text: numText(round.best_ms) }),
        el("td", { text: round.guard_pass === true ? "pass" : "fail" }),
        el("td", { text: round.kept === true ? "kept" : "reverted" }),
        el("td", { text: stringifyValue(round.reason) }),
        el("td", { text: Array.isArray(round.guard_errors) && round.guard_errors.length ? round.guard_errors.map(stringifyValue).join("; ") : "—" }),
      ])));
      roundsHost.appendChild(el("div", { class: "table-wrap" }, [
        el("table", { "data-testid": "si-rounds-table" }, [thead, tbody]),
      ]));
    }
  }
  host.appendChild(jsonDetails("Raw self-improvement result", {
    ok: result.ok,
    schema: result.schema,
    baseline: result.baseline,
    best: result.best,
    summary: result.summary,
    rounds: result.rounds,
    history: result.history,
  }));
}

async function onRunSelfImprove() {
  if (!state.engine || state.runningSelfImprove) return;
  state.runningSelfImprove = true;
  const run = $("si-run");
  const adv = $("si-adversarial");
  if (run) run.disabled = true;
  if (adv) adv.disabled = true;
  const summaryHost = $("si-summary");
  if (summaryHost) {
    clear(summaryHost);
    summaryHost.appendChild(msgNode("info", "running guarded self-improvement over cover/palette fixture…"));
  }
  try {
    if (!state.coverFixture || !state.pixelFixture) await loadCoverFixture();
    const prior = await loadHistory();
    const fixtures = buildSelfImproveFixtures();
    const hasExtended = Boolean(fixtures.pixel && fixtures.cover && fixtures.palette);
    const maxRounds = hasExtended ? 6 : 4;
    const rounds = clampInt($("si-rounds")?.value, 1, maxRounds, maxRounds);
    const iterations = clampInt($("si-iterations")?.value, 1, 256, 16);
    const roundsInput = $("si-rounds");
    const iterInput = $("si-iterations");
    if (roundsInput) roundsInput.value = String(rounds);
    if (iterInput) iterInput.value = String(iterations);
    let activeFixtures = fixtures;
    let effectiveRounds = rounds;
    let effectiveIterations = iterations;
    let note = "";
    const droppedTargets = [];
    let result = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const options = {
        color: COLOR_CORE,
        rounds: effectiveRounds,
        iterations: effectiveIterations,
        history: prior,
        fixtures: activeFixtures,
      };
      result = await state.engine.runSelfImprove(options);
      const metricError = Boolean(
        result && result.ok === false && result.error && result.error.code === "E_METRIC"
        && /is zero/i.test(String(result.error.message || "")),
      );
      if (!metricError) break;
      const message = String(result.error.message || "");
      if (effectiveIterations < 256) {
        effectiveIterations = Math.min(256, Math.max(effectiveIterations * 4, 64));
        note = "Raised iterations to make the fast candidate measurable at browser clock resolution.";
        continue;
      }
      const match = /(?:candidate|baseline)\s+(color|pixel|cover|palette)\b/i.exec(message)
        || /\b(pixel|palette|cover)\b/i.exec(message);
      const dropped = match ? match[1].toLowerCase() : "";
      if (dropped && dropped !== "color" && activeFixtures[dropped]) {
        const next = { color: activeFixtures.color };
        for (const key of ["pixel", "cover", "palette"]) {
          if (key !== dropped && activeFixtures[key]) next[key] = activeFixtures[key];
        }
        activeFixtures = next;
        const eligible = 1 + (next.pixel ? 3 : 0) + (next.cover ? 1 : 0) + (next.palette ? 1 : 0);
        effectiveRounds = Math.min(rounds, eligible);
        droppedTargets.push(dropped);
        const ran = ["color"].concat(next.cover ? ["cover"] : [], next.palette ? ["palette"] : []).join(" + ");
        note = `Strategies skipped on this device (browser clock resolution is too coarse at ${effectiveIterations} iterations): ${droppedTargets.join(", ")}; ran ${ran}.`;
        continue;
      }
      break;
    }
    renderSelfImproveSummary(result);
    if (note && result && result.ok) {
      const summaryHost = $("si-summary");
      if (summaryHost) summaryHost.appendChild(msgNode("info", `${note} (iterations=${effectiveIterations})`));
    }
    const nextHistory = parseHistoryValue(result && result.history);
    if (nextHistory) {
      const saved = await saveHistory(nextHistory);
      if (!saved.ok) {
        const host = $("si-summary");
        if (host) host.appendChild(msgNode("error", `history save failed: ${saved.error}`));
      }
    }
    renderHistory();
    announce(result && result.ok ? "Self-improvement finished" : "Self-improvement failed closed");
  } catch (error) {
    renderSelfImproveSummary({ ok: false, error: error && error.message ? error.message : String(error) });
  } finally {
    state.runningSelfImprove = false;
    if (run) run.disabled = false;
    if (adv) adv.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

async function refreshAll() {
  setNativeBanner();
  await safeRun(loadSettings(), "settings");
  await Promise.allSettled([
    safeRun(loadPlatforms(), "platforms"),
    safeRun(loadCatalog(true), "catalog"),
    safeRun(refreshBudget(), "budget"),
    safeRun(refreshLibrary(), "library"),
    safeRun(loadSelfImproveEngine(), "self-improve engine"),
    safeRun(loadCoverFixture(), "cover fixture"),
    safeRun(loadHistory(), "history"),
    safeRun(ensureSnapshot(), "spatial snapshot"),
  ]);
  if (state.plan && state.models) applyPlanToForm(state.plan);
  updateGenerateButton();
}

async function safeRun(promise, label) {
  try {
    await promise;
  } catch (error) {
    console.error(label, error);
  }
}

function bindClick(id, handler, label) {
  const node = $(id);
  if (!node) return;
  node.addEventListener("click", (event) => {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    Promise.resolve()
      .then(() => handler(event))
      .catch((error) => {
        console.error(label || id, error);
        announce(`${label || id} failed: ${error && error.message ? error.message : String(error)}`);
      });
  });
}

function initControls() {
  const platformSelect = $("plan-platform");
  if (platformSelect) {
    platformSelect.addEventListener("change", () => {
      state.platformId = platformSelect.value;
      void refreshPlan();
    });
  }
  for (const role of ROLES) {
    const button = $(`role-${role}`);
    if (!button) continue;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      state.role = role;
      void refreshPlan();
    });
  }
  const kindSelect = $("gen-kind");
  if (kindSelect) {
    kindSelect.addEventListener("change", () => {
      populateModelSelect();
    });
  }
  const modelSelect = $("gen-model");
  if (modelSelect) {
    modelSelect.addEventListener("change", () => {
      onModelChanged();
    });
  }
  const resSelect = $("gen-resolution");
  if (resSelect) {
    resSelect.addEventListener("change", () => {
      const model = selectedModel();
      if (model) populateAspectSelect(model, "");
      onFormChanged();
    });
  }
  for (const id of [
    "gen-aspect", "gen-video-ratio", "gen-video-resolution", "gen-video-duration",
    "gen-generate-audio", "gen-voice", "gen-operation", "gen-prompt",
  ]) {
    const node = $(id);
    if (node) {
      node.addEventListener("change", onFormChanged);
      node.addEventListener("input", onFormChanged);
    }
  }
  const optionsHost = $("gen-options");
  if (optionsHost) {
    optionsHost.addEventListener("change", onFormChanged);
    optionsHost.addEventListener("input", onFormChanged);
  }
  const editToggle = $("gen-edit-toggle");
  if (editToggle) {
    editToggle.addEventListener("change", () => {
      updateEditControls(selectedModel());
      onFormChanged();
    });
  }
  for (const [id, role] of [["gen-ref-file", "reference"], ["gen-mask-file", "mask"], ["gen-markup-file", "markup"]]) {
    const input = $(id);
    if (input) input.addEventListener("change", () => { void onRefFileChange(role, input); });
  }
  const taskSelect = $("gen-task");
  if (taskSelect) taskSelect.addEventListener("change", onFormChanged);
  const confirmBox = $("gen-confirm");
  if (confirmBox) confirmBox.addEventListener("change", updateGenerateButton);

  bindClick("gen-dry-run", onDryRun, "dry run");
  bindClick("gen-generate", onGenerate, "generate");
  bindClick("gen-catalog-refresh", () => loadCatalog(true), "refresh catalog");
  bindClick("budget-save", onSaveBudget, "save budget");
  bindClick("budget-refresh", refreshBudget, "refresh budget");
  bindClick("library-refresh", refreshLibrary, "refresh library");
  bindClick("spatial-snapshot", onSnapshot, "spatial snapshot");
  bindClick("spatial-run-dualsense", onRunDualsense, "spatial dualsense");
  bindClick("spatial-run-touch", onRunTouch, "spatial touch");
  bindClick("si-run", onRunSelfImprove, "self-improvement");
  bindClick("si-adversarial", onAdversarialSelfTest, "adversarial self-test");
  bindClick("direction-refresh", refreshAll, "refresh all");
}

async function init() {
  initControls();
  buildSpatialGrid();
  setNativeBanner();
  await safeRun(loadSettings(), "settings");
  await safeRun(loadPlatforms(), "platforms");
  await safeRun(loadCatalog(), "catalog");
  if (state.plan && state.models) applyPlanToForm(state.plan);
  await Promise.allSettled([
    safeRun(refreshBudget(), "budget"),
    safeRun(refreshLibrary(), "library"),
    safeRun(loadSelfImproveEngine(), "self-improve engine"),
    safeRun(loadCoverFixture(), "cover fixture"),
    safeRun(loadHistory(), "history"),
    safeRun(ensureSnapshot(), "spatial snapshot"),
  ]);
  updateGenerateButton();
}

window.__rosebuttonDirection = {
  callNative,
  loadPlatforms,
  refreshPlan,
  loadCatalog,
  loadSettings,
  buildRequest,
  onDryRun,
  onGenerate,
  refreshBudget,
  refreshLibrary,
  onSnapshot,
  ensureSnapshot,
  runSpatial,
  onRunDualsense,
  loadSelfImproveEngine,
  loadCoverFixture,
  loadHistory,
  buildSelfImproveFixtures,
  onRunSelfImprove,
  onAdversarialSelfTest,
  state,
  COLOR_CORE,
  COVER_PNG_BASE64,
  COLOR_GOLDEN_SHA256,
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void init(); }, { once: true });
} else {
  void init();
}
