// Pure, core-injected renderers for every value the panel can show. They build DOM but do
// not read extension state or import the color/font implementations; panel.js wires those in.
import { copyButton, documentFor, node, swatch } from "./dom.js";

const GAMUT_NOTE = "Gamut-mapped rows show the nearest displayable color. Other out-of-gamut rows keep exact values outside the notation's usual range.";

const FAMILY_ORDER = Object.freeze({
  color: ["css-srgb", "css-wide", "numeric", "terminal", "platform", "derived"],
  font: [
    "css-shorthand", "css-longhands", "css-size", "css-weight", "css-line-height",
    "css-letter-spacing", "css-block", "css-inline", "css-custom", "font-face",
    "font-preload", "cssom", "font-face-api", "canvas", "svg", "legacy", "derived",
  ],
});

const QUICK_ROWS = Object.freeze({
  color: ["rgb", "hsl", "oklch"],
  font: ["font-shorthand", "longhand-font-family", "size-px", "weight-number"],
});

function scopeKind(scope) {
  return scope.startsWith("font-") ? "font" : "color";
}

function resultSection(document, kind, label) {
  return node(document, "section", {
    className: `result ${kind}-result`,
    attributes: { "data-result-kind": kind, "aria-label": label },
  });
}

function eyebrow(document, text) {
  return node(document, "h2", { className: "result-title" },
    node(document, "span", { className: "eyebrow", text }));
}

function isBlockValue(text) {
  return text.includes("\n") || text.length > 120;
}

function valueElement(document, text, extraClass = "") {
  const empty = text === "";
  return node(document, isBlockValue(text) ? "pre" : "code", {
    className: `value${empty ? " is-empty" : ""}${extraClass ? ` ${extraClass}` : ""}`,
    text: empty ? "Not applicable" : text,
    attributes: empty ? { "data-empty": "true" } : {},
  });
}

function valueRow(row, options, idAttribute = "data-row-id") {
  const document = documentFor(options);
  const empty = row.text === "";
  const label = node(document, "span", { className: "row-label", text: row.label });
  const head = node(document, "div", { className: "row-head" }, label);
  let mark = "";
  if (!empty && row.mapped) mark = "gamut-mapped";
  else if (!empty && row.inGamut === false) mark = "out of gamut";
  if (mark) {
    head.appendChild(node(document, "span", {
      className: `badge gamut${row.mapped ? " is-approx" : " is-exact"}`,
      text: mark,
      attributes: { title: row.mapped ? "This value was gamut-mapped." : "This exact value is outside the notation's gamut." },
    }));
  }
  const value = valueElement(document, row.text);
  const copy = copyButton(row.text, row.label, options);
  const attributes = {
    [idAttribute]: row.id,
    "data-family-id": row.familyId,
    "data-empty": String(empty),
    "data-multiline": String(isBlockValue(row.text)),
  };
  if (typeof row.inGamut === "boolean") attributes["data-in-gamut"] = String(row.inGamut);
  if (typeof row.mapped === "boolean") attributes["data-mapped"] = String(row.mapped);
  const item = node(document, "li", { className: "row", attributes }, head, value, copy);
  if (row.note) item.appendChild(node(document, "p", { className: "row-note detail", text: row.note }));
  return item;
}

