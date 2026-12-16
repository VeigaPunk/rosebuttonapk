// The panel's only access to the WebExtension namespace. Firefox's promise-based `browser`
// wins where both names exist; Chromium uses `chrome`. No picker implementation is imported.
import { KEY, MSG } from "../lib/messages.js";

export function resolveNamespace(scope = globalThis) {
  return scope.browser ?? scope.chrome ?? null;
}

export function createPanelApi(scope = globalThis) {
  const namespace = resolveNamespace(scope);
  if (!namespace) throw new Error("The WebExtension namespace is unavailable.");

  return {
    getState() {
      return Promise.resolve(namespace.runtime.sendMessage({ type: MSG.GET_STATE }));
    },

    setOn(on) {
      return Promise.resolve(namespace.runtime.sendMessage({ type: MSG.SET_ON, on }));
    },

    readSession() {
      return Promise.resolve(namespace.storage.session.get([KEY.LAST, KEY.STATE]));
    },

    onSessionChanged(listener) {
      const changed = (changes, areaName) => {
        if (areaName === "session") listener(changes);
      };
      namespace.storage.onChanged.addListener(changed);
      return () => namespace.storage.onChanged.removeListener(changed);
    },

    onFrontTabChanged(listener) {
      const activated = () => listener();
      const focused = (windowId) => {
        // WINDOW_ID_NONE means that no browser window has focus, not that another tab is in front.
        if (windowId !== (namespace.windows?.WINDOW_ID_NONE ?? -1)) listener();
      };
      namespace.tabs?.onActivated?.addListener(activated);
      namespace.windows?.onFocusChanged?.addListener(focused);
      return () => {
        namespace.tabs?.onActivated?.removeListener(activated);
        namespace.windows?.onFocusChanged?.removeListener(focused);
      };
    },

    async toggleShortcut() {
      if (typeof namespace.commands?.getAll !== "function") return "";
      const commands = await Promise.resolve(namespace.commands.getAll());
      return commands.find((command) => command.name === "toggle-picker")?.shortcut ?? "";
    },
  };
}
