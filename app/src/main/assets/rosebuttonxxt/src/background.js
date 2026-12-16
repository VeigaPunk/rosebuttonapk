// Owns the per-tab picker grant, its surface, and the last report. All listeners are
// registered while this module is evaluated so an MV3 worker never misses a wake-up event,
// and every fact that must survive the worker being suspended lives in `storage.session`.
import { api as realApi } from "./lib/browser-api.js";
import { KEY, MSG, PANEL_PAGE, PICKER_SCRIPT } from "./lib/messages.js";
import { sampleCapturedPixel } from "./lib/pixel.js";

const ON_BADGE = "ON";
const TOGGLE_COMMAND = "toggle-picker";
const TURN_ON_AGAIN = "Click the rosebutton toolbar button (or press its shortcut) on the tab to turn it on again.";
// Firefox for Android has no toolbar button and no shortcuts: the action is a menu entry.
const TURN_ON_AGAIN_IN_MENU = "Open the browser menu on that tab, choose Extensions, then rosebutton, to turn it on again.";

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** How to turn the picker on again, for the surface this browser has. */
export function turnOnHint(surface) {
  return surface === "tab" ? TURN_ON_AGAIN_IN_MENU : TURN_ON_AGAIN;
}

export function injectionReason(error, hint = TURN_ON_AGAIN) {
  const detail = errorText(error);
  if (/cannot access|cannot be scripted|missing host permission|must request permission|activeTab|chrome:\/\/|edge:\/\/|about:|web store|restricted/i.test(detail)) {
    return `Rosebutton cannot read this page. Browser pages, store pages, and pages from another origin are protected. ${hint}`;
  }
  return `Rosebutton could not start in this tab (${detail}). ${hint}`;
}

export function navigationReason(hint = TURN_ON_AGAIN) {
  return `Rosebutton turned off because this tab loaded another page and the browser ended its access. ${hint}`;
}

function originOf(url) {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? "" : origin;
  } catch {
    return "";
  }
}

