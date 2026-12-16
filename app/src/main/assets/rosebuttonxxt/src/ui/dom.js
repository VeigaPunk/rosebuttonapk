// Small DOM-only helpers shared by the pure result renderers. Page-derived strings are
// always assigned with textContent (or an attribute); this slice never parses HTML.

export function documentFor(options = {}) {
  const document = options.document ?? globalThis.document;
  if (!document) throw new Error("A DOM document is required to render the panel.");
  return document;
}

export function node(document, tag, { className, text, attributes } = {}, ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    element.setAttribute(name, String(value));
  }
  for (const child of children) {
    if (child) element.appendChild(child);
  }
  return element;
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** A visible, keyboard-accessible copy control. The clipboard call itself is made in the
 * click handler, before any await, so browser user activation is not spent beforehand. */
export function copyButton(text, label, options = {}) {
  const document = documentFor(options);
  const empty = text === "";
  const feedback = node(document, "span", {
    className: "copy-text",
    text: empty ? "No value" : "Copy",
  });
  const button = node(document, "button", {
    className: "btn copy",
    attributes: {
      type: "button",
      "aria-label": empty ? `${label}: not applicable` : `Copy ${label}`,
      title: empty ? "No value to copy" : `Copy ${label}`,
      "data-copy-state": empty ? "empty" : "idle",
    },
  }, feedback);
  button.disabled = empty;
  if (empty) return button;

  const clipboard = options.clipboard ?? globalThis.navigator?.clipboard;
  const announce = options.announce ?? (() => {});
  const schedule = options.setTimeout ?? globalThis.setTimeout;
  const cancel = options.clearTimeout ?? globalThis.clearTimeout;
  let resetTimer;

  button.addEventListener("click", () => {
    if (resetTimer !== undefined) cancel(resetTimer);
    button.setAttribute("data-copy-state", "writing");
    button.setAttribute("aria-label", `Copy ${label}`);
    feedback.textContent = "Copy";

    const failed = (error) => {
      const reason = errorText(error);
      button.setAttribute("data-copy-state", "failed");
      feedback.textContent = "Copy failed";
      button.setAttribute("aria-label", `Copy ${label} failed`);
      announce(`Copy failed for ${label}: ${reason}`);
    };

    let pending;
    try {
      if (!clipboard || typeof clipboard.writeText !== "function") {
        throw new Error("This browser did not provide clipboard access.");
      }
      pending = clipboard.writeText(text);
    } catch (error) {
      failed(error);
      return;
    }

    Promise.resolve(pending).then(() => {
      button.setAttribute("data-copy-state", "copied");
      button.setAttribute("aria-label", `Copied ${label}`);
      feedback.textContent = "Copied";
      announce(`Copied ${label}: ${text}`);
      resetTimer = schedule(() => {
        button.setAttribute("data-copy-state", "idle");
        button.setAttribute("aria-label", `Copy ${label}`);
        feedback.textContent = "Copy";
        resetTimer = undefined;
      }, 2000);
    }, failed);
  });
  return button;
}

/** Paint dynamic colors on a canvas rather than setting a style attribute: the extension
 * CSP deliberately allows only external stylesheets. The checker is the CSS background. */
export function swatch(css, label, options = {}) {
  const document = documentFor(options);
  const canvas = node(document, "canvas", {
    className: "swatch-fill",
    attributes: { width: 64, height: 64, "aria-hidden": "true" },
  });
  if (typeof canvas.getContext === "function") {
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = css;
      context.fillRect(0, 0, 64, 64);
    }
  }
  return node(document, "span", {
    className: "swatch",
    attributes: { role: "img", "aria-label": `${label}: ${css}` },
  }, canvas);
}
