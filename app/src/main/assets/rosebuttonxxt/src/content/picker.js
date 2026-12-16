// rosebutton — fonts & colors
//
// Classic content script (docs/CONTRACT.md). `scripting.executeScript` injects classic
// scripts, so this file is one IIFE with no imports and no exports. It runs in the top
// frame and in every frame the activeTab grant reaches.
//
// A primary click means:
//   - pointer moved more than 4 CSS px, or this gesture created a selection
//       -> a drag: no report, and the selection is left as the gesture made it;
//   - a non-collapsed selection existed before the gesture
//       -> a font report for that selection, restored afterwards;
//   - any other click
//       -> a pixel report for the click point, mapped to the top viewport.
// Every click that ends a primary gesture is consumed (capture phase, link navigation
// and page click handlers stopped), whether it reports or not. Escape turns the picker
// off for the tab.
//
// The page never sees a named global: the only state this script leaves behind is one
// symbol-keyed controller on the isolated world's global, so re-injection is idempotent.
// A Node test loads this file through its CommonJS branch and exercises the pure helpers;
// that branch exists only when `module` does and `document` does not, so browsers never
// expose the helper API.
(function (global, factory) {
  "use strict";
  var api = factory();
  if (
    typeof module === "object" && module !== null &&
    typeof module.exports === "object" &&
    typeof document === "undefined"
  ) {
    module.exports = api;
    return;
  }
  if (typeof document === "undefined") return;
  try {
    api.install(global, document);
  } catch {
    // A page that cannot host the picker must not break its own scripts.
  }
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  // Message type strings are repeated from src/lib/messages.js because a classic script
  // cannot import; test/picker-messages.test.js keeps the two in sync.
  const PICK = "rbx:pick";
  const PICKER_OFF = "rbx:picker-off";
  const ENABLE = "rbx:enable";
  const DISABLE = "rbx:disable";
  const MESSAGES = Object.freeze({
    PICK: PICK,
    PICKER_OFF: PICKER_OFF,
    ENABLE: ENABLE,
    DISABLE: DISABLE,
  });

  // `Symbol.for` is a registry key, not a named global property, and the content script
  // world is isolated from the page. Re-injection finds the existing controller.
  const MARKER = Symbol.for("rosebuttonxxt.picker.v1");

  const DRAG_THRESHOLD_PX = 4;
  const CAPS = Object.freeze({
    textNodes: 200,
    chars: 20000,
    runs: 8,
    text: 120,
    sample: 60,
  });
  const ELEMENT_BUDGET = 20000;
  const CONFIRM_MS = 1800;
  const TEXT_NODE = 3;
  const ELEMENT_NODE = 1;
  const DOCUMENT_NODE = 9;
  const FRAGMENT_NODE = 11;

  // Every computed font property in FontRun.computed, in contract order. A property the
  // browser does not know is omitted from the report.
  const FONT_FIELDS = Object.freeze([
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch",
    "fontVariantCaps", "fontVariantLigatures", "fontVariantNumeric",
    "fontVariantEastAsian", "fontVariantAlternates", "fontVariantPosition",
    "fontKerning", "fontOpticalSizing", "fontSizeAdjust", "fontSynthesis",
    "fontFeatureSettings", "fontVariationSettings",
    "lineHeight", "letterSpacing", "wordSpacing", "textTransform", "color",
  ]);

  // Two pieces of text belong to the same run when every *font* property matches.
  // Line height, spacing, text-transform and colour are reported but do not split a run.
  const FONT_GROUP_FIELDS = Object.freeze(
    FONT_FIELDS.filter((field) => ![
      "lineHeight", "letterSpacing", "wordSpacing", "textTransform", "color",
    ].includes(field)),
  );

  const GENERIC_FAMILIES = new Set([
    "serif", "sans-serif", "cursive", "fantasy", "monospace",
    "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
    "math", "emoji", "fangsong",
  ]);

  // Text inside these elements is never rendered as page text. Inline `style` and
  // `script` nodes are selected by a Ctrl+A range but must not reach a report. A
  // textarea is not listed: its text child is its default value and is skipped where
  // text is visited, while its own selection is reported from the field.
  const HIDDEN_TAGS = new Set([
    "script", "style", "noscript", "template", "title", "head", "meta", "link",
    "base", "select", "option", "optgroup", "datalist",
    "canvas", "audio", "video", "embed", "iframe",
    // SVG containers whose text is not painted as page text.
    "defs", "symbol", "clippath", "mask", "pattern", "marker", "filter",
    "lineargradient", "radialgradient", "metadata", "desc",
  ]);

  const MEASURE_TEXT = "mmmmmmmmmmlliWWWQ@#0123456789";

  /* ------------------------------------------------------------------ *
   * Pure helpers. No DOM, no browser globals: Node's test branch uses them.
   * ------------------------------------------------------------------ */

  function isGenericFamily(name) {
    return typeof name === "string" && GENERIC_FAMILIES.has(name.trim().toLowerCase());
  }

  function unescapeCss(value) {
    return String(value).replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([\s\S]))/g, (match, hex, ch) => {
      if (hex) {
        const codePoint = Number.parseInt(hex, 16);
        if (!Number.isFinite(codePoint) || codePoint === 0 || codePoint > 0x10ffff) return "\ufffd";
        return String.fromCodePoint(codePoint);
      }
      if (ch === "\n") return "";
      return ch;
    });
  }

  /**
   * Splits a CSS font-family value into stack entries, respecting commas inside quotes
   * and CSS escapes. A quoted generic name (`"serif"`) is a family name, not a generic.
   */
  function parseFontStack(value) {
    const text = typeof value === "string" ? value : "";
    const entries = [];
    let current = "";
    let quote = "";
    let escaped = false;

    function push(raw) {
      const trimmed = raw.trim();
      if (!trimmed) return;
      let family = trimmed;
      let quoted = false;
      const first = trimmed[0];
      const last = trimmed[trimmed.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        quoted = true;
        family = unescapeCss(trimmed.slice(1, -1));
      } else {
        family = unescapeCss(trimmed);
      }
      family = family.trim();
      if (!family) return;
      entries.push({ family, quoted, generic: !quoted && GENERIC_FAMILIES.has(family.toLowerCase()) });
    }

    for (let index = 0; index < text.length; index += 1) {
      const ch = text[index];
      if (escaped) {
        current += ch;
        escaped = false;
      } else if (ch === "\\") {
        current += ch;
        escaped = true;
      } else if (quote) {
        current += ch;
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        current += ch;
        quote = ch;
      } else if (ch === ",") {
        push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    push(current);
    return entries;
  }

  function cleanFamilyName(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    const parsed = parseFontStack(text);
    return parsed.length ? parsed[0].family : unescapeCss(text);
  }

  function normalizeFamily(value) {
    const family = cleanFamilyName(value);
    return family.replace(/\s+/g, " ").trim().toLowerCase();
  }

  /** Parses `U+0-7F, U+4??` into inclusive code-point intervals. Invalid parts are ignored. */
  function parseUnicodeRange(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return [];
    const ranges = [];
    for (const part of text.split(",")) {
      const token = part.trim();
      const match = /^u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/i.exec(token);
      if (!match) continue;
      let start;
      let end;
      if (match[2]) {
        if (match[1].includes("?")) continue;
        start = Number.parseInt(match[1], 16);
        end = Number.parseInt(match[2], 16);
      } else if (match[1].includes("?")) {
        start = Number.parseInt(match[1].replace(/\?/g, "0"), 16);
        end = Number.parseInt(match[1].replace(/\?/g, "f"), 16);
      } else {
        start = Number.parseInt(match[1], 16);
        end = start;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      start = Math.max(0, Math.min(0x10ffff, start));
      end = Math.max(0, Math.min(0x10ffff, end));
      if (end < start) continue;
      ranges.push([start, end]);
    }
    return ranges;
  }

  function countCodePoints(value) {
    let count = 0;
    // A for-of loop advances by code point, so an astral character counts once.
    for (const ch of String(value)) count += 1;
    return count;
  }

  /** The first `max` code points of `value`, never splitting a surrogate pair. */
  function takeCodePoints(value, max) {
    const text = String(value);
    if (max <= 0) return "";
    let count = 0;
    let end = 0;
    for (const ch of text) {
      if (count >= max) break;
      end += ch.length;
      count += 1;
    }
    return end >= text.length ? text : text.slice(0, end);
  }

  function computedFontKey(computed) {
    const source = computed && typeof computed === "object" ? computed : {};
    const parts = [];
    for (const field of FONT_GROUP_FIELDS) {
      parts.push(typeof source[field] === "string" ? source[field] : "");
    }
    return parts.join("\u0000");
  }

  function normalizeParentSize(value, computed) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (computed && typeof computed.fontSize === "string") {
      const parsed = Number.parseFloat(computed.fontSize);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }

  /**
   * Groups measured text pieces into font runs (most characters first, at most
   * `caps.runs`). Nodes and characters are capped here as well; the DOM walk applies the
   * same numbers so the browser path and the pure test path agree.
   *
   * Each item is `{ text, computed, element: string, parentFontSizePx: number }`.
   * Returned runs carry an internal `text` field (the run's measured characters) so the
   * caller can test unicode-range coverage against the whole run; the report strips it.
   */
  function groupFontRuns(items, limits) {
    const caps = Object.assign({}, CAPS, limits || {});
    const list = Array.isArray(items) ? items : [];
    const groups = new Map();
    let chars = 0;
    let text = "";
    let textChars = 0;
    let nodes = 0;
    let truncated = false;

    for (const item of list) {
      if (!item || typeof item.text !== "string" || item.text === "") continue;
      if (nodes >= caps.textNodes) {
        truncated = true;
        break;
      }
      nodes += 1;

      const remaining = caps.chars - chars;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      // Cut to remaining+1 code points; more than remaining proves the cap was hit
      // without walking a megabyte text node.
      let piece = takeCodePoints(item.text, remaining + 1);
      let used = countCodePoints(piece);
      if (used > remaining) {
        piece = takeCodePoints(piece, remaining);
        used = remaining;
        truncated = true;
      }
      chars += used;
      if (used <= 0) break;

      if (textChars < caps.text) {
        const add = takeCodePoints(piece, caps.text - textChars);
        const addCount = countCodePoints(add);
        text += add;
        textChars += addCount;
        if (addCount < used) truncated = true;
      } else {
        truncated = true;
      }

      const key = computedFontKey(item.computed);
      let group = groups.get(key);
      if (!group) {
        group = {
          chars: 0,
          sample: "",
          sampleChars: 0,
          text: "",
          element: { description: typeof item.element === "string" ? item.element : "unknown" },
          parentFontSizePx: normalizeParentSize(item.parentFontSizePx, item.computed),
          computed: item.computed && typeof item.computed === "object" ? item.computed : {},
          order: groups.size,
        };
        groups.set(key, group);
      }
      group.chars += used;
      group.text += piece;
      if (group.sampleChars < caps.sample) {
        const sample = takeCodePoints(piece, caps.sample - group.sampleChars);
        group.sample += sample;
        group.sampleChars += countCodePoints(sample);
      }
    }

    let runs = Array.from(groups.values()).sort((left, right) => (
      right.chars - left.chars || left.order - right.order
    ));
    if (runs.length > caps.runs) {
      runs = runs.slice(0, caps.runs);
      truncated = true;
    }

    return {
      text,
      chars,
      truncated,
      runs: runs.map((run) => ({
        chars: run.chars,
        sample: run.sample,
        text: run.text,
        element: run.element,
        parentFontSizePx: run.parentFontSizePx,
        computed: run.computed,
      })),
    };
  }

  /**
   * Pure gesture classification. `isClick` is false for anything that is not the click
   * of a primary-button gesture; movement is CSS pixels from the pointerdown point.
   */
  function classifyGesture(input) {
    const gesture = input && typeof input === "object" ? input : {};
    if (gesture.isClick === false) return "ignore";
    const movement = typeof gesture.movementPx === "number" && Number.isFinite(gesture.movementPx)
      ? gesture.movementPx
      : 0;
    if (movement > DRAG_THRESHOLD_PX) return "ignore";
    if (gesture.selectionCreated === true) return "ignore";
    if (gesture.hadSelection === true) return "font";
    return "pixel";
  }

  /**
   * How much of `text` the unicode-ranges of `faces` cover together: "all", "part" or
   * "none". A family is often split into subset faces, so no single face has to cover
   * the whole text. White space is ignored unless the text is nothing else.
   */
  function facesCoverage(faces, text) {
    const list = Array.isArray(faces) ? faces : [];
    if (list.length === 0) return "none";
    const ranges = [];
    for (const face of list) {
      const parsed = parseUnicodeRange(face && face.unicodeRange);
      if (parsed.length === 0) return "all";
      for (const range of parsed) ranges.push(range);
    }
    const visible = String(text).replace(/\s+/g, "");
    const sample = visible || String(text);
    let total = 0;
    let covered = 0;
    for (const ch of sample) {
      const codePoint = ch.codePointAt(0);
      total += 1;
      for (const range of ranges) {
        if (codePoint >= range[0] && codePoint <= range[1]) {
          covered += 1;
          break;
        }
      }
    }
    if (covered === total) return "all";
    return covered === 0 ? "none" : "part";
  }

  /**
   * Decides which font the browser renders, without privileged APIs and without
   * guessing: an ordered stack walk. A family the page declares with @font-face hides an
   * installed font of the same name, so for such an entry only its *loaded* faces count:
   * they win when their unicode-ranges cover the text and the browser's own matching
   * (`matched`, backed by `document.fonts.check`) does not say a needed face is still
   * missing. An undeclared entry wins when measurement detects a local face. A generic
   * entry resolves to its keyword; if the stack runs out the answer is unknown.
   */
  function resolveRendered(input) {
    const source = input && typeof input === "object" ? input : {};
    const rawStack = Array.isArray(source.stack) ? source.stack : [];
    const text = typeof source.text === "string" ? source.text : "";
    const faces = Array.isArray(source.faces) ? source.faces : [];
    const available = typeof source.available === "function" ? source.available : () => false;
    const matched = typeof source.matched === "function" ? source.matched : null;
    const stack = [];
    for (const entry of rawStack) {
      if (typeof entry === "string") {
        const family = entry.trim();
        if (family) stack.push({ family, quoted: false, generic: isGenericFamily(family) });
      } else if (entry && typeof entry.family === "string" && entry.family.trim()) {
        const family = entry.family.trim();
        stack.push({
          family,
          quoted: entry.quoted === true,
          generic: entry.generic === true || (!entry.quoted && isGenericFamily(family)),
        });
      }
    }

    for (const entry of stack) {
      if (entry.generic) {
        const generic = entry.family.toLowerCase();
        const rendered = { family: entry.family, method: "generic", generic };
        if (/^(?:system-ui|ui-(?:serif|sans-serif|monospace|rounded))$/.test(generic)) {
          rendered.note = `The browser picks the system font for "${entry.family}"; its family is not exposed.`;
        }
        return rendered;
      }
      const wanted = normalizeFamily(entry.family);
      const declared = faces.filter((candidate) => (
        candidate && normalizeFamily(candidate.family) === wanted
      ));
      if (declared.length > 0) {
        if (!declared.some((candidate) => typeof candidate.status === "string")) {
          return {
            family: null,
            method: "unknown",
            note: `The page declares "${entry.family}" with @font-face, but the browser did not say whether it loaded.`,
          };
        }
        const coverage = facesCoverage(
          declared.filter((candidate) => candidate.status === "loaded"),
          text,
        );
        if (coverage === "none") continue;
        let usable = true;
        if (matched) {
          try {
            usable = matched(entry.family, text) !== false;
          } catch {
            usable = true;
          }
        }
        if (!usable) continue;
        const rendered = { family: entry.family, method: "font-face" };
        if (coverage === "part") {
          rendered.note = "Some characters of this text are outside this font's unicode-range and use a later font in the stack.";
        }
        return rendered;
      }
      let present = false;
      try {
        present = available(entry.family, text) === true;
      } catch {
        present = false;
      }
      if (present) return { family: entry.family, method: "local" };
    }

    return {
      family: null,
      method: "unknown",
      note: "The browser did not expose which font this text uses.",
    };
  }

  function rgbaToHex(rgba) {
    if (!Array.isArray(rgba) || rgba.length < 3) return "";
    const channel = (value) => {
      const number = Number(value);
      const rounded = Number.isFinite(number) ? Math.round(number) : 0;
      return Math.max(0, Math.min(255, rounded)).toString(16).padStart(2, "0");
    };
    let hex = `#${channel(rgba[0])}${channel(rgba[1])}${channel(rgba[2])}`;
    const alpha = rgba.length > 3 ? Number(rgba[3]) : 255;
    if (Number.isFinite(alpha) && Math.round(alpha) < 255) hex += channel(alpha);
    return hex;
  }

  /** The short value the confirmation shows: the rendered family, or what was asked for. */
  function reportPrimary(report) {
    const run = report && Array.isArray(report.runs) ? report.runs[0] : null;
    if (!run) return "";
    const rendered = run.rendered && typeof run.rendered === "object" ? run.rendered : {};
    if (typeof rendered.family === "string" && rendered.family) return rendered.family;
    const stack = parseFontStack(run.computed && run.computed.fontFamily);
    return stack.length ? stack[0].family : "";
  }

  /* ------------------------------------------------------------------ *
   * Browser installation. The controller is created once per content-script world.
   * ------------------------------------------------------------------ */

  function installPicker(global, doc, inheritedRuntime = null) {
    let existing = null;
    try {
      existing = global[MARKER];
    } catch {
      existing = null;
    }
    if (existing && typeof existing === "object") return existing;

    const controller = createController(global, doc, inheritedRuntime);
    const handle = Object.freeze({
      version: 1,
      enable: controller.enable,
      disable: controller.disable,
    });
    try {
      global[MARKER] = handle;
    } catch {
      // A frozen global still allows the listeners to work; only old handles are lost.
    }
    controller.install();
    return handle;
  }

  function createController(global, doc, inheritedRuntime = null) {
    const browser = global.browser;
    const chrome = global.chrome;
    const runtime = inheritedRuntime || (browser && browser.runtime) || (chrome && chrome.runtime) || null;
    // Firefox runs content scripts in a sandbox whose prototype is the window, so the
    // script global is not the window itself: `parent === window` comparisons and event
    // targets need the real one.
    const view = doc.defaultView || global;

    const state = {
      armed: false,
      abort: null,
      gesture: null,
      confirmation: null,
      token: 0,
      nodeIds: new WeakMap(),
      nextNodeId: 1,
      probe: undefined,
      installed: false,
      frameObserver: null,
      frameControls: new Map(),
    };

    function nodeId(node) {
      if (!node) return "0";
      let id = state.nodeIds.get(node);
      if (!id) {
        id = state.nextNodeId;
        state.nextNodeId += 1;
        state.nodeIds.set(node, id);
      }
      return String(id);
    }

    /* ---------------- lifetime ---------------- */

    function onRuntimeMessage(message) {
      if (!message || typeof message !== "object") return false;
      if (message.type === ENABLE) enable();
      else if (message.type === DISABLE) disable();
      return false;
    }

    function install() {
      if (state.installed) return true;
      if (!runtime || !runtime.onMessage || typeof runtime.onMessage.addListener !== "function") {
        return false;
      }
      try {
        // A controller installed into a child DOM by its parent shares the parent's
        // runtime for sending, but the parent owns its enable/disable lifecycle. Adding
        // another listener there would arm it twice when the tab is toggled.
        if (!inheritedRuntime) runtime.onMessage.addListener(onRuntimeMessage);
      } catch {
        return false;
      }
      state.installed = true;
      return true;
    }

    /* executeScript(allFrames) reaches the frames that exist at injection time. A frame
     * inserted later cannot be scripted from a content script, but an already granted
     * same-origin frame needs no new permission: its DOM can host this same controller.
     * Cross-origin access still throws and is left to the browser's activeTab grant. */
    function releaseFrameControl(control) {
      try {
        if (control.handle) control.handle.disable();
      } catch {
        // The frame may already have navigated away.
      }
      try {
        // The next off/on performs allFrames injection again. Removing the manual
        // controller's marker lets that injection create the frame's own-runtime
        // controller instead of reusing a send-only one with no message listener.
        if (control.view) delete control.view[MARKER];
      } catch {
        // A frozen global simply keeps an inert, disabled marker.
      }
      control.handle = null;
      control.document = null;
      control.view = null;
    }

    function watchFrame(frame) {
      const previous = state.frameControls.get(frame);
      if (previous) {
        previous.arm();
        return;
      }
      const control = { document: null, view: null, handle: null, arm: null };
      control.arm = () => {
        if (!state.armed) return;
        let childView = null;
        let childDoc = null;
        try {
          childView = frame.contentWindow;
          childDoc = frame.contentDocument;
        } catch {
          // A cross-origin frame is not DOM-accessible to this granted frame.
        }
        if (!childView || !childDoc) return;
        if (control.handle && control.document === childDoc) {
          control.handle.enable();
          return;
        }
        try {
          releaseFrameControl(control);
          // Firefox does not expose the child frame's extension namespace through its
          // parent's isolated world. The parent's runtime is the same granted extension
          // and still reports the correct tab; point mapping remains in the child document.
          control.handle = installPicker(childView, childDoc, runtime);
          control.document = childDoc;
          control.view = childView;
          control.handle.enable();
        } catch {
          control.handle = null;
          control.document = null;
          control.view = null;
        }
      };
      state.frameControls.set(frame, control);
      try {
        frame.addEventListener("load", control.arm);
      } catch {
        state.frameControls.delete(frame);
        return;
      }
      control.arm();
    }

    function eachFrame(node, callback) {
      if (!node || node.nodeType !== ELEMENT_NODE) return;
      if (String(node.localName).toLowerCase() === "iframe") callback(node);
      if (typeof node.querySelectorAll === "function") {
        for (const frame of node.querySelectorAll("iframe")) callback(frame);
      }
    }

    function forgetFrames(node) {
      eachFrame(node, (frame) => {
        const control = state.frameControls.get(frame);
        if (!control) return;
        state.frameControls.delete(frame);
        try {
          frame.removeEventListener("load", control.arm);
          releaseFrameControl(control);
        } catch {
          // A detached document needs no further cleanup.
        }
      });
    }

    function watchFrames() {
      // On an off/on toggle the background's allFrames injection reaches the late frame
      // too and creates its real, own-runtime controller there. The manual controller was
      // disabled and its marker released on off, so it cannot duplicate that report.
      if (state.frameObserver) return;
      let Observer = null;
      try {
        Observer = view.MutationObserver || global.MutationObserver;
      } catch {
        Observer = null;
      }
      if (typeof Observer !== "function") return;
      try {
        state.frameObserver = new Observer((records) => {
          if (!state.armed) return;
          for (const record of records) {
            for (const node of record.removedNodes) forgetFrames(node);
            for (const node of record.addedNodes) eachFrame(node, watchFrame);
          }
        });
        state.frameObserver.observe(doc, { childList: true, subtree: true });
      } catch {
        state.frameObserver = null;
      }
    }

    function enable() {
      if (state.armed) return;
      state.armed = true;
      // A fresh gesture is required after every arm; a stale click from before must not
      // be matched to a new gesture.
      state.gesture = null;
      state.token += 1;

      let controller = null;
      try {
        controller = new AbortController();
      } catch {
        controller = null;
      }
      if (!controller) {
        state.armed = false;
        return;
      }
      state.abort = controller;
      const signal = controller.signal;
      const capture = { capture: true, signal };
      view.addEventListener("pointerdown", onPointerDown, Object.assign({ passive: true }, capture));
      view.addEventListener("pointermove", onPointerMove, Object.assign({ passive: true }, capture));
      view.addEventListener("pointerup", onPointerUp, capture);
      view.addEventListener("pointercancel", onPointerCancel, capture);
      view.addEventListener("click", onClick, capture);
      view.addEventListener("dblclick", onDoubleClick, capture);
      view.addEventListener("keydown", onKeyDown, capture);
      view.addEventListener("blur", onWindowBlur, capture);
      // A document that is unloaded or parked in the back/forward cache must not come
      // back armed: the background arms the page again when the tab is still on.
      view.addEventListener("pagehide", disable, capture);
      watchFrames();
      showConfirmation(16, 16, "Rosebutton on");
    }

    /**
     * A confirmation belongs to the click that produced it. When focus moves to another
     * frame or window, take it down and drop a reply that is still on its way, so it
     * cannot appear inside that frame's pixel screenshot.
     */
    function onWindowBlur(event) {
      if (event.target !== view && event.target !== doc) return;
      state.token += 1;
      hideConfirmation();
    }

    /** False once the extension was reloaded or removed under this script. */
    function contextAlive() {
      try {
        return Boolean(runtime && runtime.id);
      } catch {
        return false;
      }
    }

    function disable() {
      const wasArmed = state.armed;
      state.armed = false;
      state.gesture = null;
      state.token += 1;
      if (state.abort) {
        try {
          state.abort.abort();
        } catch {
          // Already aborted; nothing to release.
        }
        state.abort = null;
      }
      if (state.frameObserver) {
        state.frameObserver.disconnect();
        state.frameObserver = null;
      }
      if (wasArmed) {
        for (const control of state.frameControls.values()) releaseFrameControl(control);
      }
      hideConfirmation();
      if (wasArmed) showConfirmation(16, 16, "Rosebutton off", true);
      return wasArmed;
    }

    /* ---------------- gestures ---------------- */

    function onPointerDown(event) {
      if (!state.armed) return;
      if (event.button !== 0) return;
      if (event.isPrimary === false) {
        if (state.gesture) state.gesture.multi = true;
        return;
      }
      // A confirmation must never appear in the screenshot a pixel pick captures.
      hideConfirmation();
      state.token += 1;
      state.consumedMultiClick = false;

      let before = null;
      try {
        before = snapshotSelection(event);
      } catch {
        before = emptySnapshot();
      }
      state.gesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startAt: Date.now(),
        endedAt: 0,
        endX: event.clientX,
        endY: event.clientY,
        moved: 0,
        multi: false,
        cancelled: false,
        before,
      };
    }

    function onPointerMove(event) {
      const gesture = state.gesture;
      if (!gesture || gesture.cancelled) return;
      if (event.pointerId !== gesture.pointerId) {
        if (event.isPrimary === false) gesture.multi = true;
        return;
      }
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const distance = Math.hypot(dx, dy);
      if (distance > gesture.moved) gesture.moved = distance;
    }

    function onPointerUp(event) {
      const gesture = state.gesture;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gesture.endedAt = Date.now();
      gesture.endX = event.clientX;
      gesture.endY = event.clientY;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const distance = Math.hypot(dx, dy);
      if (distance > gesture.moved) gesture.moved = distance;
    }

    function onPointerCancel(event) {
      const gesture = state.gesture;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gesture.cancelled = true;
    }

    function onClick(event) {
      if (!state.armed) return;
      if (event.isTrusted === false) return;
      const gesture = state.gesture;
      if (!gesture) return;
      state.gesture = null;
      // An orphaned script can report nothing, so it must not swallow the click either.
      if (!contextAlive()) {
        disable();
        return;
      }

      if (event.button !== undefined && event.button !== 0) return;
      if (gesture.cancelled || gesture.multi) return;
      // The later clicks of a double or triple click are classified like any other: when
      // they select a word or a paragraph the gesture created a selection, so nothing is
      // reported, but the click is still consumed like every other primary click.
      if (typeof event.pointerId === "number" && event.pointerId !== gesture.pointerId) return;
      if (Date.now() - (gesture.endedAt || gesture.startAt) > 1500) return;

      // The pointer events carry the exact position; the click event that follows them
      // is whole CSS pixels on Chromium, which is the wrong device pixel on a dense
      // screen or under page zoom.
      const x = Number.isFinite(gesture.endX) ? gesture.endX : event.clientX;
      const y = Number.isFinite(gesture.endY) ? gesture.endY : event.clientY;
      const travel = gesture.moved;

      let after = null;
      try {
        after = snapshotSelection(event);
      } catch {
        after = emptySnapshot();
      }
      const created = selectionCreated(gesture.before, after);
      const mode = classifyGesture({
        isClick: true,
        movementPx: travel,
        hadSelection: gesture.before ? !gesture.before.collapsed : false,
        selectionCreated: created,
      });
      // Every click that ends a primary gesture is consumed, including a drag or the
      // click that selected a word: those report nothing, but must not follow a link or
      // reach a page click handler. mousedown/pointerdown stay untouched so a drag can
      // still create a selection.
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
      state.consumedMultiClick = event.detail > 1;

      if (mode === "ignore") return;
      if (mode === "font") handleFontPick(gesture.before, x, y);
      else handlePixelPick(x, y);
    }

    /** The dblclick that follows a consumed second click is consumed with it. */
    function onDoubleClick(event) {
      if (!state.armed || !state.consumedMultiClick || event.isTrusted === false) return;
      state.consumedMultiClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
    }

    function selectionCreated(before, after) {
      if (!after || after.collapsed) return false;
      if (!before || before.collapsed) return true;
      return after.signature !== before.signature;
    }

    function handleFontPick(before, x, y) {
      let report;
      try {
        report = buildFontReport(before);
      } catch {
        report = fallbackReport();
      }
      // The browser may have collapsed the selection on mousedown; restore exactly the
      // ranges (or the input selection) the gesture started with before yielding.
      restoreSelection(before);
      const token = state.token;
      // A click inside the selection can collapse it after the click event (Chromium), so
      // look again once the browser has finished with this click: only when no newer
      // gesture began, and only to undo a collapse, never to replace another selection.
      nextTask(() => {
        if (!state.armed || token !== state.token) return;
        let current = null;
        try {
          current = snapshotSelection(null);
        } catch {
          return;
        }
        if (current.collapsed) restoreSelection(before);
      });

      sendMessage({ type: PICK, kind: "font", report })
        .then((reply) => {
          if (!state.armed || token !== state.token) return;
          if (reply && reply.ok === true && reply.result && reply.result.kind === "font") {
            showConfirmation(x, y, reportPrimary(reply.result.report) || "No visible text selected");
            return;
          }
          if (reply && typeof reply.message === "string" && reply.message) {
            showConfirmation(x, y, reply.message);
          }
        })
        .catch((error) => {
          if (isContextGone(error)) disable();
        });
    }

    function handlePixelPick(x, y) {
      let mapped;
      try {
        mapped = mapPointToTop(x, y);
      } catch {
        mapped = failedMapping();
      }
      const message = {
        type: PICK,
        kind: "pixel",
        point: mapped.point,
        viewport: mapped.viewport,
        dpr: mapped.dpr,
        visualScale: mapped.visualScale,
      };
      // `mapScreenshotPoint` rejects a negative point, so the background turns this into
      // an ErrorResult; the extra field carries the real, user-facing reason.
      if (!mapped.mapped) message.error = mapped.error;

      const token = state.token;
      // The screenshot is taken by the background. A confirmation that was removed at
      // pointerdown (here or in another frame) must have left the screen first.
      afterPaint(() => {
        sendMessage(message)
          .then((reply) => {
            if (!state.armed || token !== state.token) return;
            if (reply && reply.ok === true && reply.result && reply.result.kind === "pixel") {
              const hex = rgbaToHex(reply.result.rgba);
              if (hex) showConfirmation(x, y, hex);
              return;
            }
            if (reply && typeof reply.message === "string" && reply.message) {
              showConfirmation(x, y, reply.message);
            }
          })
          .catch((error) => {
            if (isContextGone(error)) disable();
          });
      });
    }

    /**
     * Runs `callback` as the next task. A message port is used because the browser may
     * hold a timer back for a second in a page it considers idle.
     */
    function nextTask(callback) {
      try {
        const channel = new view.MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          callback();
        };
        channel.port2.postMessage(0);
      } catch {
        try {
          view.setTimeout(callback, 0);
        } catch {
          // Without tasks to schedule, the synchronous work already done is all there is.
        }
      }
    }

    /** Runs `callback` once two frames were produced, or after 120 ms without frames. */
    function afterPaint(callback) {
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        callback();
      };
      try {
        view.requestAnimationFrame(() => {
          try {
            view.requestAnimationFrame(run);
          } catch {
            run();
          }
        });
      } catch {
        // No frame callbacks here; the timer below still runs the callback.
      }
      try {
        view.setTimeout(run, 120);
      } catch {
        run();
      }
    }

    function onKeyDown(event) {
      if (!state.armed) return;
      if (event.key !== "Escape" && event.key !== "Esc") return;
      disable();
      try {
        const sending = runtime && runtime.sendMessage
          ? runtime.sendMessage({ type: PICKER_OFF })
          : null;
        if (sending && typeof sending.catch === "function") sending.catch(() => undefined);
      } catch {
        // The tab may already have been turned off by another frame.
      }
    }

    function sendMessage(message) {
      if (!runtime || typeof runtime.sendMessage !== "function") {
        return Promise.reject(new Error("Rosebutton is not available on this page."));
      }
      let sending;
      try {
        sending = runtime.sendMessage(message);
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.resolve(sending);
    }

    function isContextGone(error) {
      const text = String((error && error.message) || error || "");
      return /context invalidated|extension context|receiving end does not exist|message port closed|could not establish connection/i.test(text);
    }

    /* ---------------- selection snapshot ---------------- */

    function tagOf(element) {
      return String((element && (element.localName || element.nodeName)) || "").toLowerCase();
    }

    function safeRoot(node) {
      if (!node) return null;
      try {
        if (node.nodeType === DOCUMENT_NODE) return node;
        return typeof node.getRootNode === "function" ? node.getRootNode() : null;
      } catch {
        return null;
      }
    }

    /**
     * The shadow root of an element. Extensions may also read closed roots: through
     * `chrome.dom` on Chromium and an element getter on Firefox.
     */
    function shadowOf(element) {
      if (!element || element.nodeType !== ELEMENT_NODE) return null;
      try {
        if (element.shadowRoot) return element.shadowRoot;
      } catch {
        return null;
      }
      try {
        const dom = (chrome && chrome.dom) || (browser && browser.dom) || null;
        if (dom && typeof dom.openOrClosedShadowRoot === "function") {
          return dom.openOrClosedShadowRoot(element) || null;
        }
      } catch {
        // Not an element this API accepts; it has no shadow root to read.
      }
      try {
        return element.openOrClosedShadowRoot || null;
      } catch {
        return null;
      }
    }

    function safeDocumentSelection() {
      try {
        if (typeof view.getSelection === "function") return view.getSelection();
        if (typeof doc.getSelection === "function") return doc.getSelection();
      } catch {
        // A document without a selection API behaves as if nothing is selected.
      }
      return null;
    }

    /** Live ranges of a selection, cloned so later DOM work cannot invalidate them. */
    function rangesOf(selection) {
      const ranges = [];
      if (!selection) return ranges;
      let count = 0;
      try {
        count = selection.rangeCount || 0;
      } catch {
        return ranges;
      }
      for (let index = 0; index < count && index < 64; index += 1) {
        let range = null;
        try {
          range = selection.getRangeAt(index);
        } catch {
          range = null;
        }
        if (!range || range.collapsed) continue;
        try {
          ranges.push(range.cloneRange());
        } catch {
          // A range that cannot be cloned is not usable for a report or a restore.
        }
      }
      return ranges;
    }

    function deepActiveElement() {
      let element = null;
      try {
        element = doc.activeElement;
      } catch {
        element = null;
      }
      for (let depth = 0; element && depth < 32; depth += 1) {
        let nested = null;
        try {
          const root = shadowOf(element);
          nested = root ? root.activeElement : null;
        } catch {
          nested = null;
        }
        if (!nested) break;
        element = nested;
      }
      return element;
    }

    /**
     * A selected input/textarea range. The document Selection API does not describe a
     * selection inside a field, so `selectionStart`/`selectionEnd` are the only source.
     * Only the focused field counts: a field keeps its offsets after losing focus, but
     * nothing is highlighted there any more. Password fields never leave the page.
     */
    function fieldSnapshot(element) {
      if (!element || element.nodeType !== ELEMENT_NODE) return null;
      const tag = tagOf(element);
      if (tag !== "input" && tag !== "textarea") return null;
      if (tag === "input") {
        const type = String(element.type || "").toLowerCase();
        if (type === "password" || type === "hidden") return null;
      }
      let start;
      let end;
      try {
        start = element.selectionStart;
        end = element.selectionEnd;
      } catch {
        return null;
      }
      if (typeof start !== "number" || typeof end !== "number" || start === end) return null;
      if (end < start) {
        const swap = start;
        start = end;
        end = swap;
      }
      let direction = "none";
      try {
        if (element.selectionDirection === "forward" || element.selectionDirection === "backward") {
          direction = element.selectionDirection;
        }
      } catch {
        direction = "none";
      }
      return { element, start, end, direction };
    }

    /**
     * The shadow host a selection boundary sits at. Chromium reports a selection inside
     * a shadow tree retargeted to the light tree, right at the host.
     */
    function hostAt(node, offset) {
      try {
        if (!node) return null;
        if (shadowOf(node)) return node;
        const children = node.childNodes;
        if (!children || typeof offset !== "number") return null;
        for (const index of [offset, offset - 1]) {
          const child = index >= 0 ? children[index] : null;
          if (child && shadowOf(child)) return child;
        }
      } catch {
        // A boundary that cannot be inspected points at no host.
      }
      return null;
    }

    /** Shadow roots the gesture touches or the selection points into. */
    function selectionRoots(selection, event) {
      const roots = shadowRootsForEvent(event);
      let edges = [];
      try {
        edges = [
          [selection.anchorNode, selection.anchorOffset],
          [selection.focusNode, selection.focusOffset],
        ];
      } catch {
        edges = [];
      }
      for (const edge of edges) {
        addRootChain(edge[0], roots);
        const host = hostAt(edge[0], edge[1]);
        if (host) roots.add(shadowOf(host));
      }
      return roots;
    }

    /**
     * The selection as live ranges with shadow trees un-retargeted
     * (`Selection.getComposedRanges`). A range that starts and ends in different trees
     * cannot be a live Range and is left to the retargeted `getRangeAt` path.
     */
    function composedRanges(selection, roots) {
      const ranges = [];
      if (!selection || typeof selection.getComposedRanges !== "function") return ranges;
      let list = null;
      for (let pass = 0; pass < 4; pass += 1) {
        const shadowRoots = Array.from(roots);
        try {
          list = selection.getComposedRanges({ shadowRoots });
        } catch {
          try {
            // The first shipped signature took the roots as rest parameters.
            list = selection.getComposedRanges(...shadowRoots);
          } catch {
            return ranges;
          }
        }
        // A boundary still parked at a host means a nested root was not offered yet.
        let grew = false;
        for (const item of list || []) {
          for (const edge of [[item.startContainer, item.startOffset], [item.endContainer, item.endOffset]]) {
            const host = hostAt(edge[0], edge[1]);
            const root = host ? shadowOf(host) : null;
            if (root && !roots.has(root)) {
              roots.add(root);
              grew = true;
            }
          }
        }
        if (!grew) break;
      }
      for (const item of list || []) {
        if (!item || item.collapsed) continue;
        if (safeRoot(item.startContainer) !== safeRoot(item.endContainer)) continue;
        try {
          const range = doc.createRange();
          range.setStart(item.startContainer, item.startOffset);
          range.setEnd(item.endContainer, item.endOffset);
          if (!range.collapsed) ranges.push(range);
        } catch {
          // A boundary the document cannot address is not usable.
        }
      }
      return ranges;
    }

    /** Shadow roots the gesture touches, outermost last. */
    function shadowRootsForEvent(event) {
      const roots = new Set();
      function add(node) {
        let current = node;
        for (let depth = 0; current && depth < 64; depth += 1) {
          if (current.nodeType === FRAGMENT_NODE && current.host) {
            roots.add(current);
            current = current.host;
            continue;
          }
          let root = null;
          try {
            root = current.getRootNode ? current.getRootNode() : null;
          } catch {
            root = null;
          }
          if (root && root !== current && root.nodeType === FRAGMENT_NODE && root.host) {
            roots.add(root);
            current = root.host;
            continue;
          }
          break;
        }
        const own = shadowOf(node);
        if (own) roots.add(own);
      }
      let path = [];
      try {
        path = event && typeof event.composedPath === "function" ? event.composedPath() : [];
      } catch {
        path = [];
      }
      for (const node of path) add(node);
      add(event && event.target);
      add(deepActiveElement());
      return roots;
    }

    function rangeSignature(ranges) {
      return ranges.map((range) => (
        `${nodeId(range.startContainer)}:${range.startOffset}-${nodeId(range.endContainer)}:${range.endOffset}`
      )).join(",");
    }

    function emptySnapshot() {
      return {
        collapsed: true,
        signature: "none",
        kind: "none",
        ranges: null,
        selection: null,
        backward: false,
        field: null,
      };
    }

    /** True when the selection's anchor is the end of its range (selected backwards). */
    function selectedBackward(selection, range) {
      try {
        if (selection.direction === "backward") return true;
        if (selection.direction === "forward") return false;
        return selection.anchorNode === range.endContainer &&
          selection.anchorOffset === range.endOffset &&
          !(selection.anchorNode === range.startContainer && selection.anchorOffset === range.startOffset);
      } catch {
        return false;
      }
    }

    /**
     * True for a range that is nothing but the focused text control seen from outside.
     * Chromium keeps a field's caret or selection in the control's internal tree and
     * reports it composed as "the one element around it", which selects no page text.
     */
    function wrapsElement(range, element) {
      try {
        if (range.startContainer !== range.endContainer) return false;
        if (range.endOffset !== range.startOffset + 1) return false;
        const wrapped = range.startContainer.childNodes[range.startOffset];
        for (let node = element, depth = 0; node && depth < 64; node = parentElementOf(node), depth += 1) {
          if (node === wrapped) return true;
        }
      } catch {
        // A range that cannot be inspected is kept as it is.
      }
      return false;
    }

    /**
     * Captures the selection the user can see: the focused field's selection, else the
     * document selection with shadow trees resolved. The signature is compared at click
     * time to tell a click from a selection the gesture itself created.
     */
    function snapshotSelection(event) {
      let field = null;
      let control = null;
      try {
        const active = deepActiveElement();
        field = fieldSnapshot(active);
        const tag = tagOf(active);
        if (tag === "input" || tag === "textarea") control = active;
      } catch {
        field = null;
      }
      if (field) {
        return {
          collapsed: false,
          signature: `field:${nodeId(field.element)}:${field.start}-${field.end}`,
          kind: "field",
          ranges: null,
          selection: null,
          backward: false,
          field,
        };
      }

      const selection = safeDocumentSelection();
      if (!selection) return emptySnapshot();
      const roots = selectionRoots(selection, event);
      let owner = selection;
      let ranges = composedRanges(selection, roots);
      if (control) ranges = ranges.filter((range) => !wrapsElement(range, control));
      if (ranges.length === 0) ranges = rangesOf(selection);
      if (control) ranges = ranges.filter((range) => !wrapsElement(range, control));
      if (ranges.length === 0) {
        // Chromium without getComposedRanges: a shadow root answers for its own tree.
        for (const root of roots) {
          let nested = null;
          try {
            nested = typeof root.getSelection === "function" ? root.getSelection() : null;
          } catch {
            nested = null;
          }
          const found = rangesOf(nested);
          if (found.length) {
            ranges = found;
            owner = nested;
            break;
          }
        }
      }
      if (ranges.length === 0) return emptySnapshot();
      return {
        collapsed: false,
        signature: `ranges:${rangeSignature(ranges)}`,
        kind: "ranges",
        ranges,
        selection: owner,
        backward: ranges.length === 1 && selectedBackward(owner, ranges[0]),
        field: null,
      };
    }

    /**
     * Puts back the selection the gesture started with. Ranges are clones, so they
     * survive the browser collapsing the selection during mousedown. A field gets its
     * focus back as well: without it the restored range would not be visible.
     */
    function restoreSelection(snapshot) {
      if (!snapshot || snapshot.collapsed) return;
      try {
        if (snapshot.kind === "field" && snapshot.field) {
          const field = snapshot.field;
          const element = field.element;
          if (!element || element.isConnected === false) return;
          if (typeof element.setSelectionRange !== "function") return;
          let length = field.end;
          try {
            if (typeof element.value === "string") length = element.value.length;
          } catch {
            length = field.end;
          }
          const start = Math.min(field.start, length);
          const end = Math.min(field.end, length);
          if (end <= start) return;
          if (deepActiveElement() !== element && typeof element.focus === "function") {
            try {
              element.focus({ preventScroll: true });
            } catch {
              // A field that refuses focus still gets its range back.
            }
          }
          element.setSelectionRange(start, end, field.direction);
          return;
        }
        const selection = snapshot.selection;
        if (!selection || !snapshot.ranges || snapshot.ranges.length === 0) return;
        if (snapshot.ranges.length === 1 && typeof selection.setBaseAndExtent === "function") {
          // One call keeps the direction and works for a range inside a shadow tree.
          // Emptying first makes this a new selection even when the old one is still
          // there: Chromium then drops its pending "collapse to the click" for it.
          const range = snapshot.ranges[0];
          try {
            selection.removeAllRanges();
            if (snapshot.backward) {
              selection.setBaseAndExtent(
                range.endContainer, range.endOffset, range.startContainer, range.startOffset,
              );
            } else {
              selection.setBaseAndExtent(
                range.startContainer, range.startOffset, range.endContainer, range.endOffset,
              );
            }
            return;
          } catch {
            // Fall through to the range-by-range form.
          }
        }
        selection.removeAllRanges();
        for (const range of snapshot.ranges) {
          try {
            selection.addRange(range);
          } catch {
            // The selected nodes may have been replaced by the click's page handler.
          }
        }
      } catch {
        // Losing a selection is preferable to breaking the page's click handling.
      }
    }

    /* ---------------- visibility, text walk, computed style ---------------- */

    function styleOf(element, walkState) {
      if (!element || element.nodeType !== ELEMENT_NODE) return null;
      if (walkState.styles.has(element)) return walkState.styles.get(element);
      let style = null;
      try {
        const view = element.ownerDocument ? element.ownerDocument.defaultView : null;
        if (view && typeof view.getComputedStyle === "function") style = view.getComputedStyle(element);
      } catch {
        style = null;
      }
      walkState.styles.set(element, style);
      return style;
    }

    function parentElementOf(element) {
      if (!element) return null;
      if (element.parentElement) return element.parentElement;
      const parentNode = element.parentNode;
      if (parentNode && parentNode.nodeType === ELEMENT_NODE) return parentNode;
      const root = safeRoot(element);
      return root && root.host && root.host.nodeType === ELEMENT_NODE ? root.host : null;
    }

    function elementForText(node) {
      const parent = node.parentElement;
      if (parent) return parent;
      const parentNode = node.parentNode;
      if (parentNode && parentNode.nodeType === ELEMENT_NODE) return parentNode;
      const root = safeRoot(node);
      return root && root.host && root.host.nodeType === ELEMENT_NODE ? root.host : null;
    }

    function describeElement(element) {
      if (!element || element.nodeType !== ELEMENT_NODE) return "unknown";
      let description = tagOf(element) || "element";
      let id = "";
      try {
        id = String(element.id || "");
      } catch {
        id = "";
      }
      if (id) description += `#${id.slice(0, 40)}`;
      let className = "";
      try {
        className = typeof element.className === "string"
          ? element.className
          : String(element.getAttribute("class") || "");
      } catch {
        className = "";
      }
      const classes = className.split(/\s+/).filter(Boolean).slice(0, 4);
      for (const name of classes) description += `.${name.slice(0, 32)}`;
      return description.slice(0, 96);
    }

    function layoutBox(element, walkState) {
      let node = element;
      for (let depth = 0; node && depth < 64; depth += 1) {
        const style = styleOf(node, walkState);
        if (style && style.display !== "contents") return node;
        node = parentElementOf(node);
      }
      return element;
    }

    function isClipped(style) {
      if (!style) return false;
      const clip = typeof style.clip === "string" ? style.clip.trim() : "";
      if (/^rect\(\s*0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?\s*\)$/i.test(clip)) {
        return true;
      }
      const clipPath = typeof style.clipPath === "string" ? style.clipPath.replace(/\s+/g, "") : "";
      return clipPath === "inset(50%)";
    }

    /**
     * Hidden text never reaches a report. `display:none`, an ancestor's opacity 0 and
     * `content-visibility:hidden` cannot be overridden by a descendant, so they prune a
     * whole subtree; visibility is checked on the text's own box because a descendant
     * may reset it to visible.
     */
    function subtreeUnrenderable(element, walkState) {
      if (!element || element.nodeType !== ELEMENT_NODE) return false;
      if (walkState.blocked.has(element)) return walkState.blocked.get(element);
      let blocked = false;
      let node = element;
      for (let depth = 0; node && depth < 64; node = parentElementOf(node), depth += 1) {
        if (node.nodeType !== ELEMENT_NODE) continue;
        const tag = tagOf(node);
        if (HIDDEN_TAGS.has(tag)) {
          blocked = true;
          break;
        }
        try {
          if (typeof node.hasAttribute === "function" && node.hasAttribute("hidden")) {
            blocked = true;
            break;
          }
        } catch {
          // A cross-realm node without attributes cannot hide text this way.
        }
        const style = styleOf(node, walkState);
        if (!style) continue;
        if (style.display === "none") {
          blocked = true;
          break;
        }
        if (style.display === "contents") continue;
        const opacity = Number.parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity <= 0) {
          blocked = true;
          break;
        }
        if (style.contentVisibility === "hidden") {
          blocked = true;
          break;
        }
        // The classic visually-hidden technique: a normal box parked far outside the
        // viewport. Its text is selectable but never painted.
        if (style.position === "absolute" || style.position === "fixed") {
          const offsetLeft = Number.parseFloat(style.left);
          const offsetTop = Number.parseFloat(style.top);
          if (
            (Number.isFinite(offsetLeft) && offsetLeft <= -1000) ||
            (Number.isFinite(offsetTop) && offsetTop <= -1000)
          ) {
            blocked = true;
            break;
          }
        }
      }
      walkState.blocked.set(element, blocked);
      return blocked;
    }

    function isHiddenElement(element, walkState) {
      if (!element || element.nodeType !== ELEMENT_NODE) return false;
      if (walkState.hidden.has(element)) return walkState.hidden.get(element);
      let hidden = subtreeUnrenderable(element, walkState);
      if (!hidden) {
        const style = styleOf(element, walkState);
        if (style) {
          if (style.visibility === "hidden" || style.visibility === "collapse") hidden = true;
          if (!hidden) {
            const fontSize = Number.parseFloat(style.fontSize);
            if (Number.isFinite(fontSize) && fontSize === 0) hidden = true;
          }
          if (!hidden && isClipped(style)) hidden = true;
        }
      }
      if (!hidden) {
        const box = layoutBox(element, walkState);
        if (box && typeof box.checkVisibility === "function") {
          let visible = null;
          try {
            visible = box.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
              contentVisibilityAuto: true,
            });
          } catch {
            try {
              visible = box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
            } catch {
              visible = null;
            }
          }
          if (visible === false) hidden = true;
        }
      }
      walkState.hidden.set(element, hidden);
      return hidden;
    }

    function nodeIntersects(node, range) {
      try {
        if (!range || typeof range.intersectsNode !== "function") return true;
        return range.intersectsNode(node);
      } catch {
        // A node from another tree cannot be compared; the caller only reaches such
        // nodes through a shadow host that already intersects.
        return true;
      }
    }

    function walkRange(range, walkState) {
      const rangeRoot = safeRoot(range.startContainer);
      if (rangeRoot && rangeRoot.nodeType === FRAGMENT_NODE && rangeRoot.host) {
        walkState.shadowRoots.add(rangeRoot);
      }
      walkRangeNode(range.commonAncestorContainer, range, false, walkState);
    }

    /**
     * Depth-first walk of the range's tree. Shadow roots are entered through their open
     * host; text in them is measured with the host in the range. Nodes outside the
     * range are pruned with `Range.intersectsNode` (safe on nodes of the same tree).
     */
    function walkRangeNode(node, range, foreign, walkState) {
      if (!node || walkState.truncated) return;
      const type = node.nodeType;
      if (type === TEXT_NODE) {
        if (!foreign && !nodeIntersects(node, range)) return;
        visitText(node, range, foreign, walkState);
        return;
      }
      if (type !== ELEMENT_NODE && type !== DOCUMENT_NODE && type !== FRAGMENT_NODE) return;
      if (type === ELEMENT_NODE) {
        if (!foreign && !nodeIntersects(node, range)) return;
        if (subtreeUnrenderable(node, walkState)) return;
      }
      walkState.elements += 1;
      if (walkState.elements > ELEMENT_BUDGET) {
        walkState.truncated = true;
        return;
      }
      for (let child = node.firstChild; child; child = child.nextSibling) {
        walkRangeNode(child, range, foreign, walkState);
        if (walkState.truncated) return;
      }
      const shadow = type === ELEMENT_NODE ? shadowOf(node) : null;
      if (shadow) {
        walkState.shadowRoots.add(shadow);
        for (let child = shadow.firstChild; child; child = child.nextSibling) {
          walkRangeNode(child, range, true, walkState);
          if (walkState.truncated) return;
        }
      }
    }

    function visitText(node, range, foreign, walkState) {
      walkState.textNodes += 1;
      if (walkState.textNodes > CAPS.textNodes) {
        walkState.truncated = true;
        return;
      }
      const value = node.nodeValue;
      if (!value) return;
      const parent = elementForText(node);
      if (!parent) return;
      const parentTag = tagOf(parent);
      // A textarea's text child is its default value, not what the field shows.
      if (parentTag === "textarea" || HIDDEN_TAGS.has(parentTag)) return;
      if (isHiddenElement(parent, walkState)) return;

      let from = 0;
      let to = value.length;
      if (!foreign) {
        if (node === range.startContainer) from = Math.max(0, Math.min(range.startOffset, value.length));
        if (node === range.endContainer) to = Math.min(value.length, Math.max(range.endOffset, 0));
        if (to <= from) return;
      }
      const remaining = CAPS.chars - walkState.chars;
      if (remaining <= 0) {
        walkState.truncated = true;
        return;
      }
      // Copy at most enough UTF-16 units for the remaining code points; a selected
      // 1 MB text node must not be copied whole just to keep its first 20k chars.
      const span = to - from;
      const takeUnits = Math.min(span, remaining * 2 + 2);
      let text = value.slice(from, from + takeUnits);
      if (!text) return;
      const limited = takeCodePoints(text, remaining);
      if (limited.length < text.length || takeUnits < span) {
        walkState.truncated = true;
        text = limited;
      }
      if (!text) return;
      const used = countCodePoints(text);
      if (used <= 0) return;
      walkState.chars += used;

      const style = styleOf(parent, walkState);
      walkState.pieces.push({
        text,
        element: describeElement(parent),
        parentFontSizePx: parentFontSize(parent, style, walkState),
        computed: computedFont(style),
      });
    }

    function computedFont(style) {
      const computed = {};
      if (!style) return computed;
      for (const field of FONT_FIELDS) {
        let value;
        try {
          value = style[field];
        } catch {
          value = undefined;
        }
        if (typeof value === "string" && value !== "") computed[field] = value;
      }
      return computed;
    }

    function parentFontSize(element, style, walkState) {
      const parent = parentElementOf(element);
      if (parent) {
        const parentStyle = styleOf(parent, walkState);
        const size = parentStyle ? Number.parseFloat(parentStyle.fontSize) : Number.NaN;
        if (Number.isFinite(size)) return size;
      }
      const own = style ? Number.parseFloat(style.fontSize) : Number.NaN;
      return Number.isFinite(own) ? own : 16;
    }

    function addRootChain(node, roots) {
      let current = node;
      for (let depth = 0; current && depth < 64; depth += 1) {
        const root = current.nodeType === FRAGMENT_NODE ? current : safeRoot(current);
        if (root && root.nodeType === FRAGMENT_NODE && root.host) {
          roots.add(root);
          current = root.host;
        } else {
          break;
        }
      }
    }

    /* ---------------- FontReport ---------------- */

    function addFieldPiece(field, walkState) {
      const element = field.element;
      if (!element || element.nodeType !== ELEMENT_NODE || element.isConnected === false) return;
      if (isHiddenElement(element, walkState)) return;
      let value = "";
      try {
        if (typeof element.value === "string") value = element.value;
      } catch {
        value = "";
      }
      const start = Math.max(0, Math.min(field.start, value.length));
      const end = Math.max(start, Math.min(field.end, value.length));
      if (end <= start) return;
      const span = end - start;
      const takeUnits = Math.min(span, CAPS.chars * 2 + 2);
      let text = value.slice(start, start + takeUnits);
      if (!text) return;
      const limited = takeCodePoints(text, CAPS.chars);
      if (limited.length < text.length || takeUnits < span) {
        walkState.truncated = true;
        text = limited;
      }
      const style = styleOf(element, walkState);
      walkState.pieces.push({
        text,
        element: describeElement(element),
        parentFontSizePx: parentFontSize(element, style, walkState),
        computed: computedFont(style),
      });
    }

    function rootFontSize() {
      try {
        const element = doc.documentElement;
        if (!element) return 16;
        const style = typeof view.getComputedStyle === "function"
          ? view.getComputedStyle(element)
          : null;
        const size = style ? Number.parseFloat(style.fontSize) : Number.NaN;
        return Number.isFinite(size) ? size : 16;
      } catch {
        return 16;
      }
    }

    function viewportSize() {
      const width = Number(view.innerWidth);
      const height = Number(view.innerHeight);
      return {
        width: Number.isFinite(width) && width >= 0 ? width : 0,
        height: Number.isFinite(height) && height >= 0 ? height : 0,
      };
    }

    function fallbackReport() {
      return {
        text: "",
        chars: 0,
        truncated: false,
        root: { fontSizePx: rootFontSize() },
        viewport: viewportSize(),
        runs: [],
        notes: ["Rosebutton could not read the selected text."],
      };
    }

    function buildFontReport(snapshot) {
      const walkState = {
        pieces: [],
        textNodes: 0,
        chars: 0,
        elements: 0,
        truncated: false,
        shadowRoots: new Set(),
        styles: new Map(),
        hidden: new Map(),
        blocked: new Map(),
      };

      if (snapshot && snapshot.kind === "field" && snapshot.field) {
        addFieldPiece(snapshot.field, walkState);
      } else if (snapshot && snapshot.ranges && snapshot.ranges.length) {
        for (const range of snapshot.ranges) {
          if (walkState.truncated) break;
          try {
            walkRange(range, walkState);
          } catch {
            walkState.truncated = true;
          }
        }
      }

      if (snapshot && snapshot.ranges) {
        for (const range of snapshot.ranges) {
          addRootChain(range.startContainer, walkState.shadowRoots);
          addRootChain(range.endContainer, walkState.shadowRoots);
        }
      }
      if (snapshot && snapshot.field) addRootChain(snapshot.field.element, walkState.shadowRoots);

      const grouped = groupFontRuns(walkState.pieces, CAPS);
      const truncated = walkState.truncated || grouped.truncated;
      const faceData = collectFontFaces(walkState);
      const probe = probeContext();
      const runs = grouped.runs.map((run) => {
        let rendered;
        try {
          rendered = resolveRendered({
            stack: parseFontStack(run.computed ? run.computed.fontFamily : ""),
            text: typeof run.text === "string" ? run.text : run.sample,
            faces: faceData.faces,
            available: (family, text) => fontAvailable(probe, family, text),
            matched: (family, text) => facesLoadedFor(run.computed, family, text),
          });
        } catch {
          rendered = {
            family: null,
            method: "unknown",
            note: "Rosebutton could not check which font this text uses.",
          };
        }
        const wanted = rendered.family ? normalizeFamily(rendered.family) : "";
        const faces = wanted
          ? faceData.faces.filter((face) => normalizeFamily(face.family) === wanted)
          : [];
        return {
          chars: run.chars,
          sample: run.sample,
          element: {
            description: run.element && run.element.description
              ? run.element.description
              : "unknown",
          },
          parentFontSizePx: run.parentFontSizePx,
          computed: run.computed || {},
          rendered,
          faces,
        };
      });

      const notes = faceData.notes.slice();
      if (runs.length === 0) notes.push("The selection has no visible text.");
      if (truncated) {
        notes.push("The selection is large, so the report covers only its first part.");
      }
      return {
        text: grouped.text,
        chars: grouped.chars,
        truncated,
        root: { fontSizePx: rootFontSize() },
        viewport: viewportSize(),
        runs,
        notes,
      };
    }

    /* ---------------- @font-face data ---------------- */

    function normalizeKeyword(value, fallback) {
      const text = typeof value === "string" ? value.trim() : "";
      return text ? text.toLowerCase() : fallback;
    }

    function normalizeDescriptor(value) {
      return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    }

    function normalizeFaceWeight(value) {
      const text = normalizeKeyword(value, "");
      if (!text) return "400";
      if (text === "normal") return "400";
      if (text === "bold") return "700";
      return text;
    }

    /** Canonical descriptor form, with the CSS default range elided. */
    function canonicalUnicodeRange(value) {
      const ranges = parseUnicodeRange(value);
      if (ranges.length === 0) return "";
      const sorted = ranges.slice().sort((left, right) => left[0] - right[0] || left[1] - right[1]);
      if (sorted.length === 1 && sorted[0][0] === 0 && sorted[0][1] === 0x10ffff) return "";
      return sorted
        .map((range) => `U+${range[0].toString(16).toUpperCase()}-${range[1].toString(16).toUpperCase()}`)
        .join(",");
    }

    function cleanFaceInfo(raw) {
      if (!raw) return null;
      const family = cleanFamilyName(raw.family);
      if (!family) return null;
      const face = {
        family,
        style: normalizeKeyword(raw.style, "normal"),
        weight: normalizeFaceWeight(raw.weight),
        stretch: normalizeKeyword(raw.stretch, "normal"),
      };
      const unicodeRange = canonicalUnicodeRange(raw.unicodeRange);
      if (unicodeRange) face.unicodeRange = unicodeRange;
      const display = normalizeKeyword(raw.display, "");
      if (display && display !== "auto") face.display = display;
      const featureSettings = normalizeDescriptor(raw.featureSettings);
      if (featureSettings && featureSettings !== "normal") face.featureSettings = featureSettings;
      const variationSettings = normalizeDescriptor(raw.variationSettings);
      if (variationSettings && variationSettings !== "normal") {
        face.variationSettings = variationSettings;
      }
      if (
        raw.status === "unloaded" || raw.status === "loading" ||
        raw.status === "loaded" || raw.status === "error"
      ) {
        face.status = raw.status;
      }
      const src = normalizeDescriptor(raw.src);
      if (src) face.src = src;
      if (typeof raw.sheet === "string" && raw.sheet) face.sheet = raw.sheet;
      return face;
    }

    function faceKey(face) {
      return [
        normalizeFamily(face.family),
        face.style,
        face.weight,
        face.stretch,
        face.unicodeRange || "",
      ].join("\u0000");
    }

    function resolveCssUrls(src, base) {
      const text = typeof src === "string" ? src : "";
      if (!text) return "";
      return text.replace(
        /url\(\s*(?:(["'])(.*?)\1|([^)]*))\s*\)/gi,
        (match, quote, quoted, bare) => {
          const raw = String(quoted !== undefined ? quoted : bare || "").trim();
          if (!raw) return match;
          try {
            return `url("${new URL(raw, base).href}")`;
          } catch {
            return match;
          }
        },
      );
    }

    function readStyleValue(style, property) {
      try {
        return style.getPropertyValue(property) || "";
      } catch {
        return "";
      }
    }

    /**
     * Collects @font-face data from `document.fonts` and every readable stylesheet
     * (including @import and adopted stylesheets of the shadow roots the selection
     * touches). A cross-origin sheet is recorded as a note, never fetched.
     */
    function collectFontFaces(walkState) {
      const faces = [];
      const index = new Map();
      const notes = [];
      const noteKeys = new Set();
      const ruleState = { sheets: new Set(), rules: 0, capped: false };

      function note(text) {
        const clean = normalizeDescriptor(text);
        if (!clean) return;
        const capped = clean.length > 200 ? `${clean.slice(0, 197)}...` : clean;
        if (noteKeys.has(capped)) return;
        noteKeys.add(capped);
        if (notes.length < 10) notes.push(capped);
      }

      function add(raw) {
        const face = cleanFaceInfo(raw);
        if (!face) return;
        const key = faceKey(face);
        const existing = index.get(key);
        if (!existing) {
          index.set(key, face);
          faces.push(face);
          return;
        }
        if (!existing.src && face.src) existing.src = face.src;
        if (!existing.sheet && face.sheet) existing.sheet = face.sheet;
        if (!existing.status && face.status) existing.status = face.status;
        for (const field of ["unicodeRange", "display", "featureSettings", "variationSettings"]) {
          if (existing[field] === undefined && face[field] !== undefined) existing[field] = face[field];
        }
      }

      function isFontFaceRule(rule) {
        try {
          if (typeof CSSFontFaceRule !== "undefined" && rule instanceof CSSFontFaceRule) return true;
        } catch {
          // Fall through to the numeric rule type.
        }
        try {
          return rule.type === 5 && rule.style && typeof rule.style.getPropertyValue === "function";
        } catch {
          return false;
        }
      }

      function addCssFace(rule, sheetLabel, baseHref) {
        let style = null;
        try {
          style = rule.style;
        } catch {
          style = null;
        }
        if (!style) return;
        const family = cleanFamilyName(readStyleValue(style, "font-family"));
        if (!family) return;
        const src = resolveCssUrls(
          readStyleValue(style, "src"),
          baseHref || (doc.baseURI || ""),
        );
        add({
          family,
          style: readStyleValue(style, "font-style") || "normal",
          weight: readStyleValue(style, "font-weight") || "normal",
          stretch: readStyleValue(style, "font-stretch") || "normal",
          unicodeRange: readStyleValue(style, "unicode-range"),
          display: readStyleValue(style, "font-display"),
          featureSettings: readStyleValue(style, "font-feature-settings"),
          variationSettings: readStyleValue(style, "font-variation-settings"),
          src,
          sheet: sheetLabel,
        });
      }

      function walkRules(rules, baseHref, sheetLabel, depth) {
        if (!rules || depth > 8) return;
        let length = 0;
        try {
          length = rules.length || 0;
        } catch {
          return;
        }
        for (let position = 0; position < length; position += 1) {
          ruleState.rules += 1;
          if (ruleState.rules > 20000) {
            if (!ruleState.capped) {
              ruleState.capped = true;
              note("The page has many style rules, so only the first ones were read.");
            }
            return;
          }
          let rule = null;
          try {
            rule = rules[position];
          } catch {
            rule = null;
          }
          if (!rule) continue;
          if (isFontFaceRule(rule)) {
            addCssFace(rule, sheetLabel, baseHref);
            continue;
          }
          let imported = null;
          try {
            imported = rule.styleSheet || null;
          } catch {
            imported = null;
          }
          if (imported) {
            walkSheet(imported, depth + 1);
            continue;
          }
          let importHref = "";
          try {
            importHref = typeof rule.href === "string" ? rule.href : "";
          } catch {
            importHref = "";
          }
          if (importHref) {
            note(`Could not read the imported stylesheet ${importHref}; its @font-face rules are unknown.`);
            continue;
          }
          let nested = null;
          try {
            nested = rule.cssRules || null;
          } catch {
            nested = null;
          }
          if (nested && nested.length) walkRules(nested, baseHref, sheetLabel, depth + 1);
        }
      }

      function walkSheet(sheet, depth) {
        if (!sheet || depth > 8 || ruleState.sheets.has(sheet)) return;
        ruleState.sheets.add(sheet);
        let href = "";
        try {
          href = typeof sheet.href === "string" ? sheet.href : "";
        } catch {
          href = "";
        }
        let rules = null;
        try {
          rules = sheet.cssRules;
        } catch {
          rules = null;
        }
        if (!rules) {
          if (href) {
            note(`Could not read ${href} because it is cross-origin, so @font-face rules in it are unknown.`);
          }
          return;
        }
        walkRules(rules, href || (doc.baseURI || ""), href || "inline", depth);
      }

      function walkAdopted(list, depth) {
        if (!list) return;
        let length = 0;
        try {
          length = list.length || 0;
        } catch {
          return;
        }
        for (let position = 0; position < length; position += 1) {
          let sheet = null;
          try {
            sheet = list[position];
          } catch {
            sheet = null;
          }
          if (sheet) walkSheet(sheet, depth);
        }
      }

      try {
        const sheets = doc.styleSheets;
        if (sheets) walkAdopted(sheets, 0);
      } catch {
        // A document without a stylesheet list has nothing to add.
      }
      for (const root of walkState.shadowRoots) {
        try {
          if (root.styleSheets) walkAdopted(root.styleSheets, 0);
        } catch {
          // A closed or detached shadow root exposes no style sheets.
        }
      }
      try {
        walkAdopted(doc.adoptedStyleSheets, 0);
      } catch {
        // Constructed stylesheets are unavailable in older engines.
      }
      for (const root of walkState.shadowRoots) {
        try {
          walkAdopted(root.adoptedStyleSheets, 0);
        } catch {
          // Ignore roots without adopted sheets.
        }
      }

      function addFontFace(face) {
        try {
          add({
            family: face.family,
            style: face.style,
            weight: face.weight,
            stretch: face.stretch,
            unicodeRange: face.unicodeRange,
            display: face.display,
            featureSettings: face.featureSettings,
            variationSettings: face.variationSettings,
            status: face.status,
          });
        } catch {
          // A FontFace whose descriptors cannot be read is omitted.
        }
      }

      let fontSet = null;
      try {
        fontSet = doc.fonts || null;
      } catch {
        fontSet = null;
      }
      if (fontSet) {
        let iterated = false;
        try {
          if (typeof fontSet[Symbol.iterator] === "function") {
            for (const face of fontSet) addFontFace(face);
            iterated = true;
          }
        } catch {
          iterated = false;
        }
        if (!iterated && typeof fontSet.forEach === "function") {
          try {
            fontSet.forEach(addFontFace);
          } catch {
            note("Could not read the browser's loaded fonts.");
          }
        }
      }

      return { faces, notes };
    }

    /* ---------------- local font measurement ---------------- */

    function probeContext() {
      if (state.probe !== undefined) return state.probe;
      let context = null;
      try {
        const canvas = doc.createElement("canvas");
        canvas.width = 8;
        canvas.height = 8;
        context = canvas.getContext("2d");
      } catch {
        context = null;
      }
      state.probe = context ? { context, cache: new Map() } : null;
      return state.probe;
    }

    /** True when [sample] measures differently with the family and with both baselines. */
    function measuresDiffer(probe, family, sample) {
      const name = String(family).replace(/["\\\r\n]/g, "");
      if (!name || !sample) return false;
      try {
        const context = probe.context;
        context.font = "48px monospace";
        const mono = context.measureText(sample).width;
        context.font = `48px "${name}", monospace`;
        const candidateMono = context.measureText(sample).width;
        context.font = "48px serif";
        const serif = context.measureText(sample).width;
        context.font = `48px "${name}", serif`;
        const candidateSerif = context.measureText(sample).width;
        return Math.abs(candidateMono - mono) > 0.01
          || Math.abs(candidateSerif - serif) > 0.01;
      } catch {
        return false;
      }
    }

    /**
     * A local family renders the text when the text itself measures differently with
     * the family than with *two* generic baselines; a missing family, or one without
     * glyphs for this text, falls back to each baseline exactly. White space alone says
     * nothing, so a fixed probe stands in for it. The caller only asks for families the
     * page does not declare with @font-face, so measuring never starts a font download.
     */
    function fontAvailable(probe, family, text) {
      if (!probe || !family) return false;
      const sample = takeCodePoints(String(text || "").replace(/\s+/g, " ").trim(), 64);
      if (sample) return measuresDiffer(probe, family, sample);
      const key = String(family).toLowerCase();
      let fixed = probe.cache.get(key);
      if (fixed === undefined) {
        fixed = measuresDiffer(probe, family, MEASURE_TEXT);
        probe.cache.set(key, fixed);
      }
      return fixed;
    }

    /**
     * The browser's own answer to "are the faces this text needs from this family
     * loaded": `document.fonts.check` runs CSS font matching for the run's weight and
     * style and never starts a download. Undefined when the browser cannot say.
     */
    function facesLoadedFor(computed, family, text) {
      let fonts = null;
      try {
        fonts = doc.fonts || null;
      } catch {
        return undefined;
      }
      if (!fonts || typeof fonts.check !== "function") return undefined;
      const name = String(family).replace(/["\\\r\n]/g, "");
      if (!name) return undefined;
      const source = computed && typeof computed === "object" ? computed : {};
      const style = /^(?:italic|oblique)/.test(source.fontStyle || "") ? "italic " : "";
      const weight = /^\d+(?:\.\d+)?$/.test(source.fontWeight || "") ? `${source.fontWeight} ` : "";
      const sample = takeCodePoints(String(text || "").replace(/\s+/g, ""), 512);
      try {
        return fonts.check(`${style}${weight}16px "${name}"`, sample || " ") === true;
      } catch {
        return undefined;
      }
    }

    /* ---------------- top-viewport mapping ---------------- */

    /**
     * A rotated, skewed, mirrored or 3D-transformed frame (or ancestor of it) cannot be
     * mapped through its bounding box; only translation and positive scaling can.
     */
    function frameDistorted(frame) {
      let node = frame;
      for (let depth = 0; node && depth < 256; depth += 1) {
        let style = null;
        try {
          const owner = node.ownerDocument ? node.ownerDocument.defaultView : null;
          style = owner && typeof owner.getComputedStyle === "function"
            ? owner.getComputedStyle(node)
            : null;
        } catch {
          style = null;
        }
        if (style) {
          const transform = typeof style.transform === "string" ? style.transform : "";
          if (transform && transform !== "none") {
            const match = /^matrix\(([^)]+)\)$/.exec(transform);
            if (!match) return true;
            const m = match[1].split(",").map(Number);
            if (
              m.length !== 6 ||
              !(Math.abs(m[1]) < 1e-6) || !(Math.abs(m[2]) < 1e-6) ||
              !(m[0] > 0) || !(m[3] > 0)
            ) {
              return true;
            }
          }
          const rotate = typeof style.rotate === "string" ? style.rotate : "";
          if (rotate && rotate !== "none" && !/^0(?:deg|rad|grad|turn)?$/.test(rotate)) return true;
          const scale = typeof style.scale === "string" ? style.scale : "";
          if (scale.includes("-")) return true;
        }
        node = parentElementOf(node);
      }
      return false;
    }

    function failedMapping() {
      const size = viewportSize();
      const dpr = Number(view.devicePixelRatio);
      return {
        mapped: false,
        error: "This click is inside a frame Rosebutton cannot reach, so it cannot be mapped to the page.",
        point: { x: -1, y: -1 },
        viewport: {
          width: size.width > 0 ? size.width : 1,
          height: size.height > 0 ? size.height : 1,
        },
        dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : 1,
        visualScale: 1,
      };
    }

    /**
     * Walks `frameElement` ancestors and composes the frame rectangles into top-level
     * layout-viewport CSS px. A frame whose parent is cross-origin yields null
     * `frameElement`; that click is reported with a negative point plus `error`, which
     * the background turns into an ErrorResult instead of sampling a wrong pixel.
     */
    function mapPointToTop(x, y) {
      let px = Number.isFinite(x) ? x : 0;
      let py = Number.isFinite(y) ? y : 0;
      let win = view;
      let error = "";
      let depth = 0;

      while (depth < 32) {
        let parent = null;
        let parentReadable = true;
        try {
          parent = win.parent;
        } catch {
          parent = null;
          parentReadable = false;
        }
        if (!parentReadable || !parent) {
          error = "This click is in a frame Rosebutton cannot reach, so it cannot be mapped to the page.";
          break;
        }
        if (parent === win) break;
        let frame = null;
        try {
          frame = win.frameElement;
        } catch {
          frame = null;
        }
        if (!frame || typeof frame.getBoundingClientRect !== "function") {
          error = "This click is in a frame that belongs to another site, so Rosebutton cannot map it to the page.";
          break;
        }
        let rect = null;
        try {
          rect = frame.getBoundingClientRect();
        } catch {
          rect = null;
        }
        if (!rect) {
          error = "This click is in a frame Rosebutton cannot measure, so it cannot be mapped to the page.";
          break;
        }
        if (frameDistorted(frame)) {
          error = "This click is in a rotated or skewed frame, so Rosebutton cannot map it to the page.";
          break;
        }
        // The frame's viewport is its content box. Its size in the parent, including
        // borders and padding, is scaled by any CSS transform on the frame element; the
        // scale is exact even when layout widths are fractional (offsetWidth is rounded).
        let borderX = Number(frame.clientLeft);
        let borderY = Number(frame.clientTop);
        if (!Number.isFinite(borderX)) borderX = 0;
        if (!Number.isFinite(borderY)) borderY = 0;
        let padLeft = 0;
        let padTop = 0;
        let padRight = 0;
        let padBottom = 0;
        let borderRight = 0;
        let borderBottom = 0;
        let styleKnown = false;
        try {
          const frameView = frame.ownerDocument ? frame.ownerDocument.defaultView : null;
          const frameStyle = frameView && typeof frameView.getComputedStyle === "function"
            ? frameView.getComputedStyle(frame)
            : null;
          if (frameStyle) {
            padLeft = Number.parseFloat(frameStyle.paddingLeft) || 0;
            padTop = Number.parseFloat(frameStyle.paddingTop) || 0;
            padRight = Number.parseFloat(frameStyle.paddingRight) || 0;
            padBottom = Number.parseFloat(frameStyle.paddingBottom) || 0;
            borderX = Number.parseFloat(frameStyle.borderLeftWidth) || 0;
            borderY = Number.parseFloat(frameStyle.borderTopWidth) || 0;
            borderRight = Number.parseFloat(frameStyle.borderRightWidth) || 0;
            borderBottom = Number.parseFloat(frameStyle.borderBottomWidth) || 0;
            styleKnown = true;
          }
        } catch {
          styleKnown = false;
        }
        let childWidth = 0;
        let childHeight = 0;
        try {
          childWidth = Number(win.innerWidth);
          childHeight = Number(win.innerHeight);
        } catch {
          childWidth = 0;
          childHeight = 0;
        }
        // Without computed styles, fall back to the rounded layout box: a small error is
        // still better than no scale at all, and offsetWidth is the untransformed size.
        const layoutWidth = styleKnown
          ? childWidth + borderX + borderRight + padLeft + padRight
          : Number(frame.offsetWidth);
        const layoutHeight = styleKnown
          ? childHeight + borderY + borderBottom + padTop + padBottom
          : Number(frame.offsetHeight);
        const scaleX = layoutWidth > 0 && Number.isFinite(rect.width)
          ? rect.width / layoutWidth
          : 1;
        const scaleY = layoutHeight > 0 && Number.isFinite(rect.height)
          ? rect.height / layoutHeight
          : 1;
        const left = rect.left + (borderX + padLeft) * scaleX + px * scaleX;
        const top = rect.top + (borderY + padTop) * scaleY + py * scaleY;
        if (!Number.isFinite(left) || !Number.isFinite(top)) {
          error = "This click is in a frame Rosebutton cannot measure, so it cannot be mapped to the page.";
          break;
        }
        px = left;
        py = top;
        win = parent;
        depth += 1;
      }

      if (!error && depth >= 32) {
        let stillNested = false;
        try {
          stillNested = win.parent !== win;
        } catch {
          stillNested = true;
        }
        if (stillNested) {
          error = "This click is inside a frame nested too deeply to map to the page.";
        }
      }

      let viewport = null;
      let dpr = 1;
      let visualScale = 1;
      try {
        viewport = { width: Number(win.innerWidth), height: Number(win.innerHeight) };
        dpr = Number(win.devicePixelRatio);
        const visual = win.visualViewport;
        if (visual && Number.isFinite(Number(visual.scale)) && Number(visual.scale) > 0) {
          visualScale = Number(visual.scale);
        }
      } catch {
        viewport = null;
        if (!error) {
          error = "This click is in a frame Rosebutton cannot read, so it cannot be mapped to the page.";
        }
      }

      if (
        !viewport ||
        !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) ||
        viewport.width <= 0 || viewport.height <= 0
      ) {
        const own = viewportSize();
        viewport = {
          width: own.width > 0 ? own.width : 1,
          height: own.height > 0 ? own.height : 1,
        };
      }
      if (!Number.isFinite(dpr) || dpr <= 0) dpr = 1;

      if (error) {
        return {
          mapped: false,
          error,
          point: { x: -1, y: -1 },
          viewport: { width: viewport.width, height: viewport.height },
          dpr,
          visualScale,
        };
      }
      return {
        mapped: true,
        error: "",
        // Unrounded: the background maps this point to one screenshot pixel.
        point: { x: px === 0 ? 0 : px, y: py === 0 ? 0 : py },
        viewport: { width: viewport.width, height: viewport.height },
        dpr,
        visualScale,
      };
    }

    /* ---------------- confirmation ---------------- */

    function setImportant(element, property, value) {
      try {
        element.style.setProperty(property, value, "important");
      } catch {
        // A style string the engine rejects is simply not applied.
      }
    }

    function hideConfirmation() {
      const confirmation = state.confirmation;
      if (!confirmation) return;
      state.confirmation = null;
      if (confirmation.timer) {
        try {
          global.clearTimeout(confirmation.timer);
        } catch {
          // The timer already fired.
        }
      }
      try {
        if (confirmation.popped) confirmation.host.hidePopover();
      } catch {
        // The host was already removed from the top layer.
      }
      try {
        confirmation.host.remove();
      } catch {
        // A page may have removed the host already.
      }
    }

    /**
     * One small confirmation near the click. It is only created after the background
     * replied, so a pixel screenshot taken before the reply cannot contain it. The
     * closed shadow root, inline `!important` styles and the top layer keep page CSS out;
     * the only font it names is `monospace`, so showing it never loads a font.
     */
    function showConfirmation(x, y, label, whenOff = false) {
      hideConfirmation();
      if (!state.armed && !whenOff) return;
      const full = String(label === undefined || label === null ? "" : label).trim();
      if (!full) return;
      const short = takeCodePoints(full, 64);
      const text = short.length < full.length ? `${short}\u2026` : short;

      // Namespaced, so an XHTML or SVG document also gets a real HTML element.
      const XHTML = "http://www.w3.org/1999/xhtml";
      let host = null;
      try {
        host = doc.createElementNS(XHTML, "div");
        host.setAttribute("popover", "manual");
        host.setAttribute("aria-hidden", "true");
        setImportant(host, "all", "initial");
        setImportant(host, "display", "block");
        setImportant(host, "position", "fixed");
        setImportant(host, "inset", "auto");
        setImportant(host, "left", "0px");
        setImportant(host, "top", "0px");
        setImportant(host, "margin", "0px");
        setImportant(host, "padding", "6px 10px");
        setImportant(host, "border", "1px solid #f43f5e");
        setImportant(host, "border-radius", "9px");
        setImportant(host, "background", "#18181b");
        setImportant(host, "color", "#fafafa");
        setImportant(host, "font-family", "monospace");
        setImportant(host, "font-size", "12px");
        setImportant(host, "font-weight", "600");
        setImportant(host, "line-height", "1.4");
        setImportant(host, "letter-spacing", "normal");
        setImportant(host, "word-spacing", "normal");
        setImportant(host, "text-transform", "none");
        setImportant(host, "white-space", "nowrap");
        setImportant(host, "max-width", "360px");
        setImportant(host, "overflow", "hidden");
        setImportant(host, "text-overflow", "ellipsis");
        setImportant(host, "box-shadow", "0 6px 20px rgba(0, 0, 0, 0.28)");
        setImportant(host, "pointer-events", "none");
        setImportant(host, "user-select", "none");
        setImportant(host, "z-index", "2147483647");
        setImportant(host, "direction", "ltr");
        setImportant(host, "text-align", "left");

        const shadow = host.attachShadow({ mode: "closed" });
        const box = doc.createElementNS(XHTML, "div");
        setImportant(box, "all", "initial");
        setImportant(box, "display", "block");
        setImportant(box, "margin", "0px");
        setImportant(box, "padding", "0px");
        setImportant(box, "border", "0px");
        setImportant(box, "color", "inherit");
        setImportant(box, "font", "inherit");
        setImportant(box, "line-height", "inherit");
        setImportant(box, "letter-spacing", "inherit");
        setImportant(box, "white-space", "inherit");
        setImportant(box, "overflow", "hidden");
        setImportant(box, "text-overflow", "ellipsis");
        // `all: initial` made this box a pointer target again; a click on it would be
        // swallowed by the element that is removed at pointerdown.
        setImportant(box, "pointer-events", "none");
        setImportant(box, "user-select", "none");
        box.textContent = text;
        shadow.appendChild(box);

        const root = doc.documentElement || doc.body;
        if (!root) return;
        root.appendChild(host);
      } catch {
        try {
          if (host && host.remove) host.remove();
        } catch {
          // Nothing else to clean up.
        }
        return;
      }

      let popped = false;
      if (typeof host.showPopover === "function") {
        try {
          host.showPopover();
          popped = true;
        } catch {
          popped = false;
        }
      }

      let width = 0;
      let height = 0;
      try {
        const rect = host.getBoundingClientRect();
        width = rect.width;
        height = rect.height;
      } catch {
        width = 0;
        height = 0;
      }
      const viewportWidth = Number(view.innerWidth) || 0;
      const viewportHeight = Number(view.innerHeight) || 0;
      const margin = 8;
      const gap = 12;
      let left = x + gap;
      let top = y + gap;
      if (viewportWidth > 0 && left + width > viewportWidth - margin) left = x - gap - width;
      if (viewportHeight > 0 && top + height > viewportHeight - margin) top = y - gap - height;
      left = Math.max(margin, Math.min(left, Math.max(margin, viewportWidth - width - margin)));
      top = Math.max(margin, Math.min(top, Math.max(margin, viewportHeight - height - margin)));
      setImportant(host, "left", `${Math.round(left)}px`);
      setImportant(host, "top", `${Math.round(top)}px`);

      const confirmation = { host, timer: 0, popped };
      state.confirmation = confirmation;
      try {
        confirmation.timer = global.setTimeout(hideConfirmation, CONFIRM_MS);
      } catch {
        confirmation.timer = 0;
      }
    }

    // The background sends `rbx:enable` right after every injection, so a re-injected
    // script keeps this controller and adds no second listener set.
    return { install, enable, disable };
  }

  return Object.freeze({
    install: installPicker,
    MESSAGES,
    CAPS,
    DRAG_THRESHOLD_PX,
    FONT_FIELDS,
    FONT_GROUP_FIELDS,
    classifyGesture,
    computedFontKey,
    groupFontRuns,
    normalizeFamily,
    parseFontStack,
    parseUnicodeRange,
    resolveRendered,
    rgbaToHex,
    reportPrimary,
  });
});