/** Group by stable familyId, with common answers above the complete, initially folded set. */
export function renderFamilies(rows, options = {}, scope = "color") {
  const document = documentFor(options);
  const openFamilies = options.openFamilies ?? new Set();
  const kind = scopeKind(scope);
  const container = node(document, "div", {
    className: "notations",
    attributes: { "data-notations-for": scope },
  });
  const groups = new Map();
  let hasGamutMark = false;

  for (const row of rows) {
    let group = groups.get(row.familyId);
    if (!group) {
      const familyRows = node(document, "ul", { className: "rows" });
      const count = node(document, "span", { className: "family-count" });
      const summary = node(document, "summary", {},
        node(document, "span", { className: "family-name", text: row.family }),
        count,
        node(document, "span", { className: "sr-only", text: " rows" }));
      const details = node(document, "details", {
        className: "family",
        attributes: { "data-family-id": row.familyId },
      }, summary, familyRows);
      details.open = openFamilies.has(row.familyId);
      details.addEventListener("toggle", () => {
        if (details.open) openFamilies.add(row.familyId);
        else openFamilies.delete(row.familyId);
      });
      group = { details, rows: familyRows, count, length: 0 };
      groups.set(row.familyId, group);
    }
    group.rows.appendChild(valueRow(row, options));
    group.length += 1;
    group.count.textContent = String(group.length);
    hasGamutMark ||= row.text !== "" && (row.mapped === true || row.inGamut === false);
  }

  if (hasGamutMark) {
    container.appendChild(node(document, "aside", {
      className: "callout tone-warn gamut-note",
      text: GAMUT_NOTE,
    }));
  }

  const byId = new Map(rows.map((row) => [row.id, row]));
  const quickIds = [...QUICK_ROWS[kind]];
  if (kind === "color") {
    const opaque = byId.get("hex8")?.text === `${byId.get("hex6")?.text}ff`;
    quickIds.unshift(opaque ? "hex6" : "hex8");
  }
  const quickRows = quickIds.map((id) => byId.get(id)).filter(Boolean);
  if (quickRows.length > 0) {
    const list = node(document, "ul", { className: "rows quick-rows" });
    for (const row of quickRows) list.appendChild(valueRow(row, options, "data-quick-row-id"));
    container.appendChild(node(document, "section", {
      className: "quick-answers",
      attributes: { "aria-label": "Most-used answers" },
    }, node(document, "p", { className: "quick-label", text: "Most used" }), list));
  }

  const order = FAMILY_ORDER[kind];
  const orderedGroups = [...groups.values()].sort((left, right) => {
    const leftId = left.details.getAttribute("data-family-id");
    const rightId = right.details.getAttribute("data-family-id");
    const leftOrder = order.indexOf(leftId);
    const rightOrder = order.indexOf(rightId);
    return (leftOrder < 0 ? order.length : leftOrder) - (rightOrder < 0 ? order.length : rightOrder);
  });
  const list = node(document, "ul", {
    className: "families",
    attributes: { "aria-label": `All ${rows.length} ${kind === "font" ? "font definitions" : "color notations"}` },
  });
  for (const { details } of orderedGroups) {
    list.appendChild(node(document, "li", { className: "family-item" }, details));
  }
  container.appendChild(list);
  return container;
}

function field(document, label, value, options, name, extraClass = "") {
  const term = node(document, "dt", { text: label });
  const body = node(document, "dd", {},
    valueElement(document, value, extraClass),
    copyButton(value, label, options));
  return node(document, "div", {
    className: "field",
    attributes: { "data-field": name },
  }, term, body);
}

function methodDescription(rendered) {
  switch (rendered.method) {
    case "font-face": return "Determined from a loaded @font-face whose range covers this text.";
    case "local": return "Determined by measuring a local font against two generic baselines.";
    case "generic": return `Matched the generic family${rendered.generic ? ` “${rendered.generic}”` : ""}.`;
    default: return "The browser did not expose enough information to determine the rendered family.";
  }
}

