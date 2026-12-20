// rosebutton studio — offline APK WebView page: OpenDesign generation, image inspector,
// guarded self-improvement and settings/services. All dynamic/network/secret work goes through
// window.RosebuttonNative (JSON strings); this module never uses fetch/XHR (connect-src 'none').

import bundledModels from "./models-data.js";
import * as inspector from "./inspector.js";
import { parseColor, formatAll, fromRgba8 } from "../rosebuttonxxt/src/color/index.js";

const COLOR_CORE = Object.freeze({ parseColor, formatAll, fromRgba8 });
const COLOR_GOLDEN_SHA256 = "94693d1569bfc265033d282bc0cb925deb2aeef7a212e18d52992bb3c1565a35";
const COLOR_GOLDEN_RGBA8 = [[255, 0, 0, 255], [0, 128, 255, 128], [-20, 300, 12.5, 0], [0, 0, 0, 0], [255, 255, 255, 1]];
const SAMPLE_IMAGE_URL = "../rosebuttonxxt/sample.png";
const SELF_IMPROVE_ENGINE_URL = new URL("../self-improve/engine.mjs", import.meta.url).href;
const HISTORY_STORAGE_KEY = "rosebutton.studio.selfimprove.history.v1";
const HISTORY_LIMIT = 64;
const POLL_INTERVAL_MS = 1500;
const EXTERNAL_IDS = new Set(["docs", "catalog", "studio", "daemon"]);
const GENERATED_PREFIX = "/opendesign/generated/";

const state = {
  catalog: null,
  catalogMeta: null,
  lastDryRunKey: null,
  submitting: false,
  task: null,
  taskNodes: null,
  assets: [],
  pollTaskId: null,
  pollTimer: null,
  pollInFlight: false,
  engine: null,
  samplePixelFixture: null,
  history: [],
  historyStorage: "none",
  settings: null,
  probing: false,
  runningSelfImprove: false,
  selfTestRunning: false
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

function appendChildren(node, children) {
  if (children === null || children === undefined || children === false) return;
  if (Array.isArray(children)) {
    for (const child of children) appendChildren(node, child);
    return;
  }
  if (children instanceof Node) {
    node.appendChild(children);
    return;
  }
  node.appendChild(document.createTextNode(String(children)));
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props || {})) {
    if (val === undefined || val === null || val === false) continue;
    if (key === "class" || key === "className") node.className = String(val);
    else if (key === "text") node.textContent = String(val);
    else if (key === "id") node.id = String(val);
    else if (key === "dataset") {
      for (const [dk, dv] of Object.entries(val)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (key === "attrs") {
      for (const [ak, av] of Object.entries(val)) {
        if (av !== undefined && av !== null && av !== false) node.setAttribute(ak, String(av));
      }
    } else if (key === "on") {
      for (const [ev, fn] of Object.entries(val)) {
        if (typeof fn === "function") node.addEventListener(ev, fn);
      }
    } else if (key === "style") {
      for (const [sk, sv] of Object.entries(val)) {
        if (sv !== undefined && sv !== null) node.style.setProperty(sk, String(sv));
      }
    } else if (key === "value") {
      node.value = val === undefined || val === null ? "" : String(val);
    } else if (key === "disabled" || key === "checked" || key === "selected" || key === "readOnly" || key === "hidden") {
      node[key] = Boolean(val);
    } else if (key.startsWith("aria-") || key.startsWith("data-")) {
      node.setAttribute(key, String(val));
    } else {
      try { node[key] = val; } catch { node.setAttribute(key, String(val)); }
    }
  }
  appendChildren(node, children);
  return node;
}

function stringifyValue(v) {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v === "" ? "—" : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch {
    return String(v);
  }
}

function safeStringify(v) {
  if (v === undefined) return "null";
  try {
    const s = JSON.stringify(v, null, 2);
    return typeof s === "string" ? s : String(v);
  } catch {
    return String(v);
  }
}

function fmtFixed(v, digits = 3) {
  const n = typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  if (!Number.isFinite(n)) return "—";
  return n.toFixed(digits);
}

function numText(v) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v === "string" && v.trim() !== "") return v;
  return "—";
}

function errorText(res) {
  if (res === null) return "returned null";
  if (res === undefined) return "returned undefined";
  if (typeof res === "string") return res;
  if (typeof res === "object") {
    if (res.error && typeof res.error === "object") {
      const inner = res.error;
      const innerBase = inner.message || inner.code || "request failed";
      const innerCode = inner.code && inner.code !== innerBase ? ` [${inner.code}]` : "";
      return `${String(innerBase)}${innerCode}`;
    }
    const base = res.message || res.error || res.code || "request failed";
    const code = res.code && res.code !== base ? ` [${res.code}]` : "";
    return `${String(base)}${code}`;
  }
  return String(res);
}

function msgNode(kind, text) {
  return el("div", { class: `msg ${kind}`.trim(), text: String(text) });
}

function kv(label, value, valueClass = "") {
  const vNode = el("div", { class: `v${valueClass ? " " + valueClass : ""}` });
  if (value instanceof Node) vNode.appendChild(value);
  else vNode.textContent = value === undefined || value === null || value === "" ? "—" : String(value);
  return el("div", { class: "kv" }, [
    el("div", { class: "k", text: String(label) }),
    vNode
  ]);
}

function jsonDetails(label, value) {
  return el("details", { class: "raw" }, [
    el("summary", { text: label }),
    el("pre", { text: safeStringify(value) })
  ]);
}

function announce(text) {
  const node = $("studio-announce");
  if (node) node.textContent = String(text);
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
  const banner = $("studio-native-banner");
  if (!banner) return;
  const native = getNative();
  if (!native) {
    banner.className = "banner warn";
    banner.textContent = "native bridge unavailable — window.RosebuttonNative is not injected. Bundled catalog and sample image inspection still work offline.";
    return;
  }
  if (native.__accessError) {
    banner.className = "banner error";
    banner.textContent = "native bridge unavailable — accessing window.RosebuttonNative threw.";
    return;
  }
  banner.className = "banner ok";
  banner.textContent = "native bridge connected — OpenDesign, settings, self-improvement history and image actions route through window.RosebuttonNative.";
}

// ---------------------------------------------------------------------------
// Catalog + model normalization (bundled compact metadata or live schema)
// ---------------------------------------------------------------------------

function normalizePairsFromSchema(schema) {
  const pairs = {};
  try {
    const output = schema && schema.properties && schema.properties.output;
    const options = output && Array.isArray(output.oneOf) ? output.oneOf : [];
    for (const item of options) {
      const props = item && item.properties ? item.properties : {};
      const aspect = props.aspect_ratio && props.aspect_ratio.const;
      const resolution = props.resolution && props.resolution.const;
      if (typeof aspect !== "string" || typeof resolution !== "string") continue;
      if (!Array.isArray(pairs[resolution])) pairs[resolution] = [];
      if (!pairs[resolution].includes(aspect)) pairs[resolution].push(aspect);
    }
  } catch {
    return {};
  }
  return pairs;
}

function normalizeOptionSpec(prop) {
  if (!prop || typeof prop !== "object") return null;
  if (Array.isArray(prop.enum)) {
    const values = prop.enum.filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
    if (!values.length) return null;
    const spec = { enum: values };
    if (prop.default !== undefined) spec.default = prop.default;
    return spec;
  }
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
  if (type === "boolean") {
    const spec = { type: "boolean", default: prop.default === true };
    return spec;
  }
  if (type === "string") {
    const spec = { type: "string" };
    if (typeof prop.default === "string") spec.default = prop.default;
    return spec;
  }
  return null;
}

const OUTPUT_FORMAT_VALUES = Object.freeze(["png", "jpeg", "webp"]);

function normalizeOptionForKey(key, prop) {
  const spec = normalizeOptionSpec(prop);
  if (!spec) return null;
  if (key === "output_format" && Array.isArray(spec.enum)) {
    const values = spec.enum.filter((value) => OUTPUT_FORMAT_VALUES.includes(value));
    if (!values.length) return null;
    spec.enum = values;
    if (spec.default !== undefined && !values.includes(spec.default)) delete spec.default;
  }
  return spec;
}

function normalizeOptionsFromSchema(schema) {
  const options = {};
  try {
    const props = schema && schema.properties ? schema.properties : {};
    const skip = new Set(["model", "prompt", "output", "size", "images", "mask_asset_id", "markup_asset_id", "image", "task"]);
    for (const [key, prop] of Object.entries(props)) {
      if (skip.has(key)) continue;
      const spec = normalizeOptionForKey(key, prop);
      if (spec) options[key] = spec;
    }
  } catch {
    return {};
  }
  return options;
}

