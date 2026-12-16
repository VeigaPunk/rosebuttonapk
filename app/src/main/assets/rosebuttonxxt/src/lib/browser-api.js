// Thin promise-based facade over the WebExtension namespace, so the rest of the
// extension never touches `chrome.*` or `browser.*` directly.
//
// Engines are detected by the APIs they expose, never by user agent:
//   - Chrome / Edge: `chrome`, `sidePanel`, an MV3 service worker.
//   - Firefox desktop: `browser`, `sidebarAction`, an MV3 event page.
//   - Firefox for Android: `browser`, but no side panel and no sidebar; the
//     panel page opens in a normal tab instead.
//
// The facade is built synchronously, so the background can register every
// listener at module evaluation time, which MV3 service workers and Firefox
// event pages both require. Calls are promise-based so callers can use one
// shape on every engine; a synchronous throw from the underlying namespace
// becomes a rejection instead of escaping at the call site.

import { PANEL_PAGE } from "./messages.js";

/**
 * The namespace to use: Firefox's promise-based `browser` when it exists, else
 * Chrome's `chrome`. Firefox also exposes a `chrome` alias, but its promise
 * behaviour differs per API, so `browser` always wins there.
 * @param {object} [scope]
 */
export function resolveNamespace(scope = globalThis) {
  return scope.browser ?? scope.chrome ?? null;
}

/**
 * Calls one namespace method and returns a promise. The method itself runs
 * synchronously, before this function returns, so calls that need a user
 * gesture (`sidePanel.open`, `sidebarAction.open`) keep their activation.
 * Synchronous throws and missing methods become rejections.
 * @template T
 * @param {object | null | undefined} target
 * @param {string} method
 * @param {...unknown} args
 * @returns {Promise<T>}
 */
function invoke(target, method, ...args) {
  try {
    if (typeof target?.[method] !== "function") {
      throw new Error(`This browser has no ${method} API.`);
    }
    return Promise.resolve(target[method](...args));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * @param {object} ns a WebExtension namespace (`browser` or `chrome`)
 * @returns the facade used by the background and the panel
 */
export function createBrowserApi(ns) {
  if (!ns) throw new TypeError("createBrowserApi needs a WebExtension namespace");
  const runtimeNs = ns.runtime ?? {};
  const tabsNs = ns.tabs ?? {};
  const storageNs = ns.storage ?? {};
  const sidebar = ns.sidebarAction ?? null;
  const sidePanel = ns.sidePanel ?? null;
  // `getBrowserInfo` is Firefox-only and exists on Android too, where the
  // sidebar API is absent; `sidebarAction` alone identifies Firefox desktop.
  const isFirefox = typeof runtimeNs.getBrowserInfo === "function" || Boolean(sidebar);
  // The surface the panel page opens on: the native side panel on Chrome/Edge,
  // the sidebar on Firefox desktop, a normal tab on Firefox for Android.
  const surface = sidePanel ? "sidePanel" : sidebar ? "sidebar" : "tab";

  function storageArea(name) {
    const area = storageNs[name];
    if (!area) return null;
    return {
      get: (...args) => invoke(area, "get", ...args),
      set: (...args) => invoke(area, "set", ...args),
      remove: (...args) => invoke(area, "remove", ...args),
      clear: (...args) => invoke(area, "clear", ...args),
    };
  }

  /**
   * Opens the panel page on this browser's surface. On Chromium and Firefox
   * desktop the caller must still be inside the user gesture: the underlying
   * call happens synchronously, before any await, so it stays inside. On
   * Android a tab needs no gesture: `options.tabId`, when the panel already
   * has a tab, brings that tab to the front instead of opening a second one.
   * Resolves with the panel's tab there, and with nothing elsewhere.
   */
  function openPanel(options = {}) {
    try {
      if (sidePanel) {
        const target = options.windowId == null ? {} : { windowId: options.windowId };
        return invoke(sidePanel, "open", target);
      }
      if (sidebar) return invoke(sidebar, "open");
      const create = () => invoke(tabsNs, "create", { url: runtimeNs.getURL(PANEL_PAGE) });
      if (!Number.isInteger(options.tabId)) return create();
      return invoke(tabsNs, "update", options.tabId, { active: true }).catch(create);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  return {
    isFirefox,
    hasSidePanel: Boolean(sidePanel),
    hasSidebar: Boolean(sidebar),
    surface,
    /** Cross-engine open used by the toolbar action and the command. */
    openPanel,
    runtime: {
      id: runtimeNs.id ?? null,
      onMessage: runtimeNs.onMessage ?? null,
      getURL: (path) => runtimeNs.getURL(path),
      sendMessage: (...args) => invoke(runtimeNs, "sendMessage", ...args),
    },
    storage: {
      local: storageArea("local"),
      session: storageArea("session"),
      onChanged: storageNs.onChanged ?? null,
    },
    tabs: {
      get: (tabId) => invoke(tabsNs, "get", tabId),
      query: (queryInfo = {}) => invoke(tabsNs, "query", queryInfo),
      create: (properties) => invoke(tabsNs, "create", properties),
      sendMessage(tabId, message, options) {
        return options === undefined
          ? invoke(tabsNs, "sendMessage", tabId, message)
          : invoke(tabsNs, "sendMessage", tabId, message, options);
      },
      captureVisibleTab(windowId, options) {
        if (windowId === undefined && options === undefined) {
          return invoke(tabsNs, "captureVisibleTab");
        }
        if (windowId === null || windowId === undefined) {
          return invoke(tabsNs, "captureVisibleTab", null, options);
        }
        if (options === undefined) return invoke(tabsNs, "captureVisibleTab", windowId);
        return invoke(tabsNs, "captureVisibleTab", windowId, options);
      },
      onUpdated: tabsNs.onUpdated ?? null,
      onRemoved: tabsNs.onRemoved ?? null,
    },
    scripting: {
      executeScript: (injection) => invoke(ns.scripting, "executeScript", injection),
    },
    action: {
      setBadgeText: (details) => invoke(ns.action, "setBadgeText", details),
      onClicked: ns.action?.onClicked ?? null,
    },
    commands: {
      onCommand: ns.commands?.onCommand ?? null,
    },
  };
}

/** The facade for the real browser this module is loaded in; null under Node. */
const namespace = resolveNamespace();
export const api = namespace ? createBrowserApi(namespace) : null;