export function renderPixel(result, core, options = {}) {
  const document = documentFor(options);
  const [r, g, b, a] = result.rgba;
  const rows = core.formatAll(core.fromRgba8(r, g, b, a));
  const hexId = a === 255 ? "hex6" : "hex8";
  const hex = rows.find((row) => row.id === hexId)?.text ?? "";
  const rgb = rows.find((row) => row.id === "rgb")?.text ?? "";
  const root = resultSection(document, "pixel", "Pixel color result");
  root.appendChild(eyebrow(document, "Pixel color"));

  const headline = node(document, "code", { className: "hero-value", text: hex });
  const hero = node(document, "div", { className: "hero" },
    swatch(`rgb(${r} ${g} ${b} / ${a / 255})`, "Picked color", options),
    node(document, "div", { className: "hero-main" }, headline,
      node(document, "span", { className: "hero-sub", text: rgb })),
    copyButton(hex, "picked hex value", options));
  root.appendChild(hero);
  root.appendChild(node(document, "p", {
    className: "meta sample-point",
    text: `CSS point ${result.point.x}, ${result.point.y} → device pixel ${result.device.x}, ${result.device.y} · ${result.scale}× screenshot scale`,
  }));
  root.appendChild(renderFamilies(rows, options, "pixel"));
  return root;
}

function renderedHeadline(run, options) {
  const document = documentFor(options);
  const family = run.rendered.family ?? "Rendered family not determined";
  const headline = node(document, "code", { className: "rendered-family", text: family });
  return node(document, "div", { className: "rendered-headline" }, headline,
    copyButton(run.rendered.family ?? "", "rendered font family", options),
    node(document, "p", { className: "meta rendered-method", text: methodDescription(run.rendered) }));
}

function runColor(run, core, options) {
  const document = documentFor(options);
  const css = run.computed.color ?? "";
  const section = node(document, "section", { className: "run-color" },
    node(document, "h4", { text: "Text color" }));
  if (!css) {
    section.appendChild(node(document, "p", { className: "meta", text: "Not applicable" }));
    return section;
  }

  section.appendChild(node(document, "div", { className: "color-line" },
    swatch(css, "Text color", options),
    valueElement(document, css),
    copyButton(css, "computed text color", options)));
  const parsed = core.parseColor(css);
  if (!parsed.ok) {
    section.appendChild(node(document, "aside", {
      className: "callout tone-warn",
      text: `No other color notations: ${parsed.error.message}`,
    }));
    return section;
  }
  const rows = core.formatAll(parsed.color);
  const all = node(document, "details", { className: "all-color" },
    node(document, "summary", { text: `All ${rows.length} color notations` }),
    renderFamilies(rows, options, "run-color"));
  section.appendChild(all);
  return section;
}

function renderRun(run, index, report, core, options) {
  const document = documentFor(options);
  const section = node(document, "section", {
    className: "font-run",
    attributes: { "data-run-index": index, "aria-label": `Font run ${index + 1}` },
  });
  section.appendChild(node(document, "h3", {
    className: "run-heading",
    text: `Run ${index + 1} · ${run.chars} character${run.chars === 1 ? "" : "s"}`,
  }));
  section.appendChild(node(document, "p", {
    className: "meta run-element",
    text: `${run.element.description} · ${run.chars} characters measured`,
  }));
  section.appendChild(renderedHeadline(run, options));
  section.appendChild(node(document, "blockquote", { className: "run-sample", text: run.sample }));
  if (run.rendered.note) {
    section.appendChild(node(document, "aside", {
      className: "callout tone-warn run-note",
      text: run.rendered.note,
    }));
  }

  const fields = node(document, "dl", { className: "fields" },
    field(document, "Declared font stack", run.computed.fontFamily ?? "", options, "font-family", "declared-stack"),
    field(document, "Size", run.computed.fontSize ?? "", options, "font-size"),
    field(document, "Weight", run.computed.fontWeight ?? "", options, "font-weight"),
    field(document, "Style", run.computed.fontStyle ?? "", options, "font-style"));
  section.appendChild(fields);
  section.appendChild(runColor(run, core, options));
  const rows = core.formatFontAll(run, {
    rootFontSizePx: report.root.fontSizePx,
    viewport: report.viewport,
  });
  section.appendChild(node(document, "h4", { className: "definitions-heading", text: "Every font definition" }));
  section.appendChild(renderFamilies(rows, options, `font-run-${index + 1}`));
  return section;
}