function generationsSchema(raw) {
  try {
    const endpoints = Array.isArray(raw.endpoints) ? raw.endpoints : [];
    const endpoint = endpoints.find((e) => e && typeof e.path === "string" && e.path.endsWith("/images/generations"))
      || endpoints.find((e) => e && typeof e.path === "string" && e.path.includes("generations"));
    return endpoint && endpoint.input_schema && typeof endpoint.input_schema === "object" ? endpoint.input_schema : null;
  } catch {
    return null;
  }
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
  if (raw.kind && raw.kind !== "image") return null;
  const id = String(raw.id ?? raw.model ?? "").trim();
  if (!id) return null;
  const bundled = (bundledModels.models || []).find((m) => m && m.id === id) || null;
  const schema = generationsSchema(raw);
  let pairs = normalizePairsMap(raw.pairs);
  if (!Object.keys(pairs).length && schema) pairs = normalizePairsFromSchema(schema);
  if (!Object.keys(pairs).length && bundled && bundled.pairs) pairs = normalizePairsMap(bundled.pairs);
  let options = {};
  if (raw.options && typeof raw.options === "object" && Object.keys(raw.options).length) {
    for (const [key, spec] of Object.entries(raw.options)) {
      const clean = normalizeOptionForKey(key, spec);
      if (clean) options[key] = clean;
    }
  } else if (schema) {
    options = normalizeOptionsFromSchema(schema);
  }
  if (!Object.keys(options).length && bundled && bundled.options) {
    for (const [key, spec] of Object.entries(bundled.options)) {
      const clean = normalizeOptionForKey(key, spec);
      if (clean) options[key] = clean;
    }
  }
  const defaultPairRaw = typeof raw.defaultPair === "string"
    ? raw.defaultPair
    : (bundled && typeof bundled.defaultPair === "string" ? bundled.defaultPair : "");
  let defaultPair = defaultPairRaw;
  if (defaultPair && !pairIsValid(pairs, defaultPair)) defaultPair = "";
  if (!defaultPair) defaultPair = firstPairOf(pairs);
  const priceTiers = Array.isArray(raw.priceTiers)
    ? raw.priceTiers.filter((t) => t && typeof t === "object").map((t) => ({ label: stringifyValue(t.label), usd: typeof t.usd === "number" ? t.usd : null }))
    : (Array.isArray(bundled?.priceTiers) ? bundled.priceTiers : []);
  const price = typeof raw.price === "string"
    ? raw.price
    : (raw.pricing && typeof raw.pricing.display === "string"
      ? raw.pricing.display
      : (typeof bundled?.price === "string" ? bundled.price : ""));
  const bundledEntitled = Boolean(bundled) && bundled.entitled !== false;
  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    entitled: raw.entitled !== false && raw.public_only !== true && raw.publicOnly !== true && bundledEntitled,
    price,
    priceTiers,
    maxInputImages: Number.isFinite(raw.maxInputImages) ? raw.maxInputImages : (bundled?.maxInputImages ?? null),
    maxFileBytes: Number.isFinite(raw.maxFileBytes) ? raw.maxFileBytes : (bundled?.maxFileBytes ?? null),
    sizes: Array.isArray(raw.sizes) ? raw.sizes.filter((s) => typeof s === "string") : Object.keys(pairs),
    pairs,
    defaultPair,
    options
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

function normalizeCatalog(catalog) {
  const models = [];
  const seen = new Set();
  const sourceModels = Array.isArray(catalog.imageModels)
    ? catalog.imageModels
    : (Array.isArray(catalog.models) ? catalog.models : []);
  for (const raw of sourceModels) {
    const model = normalizeModel(raw);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  const sourceInfo = bundledModels.source && typeof bundledModels.source === "object" ? bundledModels.source : {};
  const defaultModel = typeof catalog.defaultModel === "string" && models.some((m) => m.id === catalog.defaultModel)
    ? catalog.defaultModel
    : (models.find((m) => m.entitled)?.id || models[0]?.id || "");
  return {
    source: typeof catalog.source === "string" ? catalog.source : "bundled",
    sourceCatalog: typeof catalog.catalog === "string" ? catalog.catalog : (sourceInfo.catalog || "bundled models.json"),
    catalogVersion: stringifyValue(catalog.catalog_version ?? catalog.catalogVersion ?? sourceInfo.catalogVersion),
    generatedAt: stringifyValue(catalog.generated_at ?? catalog.generatedAt ?? sourceInfo.generatedAt),
    defaultModel,
    offline: Boolean(catalog.offline),
    warning: typeof catalog.warning === "string" ? catalog.warning : "",
    models
  };
}

function localBundledCatalog() {
  return normalizeCatalog({
    source: "bundled-local",
    catalog: bundledModels.source?.catalog,
    catalog_version: bundledModels.source?.catalogVersion,
    generated_at: bundledModels.source?.generatedAt,
    defaultModel: bundledModels.defaultModel,
    models: bundledModels.models
  });
}

function selectedModel() {
  const select = $("gen-model");
  if (!select || !state.catalog) return null;
  return state.catalog.models.find((m) => m.id === select.value) || null;
}

function renderCatalogMeta() {
  const catalog = state.catalog;
  if (!catalog) return;
  const sourceBadge = $("catalog-source");
  if (sourceBadge) {
    sourceBadge.textContent = `catalog: ${catalog.source}`;
    sourceBadge.className = `badge ${catalog.offline ? "bad" : "source"}`;
  }
  const versionBadge = $("catalog-version");
  if (versionBadge) versionBadge.textContent = `version: ${catalog.catalogVersion === "—" ? "—" : String(catalog.catalogVersion).slice(0, 12)}`;
  const generatedBadge = $("catalog-generated");
  if (generatedBadge) generatedBadge.textContent = `generated: ${catalog.generatedAt}`;
  const warning = $("catalog-warning");
  if (warning) {
    const parts = ["Public catalog snapshot; it does not prove workspace entitlement."];
    if (catalog.source === "bundled-local") parts.push("Native catalog unavailable; using bundled models.json.");
    if (catalog.offline) parts.push("Live refresh failed; showing bundled catalog.");
    if (catalog.warning) parts.push(catalog.warning);
    warning.textContent = parts.join(" ");
  }
}

function populateModelSelect(preferredId) {
  const select = $("gen-model");
  if (!select || !state.catalog) return;
  const previous = preferredId || select.value;
  clear(select);
  const models = state.catalog.models;
  if (!models.length) {
    select.append(el("option", { value: "", text: "no models available" }));
    select.disabled = true;
    renderModelDetails();
    return;
  }
  select.disabled = false;
  for (const model of models) {
    const label = `${model.name} — ${model.id}${model.entitled ? "" : " (public only, not entitled)"}`;
    select.append(el("option", {
      value: model.id,
      text: label,
      disabled: !model.entitled
    }));
  }
  const settingsModel = typeof state.settings?.openDesign?.model === "string"
    ? state.settings.openDesign.model.trim()
    : "";
  const wanted = models.find((m) => m.id === previous && m.entitled)
    || (settingsModel ? models.find((m) => m.id === settingsModel && m.entitled) : null)
    || models.find((m) => m.id === state.catalog.defaultModel && m.entitled)
    || models.find((m) => m.entitled);
  select.value = wanted ? wanted.id : "";
  rebuildModelForm();
}

function applySettingsModelSelection() {
  if (!state.catalog) return;
  const settingsModel = typeof state.settings?.openDesign?.model === "string"
    ? state.settings.openDesign.model.trim()
    : "";
  if (!settingsModel) return;
  const models = Array.isArray(state.catalog.models) ? state.catalog.models : [];
  if (!models.some((m) => m.id === settingsModel)) return;
  populateModelSelect(settingsModel);
}

function renderModelDetails() {
  const meta = $("gen-model-meta");
  const model = selectedModel();
  if (meta) {
    if (!model) {
      meta.textContent = "Select a model from the catalog.";
    } else if (!model.entitled) {
      meta.textContent = `${model.name} (${model.id}) is listed in the public catalog but not entitled for submission.`;
    } else {
      const tiers = model.priceTiers.length
        ? ` · tiers: ${model.priceTiers.map((t) => `${t.label}=${t.usd === null ? "?" : `$${t.usd}`}`).join(", ")}`
        : "";
      const sizes = model.sizes.length ? ` · sizes: ${model.sizes.join(", ")}` : "";
      const refs = model.maxInputImages ? ` · max input images: ${model.maxInputImages}` : "";
      meta.textContent = `price: ${model.price || "—"}${tiers}${sizes}${refs} · default pair: ${model.defaultPair || "—"}`;
    }
  }
}

function resolutionOptions(model) {
  return Object.keys(model.pairs || {});
}

function populatePairSelects(model) {
  const resSelect = $("gen-resolution");
  const aspectSelect = $("gen-aspect");
  if (!resSelect || !aspectSelect) return;
  clear(resSelect);
  clear(aspectSelect);
  if (!model) {
    resSelect.append(el("option", { value: "", text: "—" }));
    aspectSelect.append(el("option", { value: "", text: "—" }));
    return;
  }
  const resolutions = resolutionOptions(model);
  for (const res of resolutions) {
    resSelect.append(el("option", { value: res, text: res }));
  }
  const defaultPair = model.defaultPair || "";
  const at = defaultPair.lastIndexOf("@");
  const defaultResolution = at > 0 ? defaultPair.slice(at + 1) : "";
  const defaultAspect = at > 0 ? defaultPair.slice(0, at) : "";
  if (resolutions.includes(defaultResolution)) resSelect.value = defaultResolution;
  else if (resolutions.length) resSelect.value = resolutions[0];
  populateAspectSelect(model, defaultAspect);
}

function populateAspectSelect(model, preferredAspect) {
  const aspectSelect = $("gen-aspect");
  const resSelect = $("gen-resolution");
  if (!aspectSelect || !resSelect) return;
  clear(aspectSelect);
  const aspects = model && model.pairs && Array.isArray(model.pairs[resSelect.value]) ? model.pairs[resSelect.value] : [];
  for (const aspect of aspects) {
    aspectSelect.append(el("option", { value: aspect, text: aspect }));
  }
  if (preferredAspect && aspects.includes(preferredAspect)) aspectSelect.value = preferredAspect;
  else if (aspects.length) aspectSelect.value = aspects[0];
}

function optionDefaultValue(spec) {
  if (spec && Object.prototype.hasOwnProperty.call(spec, "default")) return spec.default;
  if (spec && Array.isArray(spec.enum) && spec.enum.length) return spec.enum[0];
  if (spec && spec.type === "boolean") return false;
  if (spec && (spec.type === "integer" || spec.type === "number")) return spec.min !== undefined ? spec.min : 0;
  return "";
}

function buildOptionControls() {
  const host = $("gen-options");
  if (!host) return;
  clear(host);
  const model = selectedModel();
  if (!model || !Object.keys(model.options).length) return;
  for (const [key, spec] of Object.entries(model.options)) {
    const inputId = `gen-opt-${key}`;
    const def = optionDefaultValue(spec);
    if (Array.isArray(spec.enum)) {
      const select = el("select", { id: inputId, "data-option-key": key, "data-testid": `gen-option-${key}` });
      for (const value of spec.enum) {
        select.append(el("option", { value: String(value), text: String(value) }));
      }
      select.value = String(def);
      host.append(el("div", { class: "field" }, [
        el("label", { for: inputId, text: key }),
        select
      ]));
    } else if (spec.type === "boolean") {
      const checkbox = el("input", {
        id: inputId,
        type: "checkbox",
        checked: def === true,
        "data-option-key": key,
        "data-testid": `gen-option-${key}`
      });
      host.append(el("label", { class: "check-label", for: inputId }, [checkbox, el("span", { text: key })]));
    } else if (spec.type === "integer" || spec.type === "number") {
      const input = el("input", {
        id: inputId,
        type: "number",
        step: spec.type === "integer" ? "1" : "any",
        value: String(def),
        min: spec.min !== undefined ? String(spec.min) : undefined,
        max: spec.max !== undefined ? String(spec.max) : undefined,
        "data-option-key": key,
        "data-testid": `gen-option-${key}`
      });
      host.append(el("div", { class: "field" }, [
        el("label", { for: inputId, text: `${key}${spec.min !== undefined || spec.max !== undefined ? ` (${spec.min ?? "…"}..${spec.max ?? "…"})` : ""}` }),
        input
      ]));
    } else {
      const input = el("input", {
        id: inputId,
        type: "text",
        value: def === undefined || def === null ? "" : String(def),
        spellcheck: "false",
        autocomplete: "off",
        "data-option-key": key,
        "data-testid": `gen-option-${key}`
      });
      host.append(el("div", { class: "field" }, [
        el("label", { for: inputId, text: key }),
        input
      ]));
    }
  }
}

function rebuildModelForm() {
  const model = selectedModel();
  populatePairSelects(model);
  buildOptionControls();
  renderModelDetails();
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

function updateGenerateButton() {
  const button = $("gen-generate");
  if (!button) return;
  const confirmBox = $("gen-confirm");
  const prompt = $("gen-prompt");
  const model = selectedModel();
  const promptOk = Boolean(prompt && prompt.value.trim().length > 0);
  const confirmOk = Boolean(confirmBox && confirmBox.checked);
  const ready = !state.submitting && promptOk && confirmOk && Boolean(model && model.entitled);
  button.disabled = !ready;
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

function buildRequest(includeConfirm) {
  const model = selectedModel();
  if (!model) return { ok: false, error: "select a model first" };
  if (!model.entitled) return { ok: false, error: `${model.id} is public-only and not entitled for submission` };
  const promptInput = $("gen-prompt");
  const prompt = promptInput ? promptInput.value : "";
  if (!prompt.trim()) return { ok: false, error: "enter a prompt first" };
  const resSelect = $("gen-resolution");
  const aspectSelect = $("gen-aspect");
  const resolution = resSelect ? resSelect.value : "";
  const aspect = aspectSelect ? aspectSelect.value : "";
  const allowedAspects = model.pairs && Array.isArray(model.pairs[resolution]) ? model.pairs[resolution] : [];
  if (!resolution || !allowedAspects.includes(aspect)) {
    return { ok: false, error: `illegal aspect_ratio/resolution pair: ${aspect || "?"}@${resolution || "?"}` };
  }
  const request = {
    model: model.id,
    prompt,
    output: { aspect_ratio: aspect, resolution }
  };
  for (const [key, spec] of Object.entries(model.options)) {
    const read = readOptionValue(key, spec);
    if (!read.ok) return read;
    if (!read.omit) request[key] = read.value;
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

async function loadCatalog(refresh) {
  const refreshBtn = $("catalog-refresh");
  if (refreshBtn) refreshBtn.disabled = true;
  try {
    const res = await callNative("openDesignCatalog", Boolean(refresh));
    let catalog;
    if (res && res.ok !== false && Array.isArray(res.models)) {
      catalog = normalizeCatalog(res);
    } else {
      catalog = localBundledCatalog();
      catalog.offline = true;
      if (refresh) catalog.warning = `catalog refresh failed: ${errorText(res)}`;
      else if (res && res.ok === false && res.code !== "E_NATIVE_METHOD" && res.code !== "E_NATIVE_UNAVAILABLE") {
        catalog.warning = `native catalog error: ${errorText(res)}`;
      }
    }
    state.catalog = catalog;
    renderCatalogMeta();
    populateModelSelect();
  } finally {
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// OpenDesign dry run / submit / poll / results
// ---------------------------------------------------------------------------

function showGenMessage(kind, text) {
  const out = $("gen-output");
  if (!out) return;
  clear(out);
  out.append(msgNode(kind, text));
}

function renderDryRun(res, sentRequest) {
  const out = $("gen-dryrun-output");
  if (!out) return;
  clear(out);
  if (!res || res.ok === false) {
    out.append(msgNode("error", `Dry run failed: ${errorText(res)}`));
    out.append(jsonDetails("Raw dry-run error", res));
    state.lastDryRunKey = null;
    return;
  }
  state.lastDryRunKey = requestKey(sentRequest);
  const grid = el("div", { class: "kv-grid" }, [
    kv("dryRun", String(res.dryRun !== false)),
    kv("route", stringifyValue(res.route), "break"),
    kv("estimated_usd", res.estimated_usd === undefined || res.estimated_usd === null ? "—" : String(res.estimated_usd)),
    kv("price", stringifyValue(res.price))
  ]);
  out.append(msgNode("ok", "Dry run passed — no submission, no spend."));
  out.append(grid);
  out.append(jsonDetails("Dry-run request body", res.body !== undefined ? res.body : sentRequest));
}

async function onDryRun() {
  const built = buildRequest(false);
  if (!built.ok) {
    showGenMessage("error", built.error);
    return;
  }
  showGenMessage("info", "running free dry-run validation…");
  const res = await callNative("openDesignDryRun", JSON.stringify(built.request));
  clear($("gen-output"));
  renderDryRun(res, built.request);
}

function ensureTaskNodes() {
  if (state.taskNodes) return state.taskNodes;
  const host = $("gen-task");
  if (!host) return null;
  clear(host);
  const taskId = el("div", { class: "v", text: "—", "data-testid": "gen-task-id" });
  const status = el("div", { class: "v", text: "—", "data-testid": "gen-task-status" });
  const submitted = el("div", { class: "v", text: "—", "data-testid": "gen-task-submitted" });
  const pollBtn = el("button", { type: "button", id: "gen-poll", "data-testid": "gen-poll", text: "Poll status now" });
  const stopBtn = el("button", { type: "button", id: "gen-stop-poll", "data-testid": "gen-stop-poll", text: "Stop polling" });
  pollBtn.addEventListener("click", () => { void pollTaskOnce(); });
  stopBtn.addEventListener("click", () => { stopPolling(); renderTask(); });
  host.append(
    el("div", { class: "kv-grid" }, [
      el("div", { class: "kv" }, [el("div", { class: "k", text: "task_id" }), taskId]),
      el("div", { class: "kv" }, [el("div", { class: "k", text: "status" }), status]),
      el("div", { class: "kv" }, [el("div", { class: "k", text: "submitted_at" }), submitted])
    ]),
    el("div", { class: "row-wrap" }, [pollBtn, stopBtn])
  );
  state.taskNodes = { host, taskId, status, submitted, pollBtn, stopBtn };
  return state.taskNodes;
}

function renderTask() {
  const nodes = ensureTaskNodes();
  if (!nodes) return;
  const task = state.task;
  if (!task) {
    nodes.host.hidden = true;
    return;
  }
  nodes.host.hidden = false;
  nodes.taskId.textContent = stringifyValue(task.task_id);
  nodes.status.textContent = stringifyValue(task.status);
  nodes.submitted.textContent = stringifyValue(task.submitted_at);
  const active = ["queued", "running", "submitted"].includes(String(task.status || "").toLowerCase());
  nodes.pollBtn.disabled = !task.task_id;
  nodes.stopBtn.disabled = !state.pollTaskId;
  nodes.status.className = "v";
  nodes.host.dataset.status = String(task.status || "");
  if (active && state.pollTaskId) nodes.status.textContent = `${task.status} (polling)`;
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  state.pollTaskId = null;
}

function shouldPollStatus(res) {
  if (!res || res.ok === false) return false;
  const status = String(res.status || "").toLowerCase();
  return status === "queued" || status === "running" || status === "submitted" || status === "pending";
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
  state.assets = [];
  clear($("gen-results"));
  state.task = {
    task_id: res.task_id,
    status: res.status || "queued",
    submitted_at: res.submitted_at,
    error: null
  };
  state.pollTaskId = res.task_id || null;
  renderTask();
  if (state.pollTaskId) schedulePoll(300);
}

function extractTaskResponse(res, taskId) {
  const base = { task_id: res && res.task_id ? res.task_id : taskId, status: res && res.status ? res.status : "unknown" };
  if (!res || typeof res !== "object") return { ...base, ok: false, error: errorText(res) };
  if (res.ok === false) return { ...base, ok: false, code: res.code, error: errorText(res) };
  return {
    ok: true,
    task_id: base.task_id,
    status: base.status,
    assets: Array.isArray(res.assets) ? res.assets : [],
    error: res.error && typeof res.error === "object" ? res.error : (res.error ? { message: String(res.error) } : null)
  };
}

function applyTaskStatus(res, taskId) {
  const next = extractTaskResponse(res, taskId);
  state.task = {
    task_id: next.task_id,
    status: next.status,
    submitted_at: state.task ? state.task.submitted_at : undefined,
    error: next.error || (next.ok === false ? { message: next.error, code: next.code } : null)
  };
  if (next.ok === false) {
    showGenMessage("error", `Task status failed: ${errorText(res)}`);
  } else if (next.status === "failed") {
    showGenMessage("error", `Task failed: ${next.error ? errorText(next.error) : "no error detail"}`);
  } else if (next.status === "succeeded") {
    showGenMessage("ok", `Task ${next.task_id} succeeded with ${next.assets.length} asset(s).`);
    renderAssets(next.assets);
  } else {
    showGenMessage("info", `Task ${next.task_id} status: ${next.status}`);
  }
  renderTask();
}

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

function formatBytes(n) {
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

function renderAssets(assets) {
  const host = $("gen-results");
  if (!host) return;
  clear(host);
  state.assets = [];
  if (!Array.isArray(assets) || !assets.length) {
    host.append(msgNode("empty", "no generated assets reported"));
    return;
  }
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") continue;
    state.assets.push(asset);
    const id = String(asset.id ?? "");
    const parsedUrl = sameOriginGeneratedUrl(asset.url);
    const item = el("div", { class: "result-item", dataset: { assetId: id }, "data-testid": `gen-result-${id}` });
    if (parsedUrl) {
      const img = el("img", {
        class: "result-preview",
        src: parsedUrl.href,
        alt: `Generated image ${id}`,
        loading: "lazy",
        "data-testid": "gen-result-preview"
      });
      img.addEventListener("error", () => {
        item.prepend(msgNode("error", "preview failed to load (same-origin generated asset route unavailable)"));
      });
      item.append(img);
    } else {
      item.append(msgNode("error", "generated asset URL is not a same-origin /opendesign/generated/ URL; preview blocked"));
    }
    const grid = el("div", { class: "kv-grid" }, [
      kv("id", id || "—"),
      kv("name", stringifyValue(asset.name)),
      kv("mime", stringifyValue(asset.mime)),
      kv("bytes", formatBytes(asset.bytes)),
      kv("width × height", `${numText(asset.width)} × ${numText(asset.height)}`),
      kv("sha256", stringifyValue(asset.sha256), "break"),
      kv("sidecar", asset.sidecar && typeof asset.sidecar === "object" ? "present" : "—")
    ]);
    item.append(grid);
    if (asset.sidecar && typeof asset.sidecar === "object") item.append(jsonDetails("Sidecar provenance", asset.sidecar));
    const actions = el("div", { class: "result-actions" });
    const saveBtn = el("button", { type: "button", text: "Save", "data-testid": "gen-save" });
    const shareBtn = el("button", { type: "button", text: "Share", "data-testid": "gen-share" });
    const parseBtn = el("button", { type: "button", class: "primary", text: "Parse in xxt", "data-testid": "gen-parse-xxt", disabled: !parsedUrl });
    const actionStatus = el("div", { class: "output-stack" });
    saveBtn.disabled = !id;
    shareBtn.disabled = !id;
    saveBtn.addEventListener("click", () => { void exportAsset(id, "save", actionStatus); });
    shareBtn.addEventListener("click", () => { void exportAsset(id, "share", actionStatus); });
    parseBtn.addEventListener("click", () => { openInXxt(parsedUrl, actionStatus); });
    actions.append(saveBtn, shareBtn, parseBtn);
    item.append(actions, actionStatus);
    host.append(item);
  }
  if (!state.assets.length) host.append(msgNode("empty", "no generated assets reported"));
}

async function exportAsset(id, action, statusHost) {
  if (!statusHost) return;
  clear(statusHost);
  if (!id) {
    statusHost.append(msgNode("error", "missing asset id"));
    return;
  }
  statusHost.append(msgNode("info", `openDesignExportImage(${id}, ${action})…`));
  const res = await callNative("openDesignExportImage", id, action);
  clear(statusHost);
  if (!res || res.ok === false) {
    statusHost.append(msgNode("error", `export failed: ${errorText(res)}`));
    return;
  }
  if (res.shared === true) statusHost.append(msgNode("ok", "share intent opened"));
  else statusHost.append(msgNode("ok", `saved: ${stringifyValue(res.uri)} · sidecar: ${stringifyValue(res.sidecar_uri)}`));
  statusHost.append(jsonDetails("Export response", res));
}

function openInXxt(parsedUrl, statusHost) {
  if (!statusHost) return;
  clear(statusHost);
  if (!parsedUrl || !parsedUrl.pathname.startsWith(GENERATED_PREFIX)) {
    statusHost.append(msgNode("error", "cannot hand off: asset URL is not a same-origin generated image"));
    return;
  }
  const target = new URL("../rosebuttonxxt/index.html", window.location.href);
  target.searchParams.set("handoff", parsedUrl.pathname);
  statusHost.append(msgNode("info", "opening rosebuttonxxt with the generated image…"));
  window.location.assign(target.href);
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
  showGenMessage("info", "submitting paid image generation (single attempt; no auto-retry)…");
  let res;
  try {
    res = await callNative("openDesignSubmit", JSON.stringify(built.request));
  } finally {
    state.submitting = false;
    updateGenerateButton();
  }
  if (!res || res.ok === false) {
    showGenMessage("error", `Generate failed: ${errorText(res)}`);
    if (res && typeof res === "object") $("gen-output")?.append(jsonDetails("Raw submit error", res));
    return;
  }
  showGenMessage("ok", `submitted task ${stringifyValue(res.task_id)} (${stringifyValue(res.status)})`);
  startTaskFromSubmit(res);
}

// ---------------------------------------------------------------------------
// Image Inspector
// ---------------------------------------------------------------------------

const inspectState = {
  image: null,
  previewObjectUrl: null,
  token: 0,
  generated: []
};

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Cannot decode image: the browser could not load it."));
    img.src = src;
  });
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

function buildSamplePixelFixture(decoded) {
  if (!decoded || decoded.width !== 200 || decoded.height !== 200) return null;
  const bytes = decoded.rgba instanceof Uint8Array
    ? new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength)
    : Uint8Array.from(decoded.rgba);
  return {
    width: decoded.width,
    height: decoded.height,
    encodedRgba: bytesToBase64(bytes),
    points: [
      { x: 50, y: 50, rgba: [230, 40, 90, 255] },
      { x: 150, y: 50, rgba: [20, 110, 240, 255] },
      { x: 50, y: 150, rgba: [250, 210, 30, 255] },
      { x: 100, y: 100, rgba: [40, 40, 40, 255] },
      { x: 150, y: 150, rgba: [40, 40, 40, 255] }
    ]
  };
}

function setInspectorStatus(kind, text) {
  const host = $("insp-status");
  if (!host) return;
  clear(host);
  if (text) host.append(msgNode(kind, text));
}

function revokePreviewObjectUrl() {
  if (inspectState.previewObjectUrl && typeof URL.revokeObjectURL === "function") {
    try { URL.revokeObjectURL(inspectState.previewObjectUrl); } catch { /* ignore */ }
  }
  inspectState.previewObjectUrl = null;
}

function applyInspectorImage(decoded, meta) {
  const width = decoded.width;
  const height = decoded.height;
  const rgba = decoded.rgba;
  const formatLabel = meta.format || decoded.format || "IMAGE";
  const preview = $("insp-preview");
  if (preview) {
    preview.src = meta.previewSrc;
    preview.alt = `Preview of ${meta.name}`;
    if (meta.width) preview.width = width;
    if (meta.height) preview.height = height;
  }
  inspectState.image = {
    width,
    height,
    rgba,
    format: formatLabel,
    decoder: decoded.decoder || "canvas",
    name: meta.name,
    previewSrc: meta.previewSrc
  };
  const source = $("insp-source");
  if (source) source.textContent = `Source: ${meta.name} · ${width}×${height} px · ${formatLabel} · decoded once (${decoded.decoder || "canvas"}), cached RGBA`;
  const xInput = $("insp-x");
  const yInput = $("insp-y");
  const clampCoord = (raw, max) => {
    const value = Number(raw);
    if (!Number.isFinite(value)) return Math.min(100, max - 1 >= 0 ? max - 1 : 0);
    const whole = Math.trunc(value);
    return Math.max(0, Math.min(max - 1, whole));
  };
  if (xInput) xInput.value = String(clampCoord(xInput.value, width));
  if (yInput) yInput.value = String(clampCoord(yInput.value, height));
  const analysis = inspector.analyzeRgba(rgba, width, height, { topK: 8 });
  renderPalette(analysis.palette);
  renderRegions(analysis.regions);
  const section = $("section-inspector");
  if (section) {
    section.dataset.ready = "true";
    section.dataset.width = String(width);
    section.dataset.height = String(height);
    section.dataset.format = String(formatLabel);
    section.dataset.paletteCount = String(analysis.palette.length);
    section.dataset.regionCount = String(analysis.regions.length);
  }
  updateInspectorPixel();
  announce(`Inspector loaded ${meta.name}: ${width}×${height} ${formatLabel}`);
}

function showInspectorError(message) {
  setInspectorStatus("error", message);
  const section = $("section-inspector");
  if (section) section.dataset.state = "error";
}

async function loadSampleImage() {
  const token = ++inspectState.token;
  revokePreviewObjectUrl();
  setInspectorStatus("info", "loading sample.png…");
  try {
    const img = await loadHtmlImage(SAMPLE_IMAGE_URL);
    if (token !== inspectState.token) return;
    const decoded = await inspector.decodeCanvasImage(img);
    if (token !== inspectState.token) return;
    state.samplePixelFixture = buildSamplePixelFixture(decoded);
    const section = $("section-inspector");
    if (section) section.dataset.state = "ok";
    setInspectorStatus("", "");
    applyInspectorImage(decoded, { name: "sample.png", previewSrc: SAMPLE_IMAGE_URL, format: "PNG", width: true, height: true });
  } catch (error) {
    if (token !== inspectState.token) return;
    showInspectorError(error && error.message ? error.message : String(error));
  }
}

async function loadImageUrl(url, name, token) {
  const img = await loadHtmlImage(url);
  if (token !== inspectState.token) return null;
  const decoded = await inspector.decodeCanvasImage(img);
  if (token !== inspectState.token) return null;
  return { decoded, meta: { name, previewSrc: url } };
}

async function onInspectorFileChange() {
  const input = $("insp-file");
  const file = input && input.files && input.files[0];
  if (!file) return;
  const token = ++inspectState.token;
  const previous = inspectState.image;
  const previousPreviewSrc = previous ? previous.previewSrc : SAMPLE_IMAGE_URL;
  setInspectorStatus("info", `decoding ${file.name || "image"}…`);
  try {
    if (file.size > inspector.IMAGE_LIMITS.maxBytes) {
      throw new Error(`Image is too large: ${file.size} bytes exceeds the ${inspector.IMAGE_LIMITS.maxBytes} byte limit.`);
    }
    const buffer = await file.arrayBuffer();
    if (token !== inspectState.token) return;
    const decoded = await inspector.decodeImageBytes(buffer);
    if (token !== inspectState.token) return;
    revokePreviewObjectUrl();
    const blobUrl = URL.createObjectURL(file);
    inspectState.previewObjectUrl = blobUrl;
    const section = $("section-inspector");
    if (section) section.dataset.state = "ok";
    setInspectorStatus("", "");
    applyInspectorImage(decoded, {
      name: file.name || "image",
      previewSrc: blobUrl,
      format: (decoded.format || "").toUpperCase(),
      width: false,
      height: false
    });
  } catch (error) {
    if (token !== inspectState.token) return;
    const preview = $("insp-preview");
    if (preview) preview.src = previousPreviewSrc;
    showInspectorError(error && error.message ? error.message : String(error));
  } finally {
    if (input) input.value = "";
  }
}

function renderPalette(palette) {
  const host = $("insp-palette");
  if (!host) return;
  clear(host);
  if (!Array.isArray(palette) || !palette.length) {
    host.append(msgNode("empty", "no palette colors"));
    return;
  }
  const total = palette.reduce((sum, entry) => sum + (Number.isFinite(entry.count) ? entry.count : 0), 0);
  for (const entry of palette) {
    const rows = inspector.formatRgbaRows(entry.rgba[0], entry.rgba[1], entry.rgba[2], entry.rgba[3]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const hex = (entry.rgba[3] === 255 ? byId.get("hex6")?.text : byId.get("hex8")?.text) || byId.get("hex6")?.text || "";
    const nearest = byId.get("nearest-name")?.text || "";
    const sharePct = total > 0 ? `${((entry.count / total) * 100).toFixed(2)}%` : "—";
    const swatch = el("span", {
      class: "swatch",
      style: { "background-color": `rgba(${entry.rgba[0]}, ${entry.rgba[1]}, ${entry.rgba[2]}, ${(entry.rgba[3] / 255).toFixed(4)})` }
    });
    host.append(el("div", {
      class: "palette-item",
      "data-palette-item": "true",
      attrs: {
        "data-rgba": entry.rgba.join(","),
        "data-hex": hex,
        "data-nearest": nearest,
        "data-count": String(entry.count)
      }
    }, [
      swatch,
      el("div", { class: "palette-text" }, [
        el("div", { class: "palette-hex", text: hex }),
        el("div", { class: "palette-sub", text: `${nearest || "—"} · ${sharePct} · ${entry.count} px` })
      ])
    ]));
  }
}

function renderRegions(regions) {
  const host = $("insp-regions");
  if (!host) return;
  clear(host);
  if (!Array.isArray(regions) || !regions.length) {
    host.append(msgNode("empty", "no region stats"));
    return;
  }
  for (const region of regions) {
    const rows = inspector.formatRgbaRows(region.rgba[0], region.rgba[1], region.rgba[2], region.rgba[3]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const hex = (region.rgba[3] === 255 ? byId.get("hex6")?.text : byId.get("hex8")?.text) || byId.get("hex6")?.text || "";
    const nearest = byId.get("nearest-name")?.text || "";
    const swatch = el("span", {
      class: "swatch",
      style: { "background-color": `rgba(${region.rgba[0]}, ${region.rgba[1]}, ${region.rgba[2]}, ${(region.rgba[3] / 255).toFixed(4)})` }
    });
    const button = el("button", {
      type: "button",
      class: "region-cell",
      "data-region-cell": `${region.row},${region.col}`,
      attrs: {
        "data-region-rgba": region.rgba.join(","),
        "data-region-hex": hex
      }
    }, [
      swatch,
      el("span", { class: "region-text", text: `r${region.row + 1}c${region.col + 1} · ${hex} · ${nearest || "—"} · ${region.count} px` })
    ]);
    button.addEventListener("click", () => {
      const x = region.x0 + Math.floor(region.width / 2);
      const y = region.y0 + Math.floor(region.height / 2);
      const xInput = $("insp-x");
      const yInput = $("insp-y");
      if (xInput) xInput.value = String(Math.min(region.x1 - 1, x));
      if (yInput) yInput.value = String(Math.min(region.y1 - 1, y));
      updateInspectorPixel();
    });
    host.append(button);
  }
}

function updateInspectorPixel() {
  const image = inspectState.image;
  if (!image) return;
  const xInput = $("insp-x");
  const yInput = $("insp-y");
  const rawX = String(xInput ? xInput.value : "").trim();
  const rawY = String(yInput ? yInput.value : "").trim();
  const x = Number(rawX);
  const y = Number(rawY);
  if (rawX === "" || rawY === "" || !Number.isFinite(x) || !Number.isFinite(y)) {
    showInspectorError("Cannot determine: enter numeric X and Y pixel coordinates.");
    return;
  }
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    showInspectorError("Cannot determine: pixel coordinates must be whole device pixels.");
    return;
  }
  const sample = inspector.sampleRgba(image.rgba, image.width, image.height, x, y);
  if (!sample.ok) {
    showInspectorError(sample.message || `Cannot determine: pixel (${x}, ${y}) is outside the ${image.width}×${image.height} image.`);
    return;
  }
  const rows = inspector.formatRgbaRows(sample.rgba[0], sample.rgba[1], sample.rgba[2], sample.rgba[3]);
  renderPixelResult(sample.rgba, rows, x, y, image);
  setInspectorStatus("", "");
  const section = $("section-inspector");
  if (section) section.dataset.state = "ok";
  const marker = $("insp-marker");
  if (marker) {
    marker.hidden = false;
    marker.style.left = `${((x + 0.5) / image.width) * 100}%`;
    marker.style.top = `${((y + 0.5) / image.height) * 100}%`;
  }
  const readout = $("insp-readout");
  if (readout) readout.textContent = `Sampled device pixel (${x}, ${y}) of ${image.width}×${image.height} · rgba(${sample.rgba.join(", ")})`;
}

function renderPixelResult(rgba, rows, x, y, image) {
  const host = $("insp-pixel");
  if (!host) return;
  clear(host);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const hex = (rgba[3] === 255 ? byId.get("hex6")?.text : byId.get("hex8")?.text) || byId.get("hex6")?.text || "";
  const rgb = byId.get("rgb")?.text || `rgb(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3]})`;
  const hero = el("div", { class: "pixel-hero", "data-testid": "insp-pixel-hero" }, [
    el("span", { class: "hero-swatch", style: { "background-color": `rgba(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${(rgba[3] / 255).toFixed(4)})` } }),
    el("div", { class: "hero-main" }, [
      el("div", { class: "hero-hex", text: hex }),
      el("div", { class: "hero-rgb", text: rgb })
    ])
  ]);
  host.append(hero);
  host.append(el("p", { class: "meta hint", text: `device pixel (${x}, ${y}) of ${image.width}×${image.height} · rgba(${rgba.join(", ")}) · ${rows.length} notations` }));
  const list = el("ul", { class: "notation-list", "data-notation-count": String(rows.length) });
  for (const row of rows) {
    const valueText = row.text === "" ? "—" : row.text;
    const flags = row.mapped ? "gamut-mapped" : (row.text !== "" && row.inGamut === false ? "out of gamut" : "");
    list.append(el("li", {
      class: "notation-row",
      "data-notation-id": row.id,
      "data-family-id": row.familyId,
      "data-in-gamut": String(row.inGamut),
      "data-mapped": String(row.mapped)
    }, [
      el("span", { class: "n-label", text: row.label }),
      el("code", { class: `n-value${row.text === "" ? " is-empty" : ""}`, text: valueText }),
      flags ? el("span", { class: "n-flags", text: flags }) : null
    ]));
  }
  host.append(list);
  host.dataset.sampledRgba = rgba.join(",");
  host.dataset.notationCount = String(rows.length);
  host.dataset.device = `${x},${y}`;
  host.dataset.hex = hex;
}

async function onInspectorPreviewClick(event) {
  const image = inspectState.image;
  const preview = $("insp-preview");
  if (!image || !preview) return;
  const rect = preview.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const relativeX = (event.clientX - rect.left) / rect.width;
  const relativeY = (event.clientY - rect.top) / rect.height;
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(relativeX * image.width)));
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(relativeY * image.height)));
  const xInput = $("insp-x");
  const yInput = $("insp-y");
  if (xInput) xInput.value = String(x);
  if (yInput) yInput.value = String(y);
  updateInspectorPixel();
}

async function refreshGeneratedImages() {
  const host = $("insp-generated");
  if (!host) return;
  const res = await callNative("openDesignImageList");
  clear(host);
  if (!res || res.ok === false) {
    if (res && (res.code === "E_NATIVE_METHOD" || res.code === "E_NATIVE_UNAVAILABLE")) {
      host.append(msgNode("empty", "generated image list unavailable (native openDesignImageList not present)"));
    } else {
      host.append(msgNode("error", `image list failed: ${errorText(res)}`));
    }
    return;
  }
  const images = Array.isArray(res.images) ? res.images : [];
  inspectState.generated = images;
  if (!images.length) {
    host.append(msgNode("empty", "no generated images stored yet"));
    return;
  }
  for (const image of images) {
    if (!image || typeof image !== "object") continue;
    const id = String(image.id ?? "");
    const parsedUrl = sameOriginGeneratedUrl(image.url);
    const button = el("button", {
      type: "button",
      class: "palette-item",
      "data-testid": `insp-generated-${id}`,
      disabled: !parsedUrl
    }, [
      el("div", { class: "palette-text" }, [
        el("div", { class: "palette-hex", text: `${id || "(no id)"} · ${stringifyValue(image.width)}×${stringifyValue(image.height)} ${stringifyValue(image.mime)}` }),
        el("div", { class: "palette-sub", text: `${stringifyValue(image.model)} · ${formatBytes(image.bytes)} · ${stringifyValue(image.created_at)}` })
      ])
    ]);
    if (image.prompt) button.append(el("div", { class: "palette-sub", text: String(image.prompt).slice(0, 120) }));
    if (parsedUrl) {
      button.addEventListener("click", async () => {
        const token = ++inspectState.token;
        revokePreviewObjectUrl();
        setInspectorStatus("info", `loading generated image ${id}…`);
        try {
          const loaded = await loadImageUrl(parsedUrl.href, id || "generated image", token);
          if (!loaded) return;
          const section = $("section-inspector");
          if (section) section.dataset.state = "ok";
          setInspectorStatus("", "");
          applyInspectorImage(loaded.decoded, { ...loaded.meta, format: String(image.mime || "").split("/").pop()?.toUpperCase() || "IMAGE", width: true, height: true });
        } catch (error) {
          if (token !== inspectState.token) return;
          showInspectorError(error && error.message ? error.message : String(error));
        }
      });
    }
    host.append(button);
    const metaButton = el("button", {
      type: "button",
      class: "palette-item",
      "data-testid": `insp-generated-meta-${id}`,
      text: `metadata · ${id || "(no id)"}`
    });
    metaButton.addEventListener("click", async () => {
      const metaHost = $("insp-generated-meta");
      if (!metaHost) return;
      clear(metaHost);
      const meta = await callNative("openDesignImageMeta", id);
      if (!meta || meta.ok === false) {
        metaHost.append(msgNode("error", `image metadata failed: ${errorText(meta)}`));
        return;
      }
      const info = meta.image && typeof meta.image === "object" ? meta.image : {};
      metaHost.append(
        kv("id", info.id ?? id),
        kv("sha256", info.sha256 ?? ""),
        kv("dimensions", info.width !== undefined && info.height !== undefined ? `${info.width}×${info.height}` : ""),
        kv("bytes", info.bytes !== undefined ? formatBytes(info.bytes) : ""),
        kv("sidecar", meta.sidecar ? "present" : "absent"),
        jsonDetails("openDesignImageMeta() JSON", meta)
      );
    });
    host.append(metaButton);
  }
}

// ---------------------------------------------------------------------------
// Self-improvement
// ---------------------------------------------------------------------------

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

function renderHistory() {
  const host = $("si-history");
  const badge = $("si-storage");
  if (badge) badge.textContent = `history storage: ${state.historyStorage}`;
  if (!host) return;
  clear(host);
  const entries = state.history;
  if (!entries.length) {
    host.append(msgNode("empty", "no self-improvement history yet"));
    return;
  }
  const thead = el("thead", {}, [
    el("tr", {}, ["round", "target", "candidate", "baseline_ms", "best_ms", "guard", "kept", "reason", "timestamp"].map((h) => el("th", { text: h })))
  ]);
  const tbody = el("tbody", {}, entries.slice(-20).reverse().map((entry) => el("tr", {}, [
    el("td", { text: numText(entry.round) }),
    el("td", { class: "mono", text: stringifyValue(entry.target) }),
    el("td", { class: "mono", text: stringifyValue(entry.candidate) }),
    el("td", { text: fmtFixed(entry.baseline_ms, 3) }),
    el("td", { text: fmtFixed(entry.best_ms, 3) }),
    el("td", { text: entry.guard_pass === true ? "pass" : "fail" }),
    el("td", { text: entry.kept === true ? "kept" : "rejected" }),
    el("td", { text: stringifyValue(entry.reason) }),
    el("td", { class: "mono", text: stringifyValue(entry.timestamp) })
  ])));
  host.append(el("div", { class: "table-wrap" }, [el("table", { "data-testid": "si-history-table" }, [thead, tbody])]));
  if (state.historyStorage === "localStorage") {
    host.append(msgNode("info", "history is persisted in localStorage fallback (native selfImproveHistory/saveSelfImproveHistory unavailable)"));
  }
}

function buildSelfImproveFixtures() {
  return {
    color: {
      rgba8: COLOR_GOLDEN_RGBA8.map((e) => e.slice()),
      goldenSha256: COLOR_GOLDEN_SHA256
    },
    ...(state.samplePixelFixture ? { pixel: state.samplePixelFixture, cover: state.samplePixelFixture, palette: state.samplePixelFixture } : {})
  };
}

async function loadSelfImproveEngine() {
  const badge = $("si-engine");
  const strategiesHost = $("si-strategies");
  try {
    const mod = await import(SELF_IMPROVE_ENGINE_URL);
    if (!mod || typeof mod.runSelfImprove !== "function" || typeof mod.adversarialSelfTest !== "function") {
      throw new Error("engine module is missing required exports (runSelfImprove/adversarialSelfTest)");
    }
    state.engine = mod;
    if (badge) {
      badge.textContent = `engine: ${typeof mod.ENGINE_VERSION === "string" ? mod.ENGINE_VERSION : "ready"}`;
      badge.className = "badge ok";
    }
    const adv = $("si-adversarial");
    const run = $("si-run");
    if (adv) adv.disabled = false;
    if (run) run.disabled = false;
    const strategies = typeof mod.listStrategies === "function" ? mod.listStrategies({ extended: true }) : [];
    if (strategiesHost) {
      clear(strategiesHost);
      if (Array.isArray(strategies) && strategies.length) {
        const thead = el("thead", {}, [
          el("tr", {}, ["strategy", "target", "label"].map((h) => el("th", { text: h })))
        ]);
        const tbody = el("tbody", {}, strategies.map((strategy) => el("tr", {}, [
          el("td", { class: "mono", text: stringifyValue(strategy?.id) }),
          el("td", { class: "mono", text: stringifyValue(strategy?.target) }),
          el("td", { text: stringifyValue(strategy?.label) })
        ])));
        strategiesHost.append(el("div", { class: "table-wrap" }, [
          el("table", { "data-testid": "si-strategies-table" }, [thead, tbody])
        ]));
      }
    }
    const names = Array.isArray(strategies)
      ? strategies.map((s) => `${stringifyValue(s?.id)}:${stringifyValue(s?.target)}`).join(", ")
      : "";
    const summary = $("si-summary");
    if (summary && names && !summary.dataset.ok) {
      clear(summary);
      summary.append(msgNode("info", `available strategies: ${names}`));
    }
  } catch (error) {
    state.engine = null;
    const message = error && error.message ? error.message : String(error);
    if (badge) {
      badge.textContent = `engine: load failed — ${message}`;
      badge.className = "badge bad";
    }
    const adv = $("si-adversarial");
    const run = $("si-run");
    if (adv) adv.disabled = true;
    if (run) run.disabled = true;
    if (strategiesHost) {
      clear(strategiesHost);
      strategiesHost.append(msgNode("error", `strategies unavailable: ${message}`));
    }
    const summary = $("si-summary");
    if (summary) {
      delete summary.dataset.ok;
      clear(summary);
      summary.append(msgNode("error", `Self-improvement engine failed to load: ${message}. Other studio sections remain usable.`));
    }
  }
}

function renderSelfTest(res) {
  const host = $("si-selftest");
  if (!host) return;
  clear(host);
  if (!res || typeof res !== "object") {
    host.append(msgNode("error", `adversarialSelfTest failed: ${errorText(res)}`));
    host.dataset.ok = "false";
    return;
  }
  const ok = res.ok === true;
  host.dataset.ok = String(ok);
  const checks = Array.isArray(res.checks) ? res.checks : [];
  const skipped = checks.filter((c) => /^skipped\b/i.test(String(c?.detail || "")));
  const okText = skipped.length
    ? `Adversarial self-test passed with ${skipped.length} skipped check(s): ${skipped.map((c) => stringifyValue(c?.id)).join(", ")}.`
    : "Adversarial self-test passed (fails closed on all checks).";
  host.append(msgNode(ok ? (skipped.length ? "warn" : "ok") : "error", ok ? okText : "Adversarial self-test reported failures."));
  if (checks.length) {
    const thead = el("thead", {}, [el("tr", {}, ["check", "ok", "detail"].map((h) => el("th", { text: h })))]);
    const tbody = el("tbody", {}, checks.map((c) => el("tr", { "data-check-id": stringifyValue(c?.id) }, [
      el("td", { class: "mono", text: stringifyValue(c?.id) }),
      el("td", { text: c?.ok === true ? "pass" : "fail" }),
      el("td", { text: stringifyValue(c?.detail) })
    ])));
    host.append(el("div", { class: "table-wrap" }, [el("table", { "data-testid": "si-selftest-table" }, [thead, tbody])]));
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
    host.append(msgNode("info", "running adversarial self-test…"));
  }
  try {
    const selftestOptions = { color: COLOR_CORE, fixtures: buildSelfImproveFixtures() };
    const res = await state.engine.adversarialSelfTest(selftestOptions);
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

function clampInt(raw, min, max, fallback) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function renderSelfImproveSummary(result) {
  const host = $("si-summary");
  if (!host) return;
  clear(host);
  if (!result || result.ok === false) {
    host.append(msgNode("error", `Self-improvement failed closed: ${errorText(result)}`));
    if (result && typeof result === "object") host.append(jsonDetails("Raw failure", result));
    host.dataset.ok = "false";
    return;
  }
  host.dataset.ok = "true";
  const summary = result.summary && typeof result.summary === "object" ? result.summary : {};
  const baseline = result.baseline && typeof result.baseline === "object" ? result.baseline : {};
  const best = result.best && typeof result.best === "object" ? result.best : {};
  host.append(msgNode("ok", `Self-improvement finished: kept=${numText(summary.kept)}, rejected=${numText(summary.rejected)}, guardFailures=${numText(summary.guardFailures)}`));
  const rounds = Array.isArray(result.rounds) ? result.rounds : [];
  if (rounds.length) {
    const ran = rounds
      .map((r) => `${stringifyValue(r.candidate)} (${stringifyValue(r.target)}, ${r.kept === true ? "kept" : "reverted"})`)
      .join(", ");
    host.append(msgNode("info", `strategies ran: ${ran}`));
  }
  host.append(el("div", { class: "kv-grid" }, [
    kv("schema", stringifyValue(result.schema)),
    kv("baseline.strategy", stringifyValue(baseline.strategy)),
    kv("baseline.ms", fmtFixed(baseline.ms, 3)),
    kv("best.strategy", stringifyValue(best.strategy)),
    kv("best.ms", fmtFixed(best.ms, 3)),
    kv("speedup", typeof summary.speedup === "number" ? `${summary.speedup.toFixed(3)}×` : stringifyValue(summary.speedup)),
    kv("kept", numText(summary.kept)),
    kv("rejected", numText(summary.rejected)),
    kv("guardFailures", numText(summary.guardFailures))
  ]));
  const roundsHost = $("si-rounds-list");
  if (roundsHost) {
    clear(roundsHost);
    if (!rounds.length) {
      roundsHost.append(msgNode("empty", "no rounds recorded"));
    } else {
      const thead = el("thead", {}, [
        el("tr", {}, ["round", "target", "candidate", "baseline_ms", "best_ms", "guard", "kept", "reason", "guard_errors"].map((h) => el("th", { text: h })))
      ]);
      const tbody = el("tbody", {}, rounds.map((r) => el("tr", {}, [
        el("td", { text: numText(r.round) }),
        el("td", { class: "mono", text: stringifyValue(r.target) }),
        el("td", { class: "mono", text: stringifyValue(r.candidate) }),
        el("td", { text: fmtFixed(r.baseline_ms, 3) }),
        el("td", { text: fmtFixed(r.best_ms, 3) }),
        el("td", { text: r.guard_pass === true ? "pass" : "fail" }),
        el("td", { text: r.kept === true ? "kept" : "reverted" }),
        el("td", { text: stringifyValue(r.reason) }),
        el("td", { text: Array.isArray(r.guard_errors) && r.guard_errors.length ? r.guard_errors.map(stringifyValue).join("; ") : "—" })
      ])));
      roundsHost.append(el("div", { class: "table-wrap" }, [el("table", { "data-testid": "si-rounds-table" }, [thead, tbody])]));
    }
  }
  host.append(jsonDetails("Raw self-improvement result", {
    ok: result.ok,
    schema: result.schema,
    baseline: result.baseline,
    best: result.best,
    summary: result.summary,
    rounds: result.rounds,
    history: result.history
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
    summaryHost.dataset.ok = "running";
    summaryHost.append(msgNode("info", "running guarded self-improvement…"));
  }
  try {
    const rounds = clampInt($("si-rounds")?.value, 1, 6, 6);
    const iterations = clampInt($("si-iterations")?.value, 1, 256, 32);
    const roundsInput = $("si-rounds");
    const iterInput = $("si-iterations");
    if (roundsInput) roundsInput.value = String(rounds);
    if (iterInput) iterInput.value = String(iterations);
    const prior = await loadHistory();
    let fixtures = buildSelfImproveFixtures();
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
        fixtures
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
      // Browser performance.now() is clamped to ~100us on some WebViews; even at the maximum
      // iteration budget a cached candidate block can measure as 0 ticks. Drop only the
      // unmeasurable target(s) and keep the measurable ones instead of fabricating a clock.
      const match = /(?:candidate|baseline)\s+(color|pixel|cover|palette)\b/i.exec(message)
        || /\b(pixel|palette|cover)\b/i.exec(message);
      const dropped = match ? match[1].toLowerCase() : "";
      if (dropped && dropped !== "color" && fixtures[dropped]) {
        const next = {
          color: {
            rgba8: COLOR_GOLDEN_RGBA8.map((e) => e.slice()),
            goldenSha256: COLOR_GOLDEN_SHA256
          }
        };
        for (const key of ["pixel", "cover", "palette"]) {
          if (key !== dropped && fixtures[key]) next[key] = fixtures[key];
        }
        fixtures = next;
        const eligible = 1 + (next.pixel ? 3 : 0) + (next.cover ? 1 : 0) + (next.palette ? 1 : 0);
        effectiveRounds = Math.min(rounds, eligible);
        droppedTargets.push(dropped);
        const ran = ["color"].concat(next.pixel ? ["pixel"] : [], next.cover ? ["cover"] : [], next.palette ? ["palette"] : []).join(" + ");
        note = `Strategies skipped on this device (browser clock resolution is too coarse at ${effectiveIterations} iterations): ${droppedTargets.join(", ")}; ran ${ran}.`;
        continue;
      }
      break;
    }
    renderSelfImproveSummary(result);
    if (note && result && result.ok) {
      const summaryHost = $("si-summary");
      if (summaryHost) summaryHost.append(msgNode("info", `${note} (iterations=${effectiveIterations})`));
    }
    const nextHistory = parseHistoryValue(result && result.history);
    if (nextHistory) {
      const saved = await saveHistory(nextHistory);
      if (!saved.ok) {
        const host = $("si-summary");
        if (host) host.append(msgNode("error", `history save failed: ${saved.error}`));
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
// Settings & Services
// ---------------------------------------------------------------------------

function setSecretPlaceholders(settings) {
  const odKey = $("set-od-key");
  const relayToken = $("set-relay-token");
  if (odKey) odKey.placeholder = settings?.openDesign?.hasApiKey ? "configured — type to replace, or tick clear" : "not configured";
  if (relayToken) relayToken.placeholder = settings?.hostRelay?.hasToken ? "configured — type to replace, or tick clear" : "not configured";
}

function renderSanitizedSettings(settings) {
  const host = $("set-current");
  if (!host) return;
  clear(host);
  if (!settings || typeof settings !== "object") {
    host.append(msgNode("empty", "no settings loaded"));
    return;
  }
  const od = settings.openDesign && typeof settings.openDesign === "object" ? settings.openDesign : {};
  const relay = settings.hostRelay && typeof settings.hostRelay === "object" ? settings.hostRelay : {};
  const local = settings.localModel && typeof settings.localModel === "object" ? settings.localModel : {};
  host.append(
    kv("schema", stringifyValue(settings.schema)),
    kv("openDesign.baseUrl", stringifyValue(od.baseUrl), "break"),
    kv("openDesign.model", stringifyValue(od.model)),
    kv("openDesign.hasApiKey", od.hasApiKey === true ? "configured" : "not configured"),
    kv("hostRelay.url", stringifyValue(relay.url), "break"),
    kv("hostRelay.hasToken", relay.hasToken === true ? "configured" : "not configured"),
    kv("localModel.url", stringifyValue(local.url), "break"),
    kv("probeTimeoutMs", numText(settings.probeTimeoutMs))
  );
  const section = $("section-settings");
  if (section) {
    section.dataset.hasApiKey = String(od.hasApiKey === true);
    section.dataset.hasRelayToken = String(relay.hasToken === true);
  }
}

function fillSettingsForm(settings) {
  const od = settings?.openDesign && typeof settings.openDesign === "object" ? settings.openDesign : {};
  const relay = settings?.hostRelay && typeof settings.hostRelay === "object" ? settings.hostRelay : {};
  const local = settings?.localModel && typeof settings.localModel === "object" ? settings.localModel : {};
  const base = $("set-od-base");
  const model = $("set-od-model");
  const relayUrl = $("set-relay-url");
  const localUrl = $("set-local-url");
  const timeout = $("set-probe-timeout");
  if (base && typeof od.baseUrl === "string") base.value = od.baseUrl;
  if (model && typeof od.model === "string") model.value = od.model;
  if (relayUrl && typeof relay.url === "string") relayUrl.value = relay.url;
  if (localUrl && typeof local.url === "string") localUrl.value = local.url;
  if (timeout && Number.isFinite(settings?.probeTimeoutMs)) timeout.value = String(settings.probeTimeoutMs);
  // Secrets are write-only: never populate password fields from responses.
  const odKey = $("set-od-key");
  const relayToken = $("set-relay-token");
  if (odKey) odKey.value = "";
  if (relayToken) relayToken.value = "";
  const clearKey = $("set-od-key-clear");
  const clearToken = $("set-relay-token-clear");
  if (clearKey) clearKey.checked = false;
  if (clearToken) clearToken.checked = false;
  setSecretPlaceholders(settings);
}

async function loadSettings() {
  const res = await callNative("settings");
  const status = $("set-status");
  if (!res || res.ok === false) {
    if (status) {
      clear(status);
      status.append(msgNode("error", `settings unavailable: ${errorText(res)}`));
    }
    renderSanitizedSettings(null);
    return;
  }
  state.settings = res;
  renderSanitizedSettings(res);
  fillSettingsForm(res);
  if (status) clear(status);
  applySettingsModelSelection();
}

async function onSaveSettings() {
  const status = $("set-status");
  if (!status) return;
  clear(status);
  const base = $("set-od-base")?.value.trim() ?? "";
  const model = $("set-od-model")?.value.trim() ?? "";
  const relayUrl = $("set-relay-url")?.value.trim() ?? "";
  const localUrl = $("set-local-url")?.value.trim() ?? "";
  const timeoutRaw = $("set-probe-timeout")?.value.trim() ?? "";
  const timeout = Number(timeoutRaw);
  if (timeoutRaw !== "" && !Number.isFinite(timeout)) {
    status.append(msgNode("error", "probe timeout must be a number between 500 and 5000 ms"));
    return;
  }
  const payload = {
    openDesign: { baseUrl: base, model },
    hostRelay: { url: relayUrl },
    localModel: { url: localUrl }
  };
  if (timeoutRaw !== "") payload.probeTimeoutMs = timeout;
  const odKeyInput = $("set-od-key");
  const clearKey = $("set-od-key-clear");
  if (odKeyInput && odKeyInput.value !== "") payload.openDesign.apiKey = odKeyInput.value;
  else if (clearKey && clearKey.checked) payload.openDesign.apiKey = "";
  const relayTokenInput = $("set-relay-token");
  const clearToken = $("set-relay-token-clear");
  if (relayTokenInput && relayTokenInput.value !== "") payload.hostRelay.token = relayTokenInput.value;
  else if (clearToken && clearToken.checked) payload.hostRelay.token = "";
  status.append(msgNode("info", "saving settings…"));
  const res = await callNative("saveSettings", JSON.stringify(payload));
  if (odKeyInput) odKeyInput.value = "";
  if (relayTokenInput) relayTokenInput.value = "";
  if (clearKey) clearKey.checked = false;
  if (clearToken) clearToken.checked = false;
  clear(status);
  if (!res || res.ok === false) {
    status.append(msgNode("error", `saveSettings failed: ${errorText(res)}`));
    return;
  }
  state.settings = res;
  renderSanitizedSettings(res);
  fillSettingsForm(res);
  applySettingsModelSelection();
  status.append(msgNode("ok", "settings saved (write-only secrets cleared from the form)"));
}

function renderProbeResult(res) {
  const host = $("probe-output");
  if (!host) return;
  clear(host);
  if (!res || res.ok === false) {
    host.append(msgNode("error", `probeServices failed: ${errorText(res)}`));
    host.dataset.ok = "false";
    return;
  }
  host.dataset.ok = "true";
  host.append(el("div", { class: "meta-row" }, [
    el("span", { class: "badge ok", text: "probe completed" }),
    el("span", { class: "badge", text: `checked_at: ${stringifyValue(res.checked_at)}` })
  ]));
  const services = res.services;
  let entries = [];
  if (Array.isArray(services)) {
    entries = services.map((svc, idx) => [String(svc?.id ?? svc?.name ?? idx), svc]);
  } else if (services && typeof services === "object") {
    entries = Object.entries(services);
  }
  if (!entries.length) {
    host.append(msgNode("empty", "no services reported"));
    return;
  }
  const thead = el("thead", {}, [el("tr", {}, ["service", "configured", "ok", "status", "latency_ms", "error"].map((h) => el("th", { text: h })))]);
  const tbody = el("tbody", {}, entries.map(([id, raw]) => {
    const svc = raw && typeof raw === "object" ? raw : {};
    return el("tr", { "data-service": id }, [
      el("td", { class: "mono", text: id }),
      el("td", { text: svc.configured === true ? "yes" : "no" }),
      el("td", { text: svc.ok === true ? "ok" : (svc.ok === false ? "fail" : "—") }),
      el("td", { text: svc.status !== undefined ? stringifyValue(svc.status) : (svc.http_status !== undefined ? stringifyValue(svc.http_status) : "—") }),
      el("td", { text: svc.latency_ms !== undefined ? String(svc.latency_ms) : "—" }),
      el("td", { text: svc.error !== undefined ? stringifyValue(svc.error) : (svc.detail !== undefined ? stringifyValue(svc.detail) : "—") })
    ]);
  }));
  host.append(el("div", { class: "table-wrap" }, [el("table", { "data-testid": "probe-table" }, [thead, tbody])]));
}

async function onProbeServices() {
  const host = $("probe-output");
  if (!host || state.probing) return;
  state.probing = true;
  const button = $("probe-services");
  if (button) button.disabled = true;
  clear(host);
  host.append(msgNode("info", "probing configured services (free read-only checks)…"));
  try {
    const res = await callNative("probeServices");
    renderProbeResult(res);
  } finally {
    state.probing = false;
    if (button) button.disabled = false;
  }
}

async function onExternalButton(id) {
  const host = $("external-output");
  if (!host) return;
  clear(host);
  if (!EXTERNAL_IDS.has(id)) {
    host.append(msgNode("error", `unknown external link id: ${id}`));
    return;
  }
  const res = await callNative("openDesignOpenExternal", id);
  clear(host);
  if (!res || res.ok === false) {
    host.append(msgNode("error", `openDesignOpenExternal(${id}) failed: ${errorText(res)}`));
    return;
  }
  host.append(msgNode("ok", `opened external link via native handler: ${stringifyValue(res.id || id)}`));
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

async function refreshAll() {
  setNativeBanner();
  await Promise.allSettled([
    safeRun(loadCatalog(false), "catalog"),
    safeRun(loadSettings(), "settings"),
    safeRun(loadHistory(), "history"),
    safeRun(refreshGeneratedImages(), "generated images")
  ]);
  applySettingsModelSelection();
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
  const modelSelect = $("gen-model");
  if (modelSelect) {
    modelSelect.addEventListener("change", () => {
      rebuildModelForm();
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
  const aspectSelect = $("gen-aspect");
  if (aspectSelect) aspectSelect.addEventListener("change", onFormChanged);
  const optionsHost = $("gen-options");
  if (optionsHost) {
    optionsHost.addEventListener("change", onFormChanged);
    optionsHost.addEventListener("input", onFormChanged);
  }
  const prompt = $("gen-prompt");
  if (prompt) {
    prompt.addEventListener("input", onFormChanged);
    prompt.addEventListener("change", onFormChanged);
  }
  const confirmBox = $("gen-confirm");
  if (confirmBox) confirmBox.addEventListener("change", updateGenerateButton);

  bindClick("catalog-refresh", () => loadCatalog(true), "catalog refresh");
  bindClick("gen-dry-run", onDryRun, "dry run");
  bindClick("gen-generate", onGenerate, "generate");
  bindClick("studio-refresh", async () => {
    await refreshAll();
    if (state.engine) await loadSelfImproveEngine();
  }, "refresh all");

  bindClick("insp-sample", loadSampleImage, "sample image");
  bindClick("insp-sample-pixel", () => { updateInspectorPixel(); }, "sample pixel");
  bindClick("insp-generated-refresh", refreshGeneratedImages, "generated images");
  const fileInput = $("insp-file");
  if (fileInput) fileInput.addEventListener("change", () => { void onInspectorFileChange(); });
  const preview = $("insp-preview");
  if (preview) preview.addEventListener("click", (event) => { void onInspectorPreviewClick(event); });
  const xInput = $("insp-x");
  const yInput = $("insp-y");
  if (xInput) xInput.addEventListener("input", () => { updateInspectorPixel(); });
  if (yInput) yInput.addEventListener("input", () => { updateInspectorPixel(); });

  bindClick("si-adversarial", onAdversarialSelfTest, "adversarial self-test");
  bindClick("si-run", onRunSelfImprove, "self-improvement");

  bindClick("set-save", onSaveSettings, "save settings");
  bindClick("set-reload", loadSettings, "reload settings");
  bindClick("probe-services", onProbeServices, "probe services");
  for (const button of document.querySelectorAll("[data-external-id]")) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      void onExternalButton(button.getAttribute("data-external-id") || "");
    });
  }
}

async function init() {
  initControls();
  setNativeBanner();
  await Promise.allSettled([
    safeRun(loadCatalog(false), "catalog"),
    safeRun(loadSettings(), "settings"),
    safeRun(loadHistory(), "history"),
    safeRun(refreshGeneratedImages(), "generated images")
  ]);
  applySettingsModelSelection();
  await safeRun(loadSelfImproveEngine(), "self-improve engine");
  await safeRun(loadSampleImage(), "sample inspector");
  updateGenerateButton();
}

window.__rosebuttonStudio = {
  callNative,
  loadCatalog,
  loadSettings,
  loadHistory,
  loadSelfImproveEngine,
  loadSampleImage,
  inspectState,
  state,
  COLOR_CORE,
  buildSelfImproveFixtures,
  buildSamplePixelFixture,
  SAMPLE_IMAGE_URL,
  SELF_IMPROVE_ENGINE_URL
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void init(); }, { once: true });
} else {
  void init();
}