async function captureVisibleTab(api, windowId) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api.tabs.captureVisibleTab(windowId, { format: "png" });
    } catch (error) {
      // Chromium allows two captures a second; a quick second click waits its turn.
      if (attempt >= 3 || !/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(errorText(error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
}

/** `{ "7": value }` → Map(7 → value) for the entries `accept` allows. */
function integerKeyed(object, accept) {
  const map = new Map();
  if (!object || typeof object !== "object") return map;
  for (const [key, value] of Object.entries(object)) {
    const id = Number(key);
    if (Number.isInteger(id) && accept(value)) map.set(id, value);
  }
  return map;
}

/**
 * Build the background around a facade. Exported for Node's deterministic fakes;
 * the real extension creates exactly one instance below.
 */
export function createBackground(api, options = {}) {
  if (!api) throw new TypeError("createBackground needs a browser facade");
  const now = options.now ?? Date.now;
  const samplePixel = options.samplePixel ?? sampleCapturedPixel;
  const hint = turnOnHint(api.surface);

  // A mirror of `rbx:state` in storage.session, loaded by restore() before any use. The
  // contract's part is `tabs`; the rest is what the background itself must remember
  // across a suspended worker or event page, kept in the same value so that every change
  // the panel has to show (a new reason included) reaches its storage listener.
  const onTabs = new Set();
  const reasons = new Map(); // tabId → why it is off, in user words
  const origins = new Map(); // tabId → origin the grant was given for
  const targets = new Map(); // windowId → tab the toolbar button last acted on
  let panelTab = null; // the panel page's own tab, where the surface is a tab
  let restoring = null;
  let queue = Promise.resolve();

  /** One operation at a time: toggles, navigations and picks never interleave. */
  function serialize(operation) {
    const result = queue.then(operation, operation);
    queue = result.catch(() => undefined);
    return result;
  }

  function restore() {
    restoring ??= (async () => {
      const stored = (await api.storage.session.get(KEY.STATE))?.[KEY.STATE] ?? {};
      for (const tabId of integerKeyed(stored.tabs, (on) => on === true).keys()) onTabs.add(tabId);
      const isText = (value) => typeof value === "string" && value !== "";
      for (const [tabId, reason] of integerKeyed(stored.reasons, isText)) reasons.set(tabId, reason);
      for (const [tabId, origin] of integerKeyed(stored.origins, isText)) origins.set(tabId, origin);
      for (const [windowId, tabId] of integerKeyed(stored.targets, Number.isInteger)) targets.set(windowId, tabId);
      if (Number.isInteger(stored.panelTab)) panelTab = stored.panelTab;
    })().catch((error) => {
      restoring = null;
      throw error;
    });
    return restoring;
  }

  async function publishState() {
    const tabs = {};
    for (const tabId of onTabs) tabs[String(tabId)] = true;
    const state = { tabs };
    if (reasons.size > 0) state.reasons = Object.fromEntries(reasons);
    if (origins.size > 0) state.origins = Object.fromEntries(origins);
    if (targets.size > 0) state.targets = Object.fromEntries(targets);
    if (panelTab !== null) state.panelTab = panelTab;
    await api.storage.session.set({ [KEY.STATE]: state });
  }

  async function badge(tabId) {
    try {
      await api.action.setBadgeText({ tabId, text: onTabs.has(tabId) ? ON_BADGE : "" });
    } catch {
      // The badge is decoration: Firefox for Android has none, and a closed tab has no
      // button to put it on. Neither may fail the state change.
    }
  }

  async function tell(tabId, type) {
    try {
      await api.tabs.sendMessage(tabId, { type });
    } catch {
      // A frame can disappear between injection and this notification. The next
      // navigation or toolbar click establishes the state again.
    }
  }

  function stateForTab(tabId, reason) {
    const known = Number.isInteger(tabId);
    const on = known && onTabs.has(tabId);
    const state = { on, tabId: known ? tabId : null, surface: api.surface };
    const why = on ? undefined : reason ?? reasons.get(tabId);
    if (why) state.reason = why;
    return state;
  }

  function noTab() {
    return stateForTab(null, `No current tab is available. ${hint}`);
  }

  async function setOff(tabId, reason, { notify = true } = {}) {
    onTabs.delete(tabId);
    origins.delete(tabId);
    if (reason) reasons.set(tabId, reason);
    else reasons.delete(tabId);
    await publishState();
    await badge(tabId);
    // A refused injection or a new document has no picker to notify. Firefox logs
    // the rejected sendMessage as an uncaught exception even when we catch it.
    if (notify) await tell(tabId, MSG.DISABLE);
  }

  async function inject(tab) {
    await api.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: [PICKER_SCRIPT],
    });
    onTabs.add(tab.id);
    reasons.delete(tab.id);
    const origin = originOf(tab.url);
    if (origin) origins.set(tab.id, origin);
    await publishState();
    await badge(tab.id);
    await tell(tab.id, MSG.ENABLE);
  }

  async function enable(tab) {
    try {
      await inject(tab);
    } catch (error) {
      await setOff(tab.id, injectionReason(error, hint), { notify: false });
    }
    return stateForTab(tab.id);
  }

  async function disable(tabId) {
    await setOff(tabId);
    return stateForTab(tabId);
  }

  async function toggle(tab) {
    await restore();
    if (!Number.isInteger(tab?.id)) return noTab();
    if (Number.isInteger(tab.windowId)) {
      // Fenix gives each tab its own window id. Keep insertion order as recency so a
      // panel tab in its new window can still find the page action that owns it.
      if (api.surface === "tab") targets.delete(tab.windowId);
      targets.set(tab.windowId, tab.id);
    }
    return onTabs.has(tab.id) ? disable(tab.id) : enable(tab);
  }

  /**
   * The toolbar button and the shortcut. A side panel or sidebar only opens inside the
   * user gesture, so that call is made before anything is awaited. The tab surface stays
   * on the page for both turning on and turning off; publishPick raises it for a report.
   */
  function onAction(tab) {
    if (!Number.isInteger(tab?.id)) return;
    if (api.surface !== "tab") {
      try {
        const opening = api.openPanel({ windowId: tab.windowId });
        if (opening?.catch) opening.catch(() => undefined);
      } catch {
        // The toggle still works when the surface cannot open right now.
      }
    }
    void serialize(() => toggle(tab)).catch(() => undefined);
  }

  /** The tab a get-state / set-on message is about. */
  async function resolveTarget(sender) {
    const senderTab = sender?.tab;
    if (Number.isInteger(senderTab?.id)) {
      // The panel page in a normal tab (Firefox for Android) speaks for the tab the
      // toolbar button last acted on in its window, never for itself.
      if (panelTab !== senderTab.id) {
        panelTab = senderTab.id;
        await publishState();
      }
      let tracked = targets.get(senderTab.windowId);
      if (!Number.isInteger(tracked) && api.surface === "tab") {
        // Android's tabs.create puts the panel in a different windowId from the page.
        // The most recent Extensions action is therefore the only reliable owner.
        for (const tabId of targets.values()) tracked = tabId;
      }
      if (!Number.isInteger(tracked)) return null;
      try {
        return await api.tabs.get(tracked);
      } catch {
        targets.delete(senderTab.windowId);
        await publishState();
        return null;
      }
    }
    // A side panel or sidebar has no tab of its own: it shows its window's current tab.
    const tabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs[0] ?? null;
  }

  async function raiseTabPanel() {
    if (api.surface !== "tab") return;
    try {
      const opened = await api.openPanel({ tabId: panelTab });
      if (Number.isInteger(opened?.id) && opened.id !== panelTab) {
        panelTab = opened.id;
        await publishState();
      }
    } catch {
      // The report remains in storage for a panel the user can open later.
    }
  }

  async function publishPick(message, sender) {
    const tabId = sender?.tab?.id;
    if (!Number.isInteger(tabId) || !onTabs.has(tabId)) {
      return { ok: false, message: `Rosebutton is off in this tab. ${hint}` };
    }
    const tool = message.kind === "font" ? "font" : "pixel";
    try {
      let result;
      if (message.kind === "font") {
        const report = message.report;
        if (!report || typeof report !== "object" || !Array.isArray(report.runs)) {
          throw new Error("The picker sent no font report. Click again.");
        }
        result = { kind: "font", at: now(), report };
      } else if (message.kind === "pixel") {
        if (message.error) throw new Error(String(message.error));
        if (sender.tab.active === false) {
          throw new Error("Cannot determine: this tab is not in front any more, so its pixels cannot be captured. Click again.");
        }
        const dataUrl = await captureVisibleTab(api, sender.tab.windowId);
        const sample = await samplePixel(dataUrl, message, {
          // Fenix's captureVisibleTab can be taller than the layout viewport, with
          // page pixel (0,0) still at the bitmap origin. Other engines stay strict.
          allowExtraHeight: api.isFirefox && api.surface === "tab",
        });
        result = { kind: "pixel", at: now(), ...sample };
      } else {
        throw new Error("The picker sent an unknown report type. Click again.");
      }
      await api.storage.session.set({ [KEY.LAST]: result });
      await raiseTabPanel();
      return { ok: true, result };
    } catch (error) {
      const messageText = errorText(error) || "Rosebutton could not read this click. Try again.";
      const result = { kind: "error", at: now(), tool, message: messageText };
      await api.storage.session.set({ [KEY.LAST]: result });
      await raiseTabPanel();
      return { ok: false, message: messageText };
    }
  }

  api.action.onClicked?.addListener(onAction);

  api.commands.onCommand?.addListener((command, tab) => {
    if (command === TOGGLE_COMMAND) onAction(tab);
  });

  api.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo.url && !changeInfo.status) return;
    void serialize(async () => {
      await restore();
      if (tabId === panelTab && changeInfo.status === "loading") {
        // Whatever loads there now announces itself again if it is still the panel.
        panelTab = null;
        await publishState();
      }
      if (!onTabs.has(tabId)) return;
      // The grant ends when the tab leaves the origin it was given for (Chromium), or
      // with every new document (Firefox). The first is known as soon as the address
      // changes; for the rest the browser's answer to a real injection decides, once the
      // new document has settled.
      const known = origins.get(tabId);
      const next = changeInfo.url ? originOf(changeInfo.url) : "";
      if (known && next && known !== next) {
        await setOff(tabId, navigationReason(hint), { notify: false });
        return;
      }
      if (changeInfo.status !== "complete") return;
      try {
        await inject({ ...tab, id: tabId });
      } catch {
        await setOff(tabId, navigationReason(hint), { notify: false });
      }
    }).catch(() => undefined);
  });

  api.tabs.onRemoved?.addListener((tabId) => {
    void serialize(async () => {
      await restore();
      onTabs.delete(tabId);
      origins.delete(tabId);
      reasons.delete(tabId);
      if (panelTab === tabId) panelTab = null;
      for (const [windowId, target] of targets) if (target === tabId) targets.delete(windowId);
      await publishState();
    }).catch(() => undefined);
  });

  api.runtime.onMessage?.addListener((raw, sender, sendResponse) => {
    const message = raw && typeof raw === "object" ? raw : {};
    const handled = [MSG.GET_STATE, MSG.SET_ON, MSG.PICK, MSG.PICKER_OFF];
    if (!handled.includes(message.type)) return false;
    void serialize(async () => {
      await restore();
      switch (message.type) {
        case MSG.GET_STATE: {
          const tab = await resolveTarget(sender);
          return tab ? stateForTab(tab.id) : noTab();
        }
        case MSG.SET_ON: {
          const tab = await resolveTarget(sender);
          if (!tab) return noTab();
          if (message.on === true) return onTabs.has(tab.id) ? stateForTab(tab.id) : enable(tab);
          return disable(tab.id);
        }
        case MSG.PICK:
          return publishPick(message, sender);
        default: {
          // rbx:picker-off — Esc pressed in the page.
          const tabId = sender?.tab?.id;
          if (Number.isInteger(tabId) && onTabs.has(tabId)) await setOff(tabId);
          return { ok: true };
        }
      }
    }).then(sendResponse, (error) => sendResponse({ ok: false, message: errorText(error) }));
    return true;
  });

  return {
    toggle: (tab) => serialize(() => toggle(tab)),
    stateForTab: (tabId) => serialize(async () => {
      await restore();
      return stateForTab(tabId);
    }),
    publishPick,
    get onTabs() { return new Set(onTabs); },
  };
}

export const background = realApi ? createBackground(realApi) : null;