export function renderFont(result, core, options = {}) {
  const document = documentFor(options);
  const { report } = result;
  const root = resultSection(document, "font", "Selected text font result");
  root.appendChild(eyebrow(document, "Selected text"));
  root.appendChild(node(document, "blockquote", { className: "selection-sample", text: report.text }));
  root.appendChild(node(document, "p", {
    className: "meta selection-meta",
    text: `${report.chars} characters measured · ${report.runs.length} font run${report.runs.length === 1 ? "" : "s"}`,
  }));
  if (report.truncated) {
    root.appendChild(node(document, "aside", {
      className: "callout tone-warn truncated-note",
      text: `Selection truncated: only ${report.chars} characters within the measurement caps are reported.`,
    }));
  }

  const runs = [...report.runs].sort((left, right) => right.chars - left.chars);
  runs.forEach((run, index) => root.appendChild(renderRun(run, index, report, core, options)));
  if (report.notes.length > 0) {
    const notes = node(document, "aside", { className: "callout tone-warn report-notes" },
      node(document, "strong", { className: "callout-label", text: "Report notes" }));
    for (const note of report.notes) {
      notes.appendChild(node(document, "p", { text: note, attributes: { "data-note": "" } }));
    }
    root.appendChild(notes);
  }
  return root;
}

function cannotDetermine(message) {
  return /cannot determine|could not determine|unable to determine|cannot be determined|could not be determined/i.test(message);
}

export function renderError(result, options = {}) {
  const document = documentFor(options);
  const calm = cannotDetermine(result.message);
  const root = resultSection(document, "error", `${result.tool} ${calm ? "cannot be determined" : "error"}`);
  root.appendChild(eyebrow(document, result.tool === "pixel" ? "Pixel color" : "Selected text font"));
  const box = node(document, "aside", { className: `callout ${calm ? "tone-warn" : "tone-bad"}` },
    node(document, "strong", { className: "callout-label", text: calm ? "Cannot determine" : "Error" }),
    node(document, "p", { text: result.message, attributes: { "data-error": "" } }));
  root.appendChild(box);
  return root;
}

export function renderResult(result, core, options = {}) {
  if (result.kind === "pixel") return renderPixel(result, core, options);
  if (result.kind === "font") return renderFont(result, core, options);
  if (result.kind === "error") return renderError(result, options);
  throw new TypeError(`Unknown result kind: ${String(result.kind)}`);
}

export function renderEmpty(options = {}) {
  const document = documentFor(options);
  const root = node(document, "section", {
    className: "empty",
    attributes: { "data-empty-state": "" },
  },
  node(document, "h2", { text: "One click. Every definition." }),
  node(document, "p", { text: "Select text and click it to report its font. Click anywhere else to report that pixel's color." }),
  node(document, "p", { className: "empty-hint", text: "The click is captured by rosebutton; your selection stays selected. Press Esc to turn the picker off." }));
  if (options.shortcut) {
    root.appendChild(node(document, "p", { className: "shortcut-line" },
      node(document, "kbd", { text: options.shortcut }),
      node(document, "span", { text: " toggles the picker for this tab." })));
  }
  return root;
}

export function renderOffState(state, shortcut = "", options = {}) {
  const document = documentFor(options);
  const root = node(document, "section", { className: "callout tone-info off-state" },
    node(document, "h2", { text: "Picker is off for this tab" }),
    node(document, "p", {
      className: "off-reason",
      text: state.reason || "Turn it on before clicking the page.",
    }),
    node(document, "p", {
      className: "off-instructions",
      text: "Use the switch above or the rosebutton toolbar button to turn it on.",
    }));
  if (shortcut) {
    root.appendChild(node(document, "p", { className: "shortcut-line" },
      node(document, "span", { text: "Keyboard: " }),
      node(document, "kbd", { text: shortcut })));
  }
  return root;
}
